"""Anthropic Claude adapter using the official anthropic SDK."""
import json
from collections.abc import AsyncGenerator
from typing import Any

from anthropic import (
    APIConnectionError,
    APIError,
    APITimeoutError,
    AsyncAnthropic,
    AuthenticationError,
)
from anthropic._constants import DEFAULT_LIMITS, DEFAULT_TIMEOUT

from app.modules.operations.infrastructure.http_trace import ObservedHttpClient

from ..core.exceptions import LLMError
from .base import BaseAdapter
from .completion_status import require_complete_response
from .request_policy import MODEL_REQUEST_POLICY, provider_request_kwargs
from .transport_timeouts import model_http_timeout, model_timeout_error, model_connection_error
from .request_delivery import ModelDeliveryMixin


class TracedAnthropicHttpClient(ModelDeliveryMixin, ObservedHttpClient):
    def __init__(self, **kwargs):
        super().__init__(timeout=model_http_timeout(DEFAULT_TIMEOUT), limits=DEFAULT_LIMITS, follow_redirects=True, **kwargs)



def _convert_tools_to_anthropic(tools: list[dict]) -> list[dict]:
    """Convert OpenAI function-calling tool schemas to Anthropic tool format."""
    result = []
    for t in tools:
        func = t.get("function", t)
        anthropic_tool = {
            "name": func["name"],
            "description": func.get("description", ""),
            "input_schema": func.get("parameters", {"type": "object", "properties": {}}),
        }
        result.append(anthropic_tool)
    return result


def _anthropic_continuation_blocks(message: dict) -> list[dict]:
    """Return provider-native thinking blocks that can be replayed verbatim."""

    blocks: list[dict] = []
    for item in message.get("provider_state") or []:
        if not isinstance(item, dict):
            continue
        if item.get("type") in {"thinking", "redacted_thinking"}:
            blocks.append(dict(item))
    return blocks


def _is_invalid_arguments_recovery_batch(
    messages: list[dict],
    assistant_index: int,
    tool_calls: list[dict],
) -> tuple[bool, int]:
    """Return whether an assistant tool batch was rejected for invalid JSON arguments."""
    call_ids = [
        tc.get("id")
        for tc in tool_calls
        if isinstance(tc, dict) and isinstance(tc.get("id"), str) and tc.get("id")
    ]
    if not call_ids or len(call_ids) != len(tool_calls):
        return False, assistant_index + 1
    end = assistant_index + 1
    matched_ids: set[str] = set()
    while end < len(messages) and messages[end].get("role") == "tool":
        receipt = messages[end]
        call_id = receipt.get("tool_call_id")
        raw_content = receipt.get("content")
        try:
            parsed = json.loads(raw_content) if isinstance(raw_content, str) else None
        except json.JSONDecodeError:
            parsed = None
        data = parsed.get("data") if isinstance(parsed, dict) else None
        if (
            isinstance(call_id, str)
            and call_id in call_ids
            and isinstance(parsed, dict)
            and parsed.get("status") == "error"
            and isinstance(data, dict)
            and data.get("reason") == "native_tool_arguments_invalid"
        ):
            matched_ids.add(call_id)
            end += 1
        else:
            return False, assistant_index + 1
    return matched_ids == set(call_ids), end


def _convert_messages_for_anthropic(messages: list[dict]) -> tuple[str | None, list[dict]]:
    """Convert OpenAI-style messages to Anthropic format, handling all role types.

    Anthropic uses 'system' as a top-level param, 'user'/'assistant' in messages.
    Tool results go into user messages with tool_result content blocks.
    Tool calls from assistant messages go into assistant messages with tool_use blocks.
    """
    system_parts: list[str] = []
    anthropic_messages: list[dict] = []

    index = 0
    while index < len(messages):
        msg = messages[index]
        role = msg.get("role")
        content = msg.get("content")
        tool_calls = msg.get("tool_calls")

        if role == "system":
            # System prompts — accumulate into the top-level system param
            if isinstance(content, str) and content.strip():
                system_parts.append(content)
            index += 1
            continue

        if role == "tool":
            # One assistant may request several tools in parallel. Anthropic's
            # native transaction represents the complete consecutive result
            # batch as one user message containing ordered tool_result blocks.
            result_blocks: list[dict] = []
            while index < len(messages) and messages[index].get("role") == "tool":
                result_message = messages[index]
                tool_call_id = result_message.get("tool_call_id")
                if not isinstance(tool_call_id, str) or not tool_call_id:
                    raise ValueError("Anthropic tool result requires a non-empty native call ID")
                result_content = result_message.get("content")
                result_blocks.append({
                    "type": "tool_result",
                    "tool_use_id": tool_call_id,
                    "content": (
                        result_content
                        if isinstance(result_content, str)
                        else str(result_content or "")
                    ),
                })
                index += 1
            anthropic_messages.append({"role": "user", "content": result_blocks})
            continue

        if role == "assistant" and tool_calls:
            # Assistant message with tool calls → Anthropic assistant with tool_use blocks
            anthropic_content = _anthropic_continuation_blocks(msg)
            if content and isinstance(content, str) and content.strip():
                anthropic_content.append({"type": "text", "text": content})
            is_invalid_recovery, recovery_end = _is_invalid_arguments_recovery_batch(
                messages, index, tool_calls,
            )
            if is_invalid_recovery:
                # Anthropic requires every tool_use.input to be a JSON object.
                # Represent an unexecuted invalid-JSON rejection batch as explicit
                # text + user receipt so the model can repair its next call.
                rejected_summary = json.dumps(
                    [
                        {
                            "id": tc.get("id"),
                            "name": (tc.get("function") or {}).get("name"),
                            "raw_arguments": (tc.get("function") or {}).get("arguments"),
                        }
                        for tc in tool_calls
                        if isinstance(tc, dict)
                    ],
                    ensure_ascii=False,
                )
                anthropic_content.append({
                    "type": "text",
                    "text": f"[UNEXECUTED_INVALID_TOOL_ARGUMENTS]\n{rejected_summary}",
                })
                anthropic_messages.append({"role": "assistant", "content": anthropic_content})
                receipt_texts = [
                    str(messages[pos].get("content") or "")
                    for pos in range(index + 1, recovery_end)
                ]
                anthropic_messages.append({
                    "role": "user",
                    "content": "\n".join(receipt_texts),
                })
                index = recovery_end
                continue
            for tc in tool_calls:
                if not isinstance(tc, dict):
                    raise ValueError("Anthropic tool call must be an object")
                function = tc.get("function")
                if not isinstance(function, dict):
                    raise ValueError("Anthropic tool call requires a function object")
                call_id = tc.get("id")
                name = function.get("name")
                if not isinstance(call_id, str) or not call_id:
                    raise ValueError("Anthropic tool call requires a non-empty native call ID")
                if not isinstance(name, str) or not name:
                    raise ValueError("Anthropic tool call requires a non-empty function name")
                anthropic_content.append({
                    "type": "tool_use",
                    "id": call_id,
                    "name": name,
                    "input": _safe_json_loads(function.get("arguments")),
                })
            anthropic_messages.append({"role": "assistant", "content": anthropic_content})
            index += 1
            continue

        # Plain user/assistant messages
        if role in ("user", "assistant"):
            continuation = _anthropic_continuation_blocks(msg) if role == "assistant" else []
            if continuation:
                if content and isinstance(content, str):
                    continuation.append({"type": "text", "text": content})
                anthropic_messages.append({"role": role, "content": continuation})
            else:
                anthropic_messages.append({"role": role, "content": content or ""})
        else:
            anthropic_messages.append({"role": "user", "content": str(content or "")})
        index += 1

    if not anthropic_messages:
        anthropic_messages.append({"role": "user", "content": ""})

    system = "\n\n".join(system_parts) if system_parts else None
    return system, anthropic_messages


def _safe_json_loads(s: Any) -> dict:
    """Decode a native call without repairing invalid provider output."""

    if not isinstance(s, str):
        raise ValueError("Anthropic tool call arguments must be a JSON string")
    try:
        value = json.loads(s)
    except json.JSONDecodeError as exc:
        raise ValueError("Anthropic tool call arguments must be valid JSON") from exc
    if not isinstance(value, dict):
        raise ValueError("Anthropic tool call arguments must be a JSON object")
    return value


def _dump_anthropic_block(block: object) -> dict[str, Any]:
    if isinstance(block, dict):
        return dict(block)
    model_dump = getattr(block, "model_dump", None)
    if callable(model_dump):
        dumped = model_dump(exclude_none=True)
        return dict(dumped) if isinstance(dumped, dict) else {}
    return {}


def _parse_anthropic_response(
    response: object,
) -> tuple[str, list[dict] | None, str, list[dict[str, Any]]]:
    """Extract text content and tool_use blocks from an Anthropic response."""
    text_parts: list[str] = []
    reasoning_parts: list[str] = []
    provider_state: list[dict[str, Any]] = []
    tool_calls: list[dict] = []

    for block in getattr(response, "content", None) or []:
        if block.type == "text":
            text_parts.append(block.text)
        elif block.type in {"thinking", "redacted_thinking"}:
            dumped = _dump_anthropic_block(block)
            if dumped:
                provider_state.append(dumped)
            thinking = getattr(block, "thinking", None)
            if thinking:
                reasoning_parts.append(str(thinking))
        elif block.type == "tool_use":
            tool_calls.append({
                "id": block.id,
                "type": "function",
                "function": {
                    "name": block.name,
                    "arguments": (
                        json.dumps(block.input, ensure_ascii=False)
                        if isinstance(block.input, dict)
                        else str(block.input)
                    ),
                },
            })

    return (
        "\n".join(text_parts),
        tool_calls or None,
        "\n".join(reasoning_parts),
        provider_state,
    )


class AnthropicAdapter(BaseAdapter):
    """Adapter for Anthropic Claude API."""

    _convert_messages = staticmethod(_convert_messages_for_anthropic)

    @property
    def provider_name(self) -> str:
        return "anthropic"

    def _get_client(self) -> AsyncAnthropic:
        kwargs = {"api_key": self.api_key, "max_retries": 0, "http_client": TracedAnthropicHttpClient()}
        if self.base_url:
            kwargs["base_url"] = self.base_url
        return AsyncAnthropic(**kwargs)

    async def chat_completion(
        self,
        messages: list[dict],
        model: str,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        extra_body: dict | None = None,
        tools: list[dict] | None = None,
        tool_choice: str | dict | None = None,
    ) -> dict:
        client = self._get_client()
        system, anthropic_messages = _convert_messages_for_anthropic(messages)
        try:
            kwargs = {
                "model": model,
                "messages": anthropic_messages,
                "temperature": temperature,
                "max_tokens": max_tokens or 4096,
            }
            if system:
                kwargs["system"] = system
            if tools:
                kwargs["tools"] = _convert_tools_to_anthropic(tools)
            # Map OpenAI tool_choice to Anthropic's equivalent where possible
            if tool_choice is not None:
                if tool_choice == "none":
                    # Anthropic doesn't support disabling tools once provided;
                    # just don't pass tools when not wanted
                    pass
                elif isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
                    kwargs["tool_choice"] = {"type": "tool", "name": tool_choice["function"]["name"]}
                # "auto" is Anthropic's default — no parameter needed

            parameters = {key: value for key, value in (extra_body or {}).items() if key in MODEL_REQUEST_POLICY["configurable_parameters"]}
            if parameters:
                kwargs["extra_body"] = parameters
            kwargs = provider_request_kwargs(kwargs, self.base_url or "https://api.anthropic.com", "anthropic")
            response = await client.messages.create(**kwargs)
            require_complete_response(getattr(response, "stop_reason", None), max_tokens)
            (
                content_text,
                tool_calls,
                reasoning_content,
                provider_state,
            ) = _parse_anthropic_response(response)
            return {
                "content": content_text or None,
                "reasoning_content": reasoning_content,
                "model": response.model,
                "usage": {
                    "prompt_tokens": response.usage.input_tokens if response.usage else 0,
                    "completion_tokens": response.usage.output_tokens if response.usage else 0,
                    "total_tokens": (response.usage.input_tokens + response.usage.output_tokens) if response.usage else 0,
                },
                "tool_calls": tool_calls,
                "provider_state": provider_state,
            }
        except AuthenticationError as e:
            raise LLMError(f"Anthropic API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"Anthropic API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"Anthropic 调用失败: {e}")

    async def stream_chat_completion(
        self,
        messages: list[dict],
        model: str,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        extra_body: dict | None = None,
    ) -> AsyncGenerator[str, None]:
        """Text-only streaming — no tool calls surfaced."""
        client = self._get_client()
        system, anthropic_messages = _convert_messages_for_anthropic(messages)
        self.last_stream_finish_reason = None
        try:
            kwargs = {
                "model": model,
                "messages": anthropic_messages,
                "temperature": temperature,
                "max_tokens": max_tokens or 4096,
            }
            if system:
                kwargs["system"] = system

            parameters = {key: value for key, value in (extra_body or {}).items() if key in MODEL_REQUEST_POLICY["configurable_parameters"]}
            if parameters:
                kwargs["extra_body"] = parameters
            kwargs = provider_request_kwargs(kwargs, self.base_url or "https://api.anthropic.com", "anthropic")
            async with client.messages.stream(**kwargs) as stream:
                async for event in stream:
                    yield ""
                    if event.type == "text_delta" and event.text:
                        yield event.text
                final_message = await stream.get_final_message()
                self.last_stream_finish_reason = str(
                    getattr(final_message, "stop_reason", None) or "stop"
                )
        except AuthenticationError as e:
            raise LLMError(f"Anthropic API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"Anthropic API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"Anthropic 流式调用失败: {e}")

    async def stream_chat_completion_with_tools(
        self,
        messages: list[dict],
        model: str,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        extra_body: dict | None = None,
        tools: list[dict] | None = None,
        tool_choice: str | dict | None = None,
    ) -> AsyncGenerator[dict, None]:
        """Streaming chat completion that yields both text and tool call deltas.

        Uses Anthropic's streaming events: text_delta, content_block_start (tool_use),
        content_block_delta (input_json_delta).
        """
        client = self._get_client()
        system, anthropic_messages = _convert_messages_for_anthropic(messages)
        try:
            kwargs = {
                "model": model,
                "messages": anthropic_messages,
                "temperature": temperature,
                "max_tokens": max_tokens or 4096,
            }
            if system:
                kwargs["system"] = system
            if tools:
                kwargs["tools"] = _convert_tools_to_anthropic(tools)
            if tool_choice is not None and isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
                kwargs["tool_choice"] = {"type": "tool", "name": tool_choice["function"]["name"]}

            tool_index = 0
            active_tool_index: int | None = None
            tool_args_seen: dict[int, bool] = {}
            finish_reason = "incomplete"
            usage = None
            parameters = {key: value for key, value in (extra_body or {}).items() if key in MODEL_REQUEST_POLICY["configurable_parameters"]}
            if parameters:
                kwargs["extra_body"] = parameters
            kwargs = provider_request_kwargs(kwargs, self.base_url or "https://api.anthropic.com", "anthropic")
            async with client.messages.stream(**kwargs) as stream:
                async for event in stream:
                    if event.type == "text_delta":
                        yield {"type": "content_delta", "delta": event.text}

                    elif event.type == "content_block_start":
                        if event.content_block.type == "tool_use":
                            tool_index += 1  # 0-based → 1-based for compatibility
                            active_tool_index = tool_index - 1
                            tool_args_seen[active_tool_index] = False
                            yield {
                                "type": "tool_call_delta",
                                "index": active_tool_index,
                                "id": event.content_block.id,
                                "name": event.content_block.name,
                                "arguments_delta": "",
                            }

                    elif event.type == "content_block_delta":
                        if event.delta.type == "input_json_delta":
                            if event.delta.partial_json:
                                tool_args_seen[tool_index - 1] = True
                            yield {
                                "type": "tool_call_delta",
                                "index": tool_index - 1,
                                "id": "",  # id was sent in content_block_start
                                "name": None,
                                "arguments_delta": event.delta.partial_json,
                            }
                        elif event.delta.type == "thinking_delta":
                            thinking = str(getattr(event.delta, "thinking", "") or "")
                            if thinking:
                                yield {"type": "reasoning_delta", "delta": thinking}

                    elif event.type == "content_block_stop":
                        if active_tool_index is not None:
                            if not tool_args_seen.get(active_tool_index):
                                yield {
                                    "type": "tool_call_delta",
                                    "index": active_tool_index,
                                    "id": "",
                                    "name": None,
                                    "arguments_delta": "{}",
                                }
                            active_tool_index = None

                    elif event.type == "message_delta":
                        finish_reason = str(event.delta.stop_reason or "stop")

                final_message = await stream.get_final_message()
                _, _, _, provider_state = _parse_anthropic_response(final_message)
                final_usage = getattr(final_message, "usage", None)
                if final_usage is not None:
                    input_tokens = int(getattr(final_usage, "input_tokens", 0) or 0)
                    output_tokens = int(getattr(final_usage, "output_tokens", 0) or 0)
                    usage = {
                        "prompt_tokens": input_tokens,
                        "completion_tokens": output_tokens,
                        "total_tokens": input_tokens + output_tokens,
                    }
                yield {
                    "type": "done",
                    "finish_reason": finish_reason,
                    "usage": usage,
                    "provider_state": provider_state,
                }

        except AuthenticationError as e:
            raise LLMError(f"Anthropic API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"Anthropic API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"Anthropic 流式调用失败: {e}")
