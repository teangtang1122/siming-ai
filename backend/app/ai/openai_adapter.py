"""OpenAI adapter using the official openai SDK."""
import json as _json
from collections.abc import AsyncGenerator
from typing import Any
from urllib.parse import urlparse

from openai import (
    APIConnectionError,
    APIError,
    APITimeoutError,
    AsyncOpenAI,
    AuthenticationError,
    DefaultAsyncHttpxClient,
)

from app.modules.operations.infrastructure.http_trace import TraceHttpMixin

from ..core.exceptions import LLMError
from .base import BaseAdapter
from .completion_status import require_complete_response
from .request_policy import provider_extra_body, provider_tool_choice, provider_request_kwargs
from .transport_timeouts import model_http_timeout, model_timeout_error, model_connection_error
from .request_delivery import ModelDeliveryMixin


class TracedOpenAIHttpClient(ModelDeliveryMixin, TraceHttpMixin, DefaultAsyncHttpxClient):
    def __init__(self, **kwargs):
        from openai._constants import DEFAULT_TIMEOUT
        kwargs.setdefault("timeout", model_http_timeout(DEFAULT_TIMEOUT))
        super().__init__(**kwargs)


class OpenAIClientProxy:
    """Proxy client that keeps SDK behavior and exposes a stable base_url string."""

    def __init__(self, client: AsyncOpenAI, base_url: str):
        self._client = client
        self.base_url = base_url.rstrip("/")

    def __getattr__(self, name: str):
        return getattr(self._client, name)


def create_openai_compatible_client(api_key: str, base_url: str | None = None):
    """Create an AsyncOpenAI-compatible client with normalized display metadata."""
    kwargs = {"api_key": api_key, "max_retries": 0, "http_client": (
        TracedOpenAIHttpClient(trust_env=False) if base_url and _is_loopback_url(base_url)
        else TracedOpenAIHttpClient()
    )}
    if base_url:
        kwargs["base_url"] = base_url
    client = AsyncOpenAI(**kwargs)
    if base_url:
        return OpenAIClientProxy(client, base_url)
    return client


def _is_loopback_url(base_url: str) -> bool:
    try:
        host = urlparse(base_url).hostname
    except Exception:
        return False
    return host in {"127.0.0.1", "localhost", "::1"}


def _extract_tool_calls(message) -> list[dict] | None:
    """Extract and normalize tool calls from an OpenAI message object."""
    if not message or not message.tool_calls:
        return None
    result = []
    for tc in message.tool_calls:
        result.append({
            "id": tc.id,
            "type": "function",
            "function": {
                "name": tc.function.name,
                "arguments": tc.function.arguments,
            },
        })
    return result or None


def normalize_openai_tool_call_delta(
    tool_call: object,
    buffers: dict[int, dict[str, Any]],
) -> dict[str, Any] | None:
    """Normalize one OpenAI-compatible tool delta without losing its name.

    Some providers send id, function name, and short arguments in one frame,
    while others split them across several frames. Emit the name exactly once
    for either shape so every downstream collector sees the same protocol.
    """

    index = int(getattr(tool_call, "index", 0) or 0)
    call_id = str(getattr(tool_call, "id", "") or "")
    function = getattr(tool_call, "function", None)
    incoming_name = str(getattr(function, "name", "") or "")
    arguments_delta = str(getattr(function, "arguments", "") or "")
    buffer = buffers.setdefault(index, {
        "id": "",
        "name": "",
        "arguments": "",
        "name_emitted": False,
    })
    if call_id:
        buffer["id"] = call_id
    if incoming_name:
        buffer["name"] = incoming_name
    if arguments_delta:
        buffer["arguments"] += arguments_delta

    name_delta = None
    if buffer["name"] and not buffer["name_emitted"]:
        name_delta = buffer["name"]
        buffer["name_emitted"] = True
    if not (call_id or name_delta or arguments_delta):
        return None
    return {
        "type": "tool_call_delta",
        "index": index,
        "id": buffer["id"],
        "name": name_delta,
        "arguments_delta": arguments_delta,
    }


def message_reasoning_content(message: object) -> str:
    """Extract reasoning text used by OpenAI-compatible local endpoints."""
    direct = getattr(message, "reasoning_content", None)
    if direct:
        return str(direct)
    dumped = _model_dump(message)
    for key in ("reasoning_content", "reasoning", "reasoning_text"):
        value = dumped.get(key)
        if isinstance(value, str) and value.strip():
            return value
    return ""


def compact_openai_kwargs(kwargs: dict) -> dict:
    """Remove unset top-level parameters before sending OpenAI-compatible JSON."""
    return {key: value for key, value in kwargs.items() if value is not None}


def _responses_message_content(content: object) -> object:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return str(content or "")

    converted: list[dict] = []
    for part in content:
        if not isinstance(part, dict):
            converted.append({"type": "input_text", "text": str(part)})
            continue
        part_type = str(part.get("type") or "")
        if part_type in {"text", "input_text"}:
            converted.append({"type": "input_text", "text": str(part.get("text") or "")})
            continue
        if part_type in {"image_url", "input_image"}:
            image = part.get("image_url")
            if isinstance(image, dict):
                image_url = image.get("url")
                detail = image.get("detail") or part.get("detail") or "auto"
            else:
                image_url = image
                detail = part.get("detail") or "auto"
            if image_url:
                converted.append({"type": "input_image", "image_url": image_url, "detail": detail})
            continue
        if part_type == "input_file":
            converted.append(dict(part))
            continue
        converted.append({"type": "input_text", "text": _json.dumps(part, ensure_ascii=False)})
    return converted


def _receipted_argument_rejection(messages: list[dict], index: int) -> bool:
    """Only a whole, explicitly unexecuted error transaction can replay bad JSON."""
    calls = messages[index].get("tool_calls") or []
    ids = [call.get("id") for call in calls]
    if not ids or len(set(ids)) != len(ids) or not all(isinstance(i, str) and i for i in ids):
        return False
    receipts = messages[index + 1:index + 1 + len(calls)]
    if len(receipts) != len(calls) or {r.get("tool_call_id") for r in receipts} != set(ids):
        return False
    for receipt in receipts:
        if receipt.get("role") != "tool":
            return False
        try:
            result = _json.loads(receipt.get("content") or "")
            data = result.get("data") or {}
            if result.get("status") != "error" or data.get("executed") is not False or data.get("reason") != "native_tool_arguments_invalid":
                return False
        except (ValueError, TypeError, AttributeError):
            return False
    return True


def _responses_input(messages: list[dict]) -> list[dict]:
    """Convert Chat Completions history into stateless Responses input items."""

    items: list[dict] = []
    for index, message in enumerate(messages):
        role = str(message.get("role") or "user")
        if role == "tool":
            output = message.get("content")
            if not isinstance(output, str):
                output = _json.dumps(output, ensure_ascii=False)
            call_id = message.get("tool_call_id")
            if not isinstance(call_id, str) or not call_id:
                raise ValueError("Responses tool result requires a non-empty native call ID")
            items.append({
                "type": "function_call_output",
                "call_id": call_id,
                "output": output or "",
            })
            continue

        if role == "assistant":
            for state_item in message.get("provider_state") or []:
                if isinstance(state_item, dict) and state_item.get("type") == "reasoning":
                    items.append(dict(state_item))

        content = message.get("content")
        if content not in (None, "", []):
            items.append({
                "type": "message",
                "role": role if role in {"system", "developer", "user", "assistant"} else "user",
                "content": _responses_message_content(content),
            })

        if role != "assistant":
            continue
        for tool_call in message.get("tool_calls") or []:
            function = tool_call.get("function") or {}
            call_id = tool_call.get("id")
            name = function.get("name")
            arguments = function.get("arguments")
            if not isinstance(call_id, str) or not call_id:
                raise ValueError("Responses tool call requires a non-empty native call ID")
            if not isinstance(name, str) or not name:
                raise ValueError("Responses tool call requires a non-empty function name")
            if not isinstance(arguments, str):
                raise ValueError("Responses tool call arguments must be a JSON string")
            if not _receipted_argument_rejection(messages, index):
                try:
                    parsed_arguments = _json.loads(arguments)
                except _json.JSONDecodeError as exc:
                    raise ValueError("Responses tool call arguments must be valid JSON") from exc
                if not isinstance(parsed_arguments, dict):
                    raise ValueError("Responses tool call arguments must be a JSON object")
            items.append({
                "type": "function_call",
                "call_id": call_id,
                "name": name,
                "arguments": arguments,
            })
    return items


def _responses_tools(tools: list[dict] | None) -> list[dict] | None:
    converted: list[dict] = []
    for tool in tools or []:
        if tool.get("type") != "function":
            converted.append(dict(tool))
            continue
        function = tool.get("function") or {}
        item = {
            "type": "function",
            "name": function.get("name"),
            "parameters": function.get("parameters") or {"type": "object", "properties": {}},
        }
        if function.get("description"):
            item["description"] = function["description"]
        if function.get("strict") is not None:
            item["strict"] = function["strict"]
        converted.append(item)
    return converted or None


def _responses_tool_choice(tool_choice: str | dict | None) -> str | dict | None:
    if not isinstance(tool_choice, dict):
        return tool_choice
    if tool_choice.get("type") != "function":
        return tool_choice
    function = tool_choice.get("function") or {}
    name = function.get("name") or tool_choice.get("name")
    return {"type": "function", "name": name} if name else "auto"


def _model_dump(value: object) -> dict:
    if isinstance(value, dict):
        return dict(value)
    model_dump = getattr(value, "model_dump", None)
    if callable(model_dump):
        return model_dump(exclude_none=True)
    return {}


def _responses_provider_state(response: object) -> list[dict]:
    state: list[dict] = []
    for item in getattr(response, "output", None) or []:
        dumped = _model_dump(item)
        if dumped.get("type") == "reasoning" and dumped.get("encrypted_content"):
            state.append(dumped)
    return state


def responses_reasoning_content(response: object) -> str:
    """Extract visible reasoning/summary text from Responses-compatible APIs."""
    parts: list[str] = []
    for item in getattr(response, "output", None) or []:
        dumped = _model_dump(item)
        if dumped.get("type") != "reasoning":
            continue
        for key in ("summary", "content"):
            values = dumped.get(key)
            if not isinstance(values, list):
                continue
            for value in values:
                value_dump = _model_dump(value)
                text = value_dump.get("text") or value_dump.get("content")
                if text:
                    parts.append(str(text))
        for key in ("reasoning_content", "text"):
            if dumped.get(key):
                parts.append(str(dumped[key]))
    return "\n".join(part for part in parts if part.strip())


def _responses_tool_calls(response: object) -> list[dict] | None:
    calls: list[dict] = []
    for item in getattr(response, "output", None) or []:
        if getattr(item, "type", None) != "function_call":
            continue
        calls.append({
            # ``item.id`` identifies the Responses output item, not the native
            # function call. Falling back to it would fabricate a different
            # protocol identity for the later tool result.
            "id": str(getattr(item, "call_id", "") or ""),
            "type": "function",
            "function": {
                "name": str(getattr(item, "name", "")),
                "arguments": str(getattr(item, "arguments", "") or ""),
            },
        })
    return calls or None


def _responses_usage(response: object) -> dict:
    usage = getattr(response, "usage", None)
    return {
        "prompt_tokens": int(getattr(usage, "input_tokens", 0) or 0),
        "completion_tokens": int(getattr(usage, "output_tokens", 0) or 0),
        "total_tokens": int(getattr(usage, "total_tokens", 0) or 0),
    }


class OpenAIAdapter(BaseAdapter):
    """Adapter for OpenAI API (GPT-4, GPT-4o, etc.)."""

    @property
    def provider_name(self) -> str:
        return "openai"

    def _get_client(self) -> AsyncOpenAI:
        return create_openai_compatible_client(self.api_key, self.base_url)

    def _responses_kwargs(
        self,
        *,
        messages: list[dict],
        model: str,
        max_tokens: int | None,
        extra_body: dict | None,
        tools: list[dict] | None = None,
        tool_choice: str | dict | None = None,
        stream: bool = False,
    ) -> dict:
        provider_body = provider_extra_body(
            extra_body, self.base_url, "responses", text_only=not tools,
        )
        text_config: dict | None = None
        if isinstance(provider_body, dict) and "response_format" in provider_body:
            provider_body = dict(provider_body)
            raw_format = provider_body.pop("response_format")
            if isinstance(raw_format, dict):
                fmt_type = raw_format.get("type")
                if fmt_type == "json_schema" and isinstance(raw_format.get("json_schema"), dict):
                    js = raw_format["json_schema"]
                    text_config = {
                        "format": {
                            "type": "json_schema",
                            "name": js.get("name") or "structured_output",
                            "schema": js.get("schema") or {},
                            "strict": bool(js.get("strict", True)),
                        }
                    }
                elif fmt_type == "json_object":
                    text_config = {"format": {"type": "json_object"}}
            if not provider_body:
                provider_body = None
        effective_tool_choice = (
            _responses_tool_choice(
                provider_tool_choice(self.base_url, "responses", tool_choice),
            )
            if tools
            else None
        )
        kwargs = compact_openai_kwargs({
            "model": model,
            "input": _responses_input(messages),
            "max_output_tokens": max_tokens,
            "tools": _responses_tools(tools),
            "tool_choice": effective_tool_choice,
            "text": text_config,
            "include": ["reasoning.encrypted_content"] if tools else None,
            "store": False,
            "stream": True if stream else None,
            "extra_body": provider_body,
        })
        return provider_request_kwargs(kwargs, self.base_url, "responses")

    async def _responses_chat_completion(
        self,
        *,
        messages: list[dict],
        model: str,
        max_tokens: int | None,
        extra_body: dict | None,
        tools: list[dict] | None,
        tool_choice: str | dict | None,
    ) -> dict:
        client = self._get_client()
        response = await client.responses.create(**self._responses_kwargs(
            messages=messages,
            model=model,
            max_tokens=max_tokens,
            extra_body=extra_body,
            tools=tools,
            tool_choice=tool_choice,
        ))
        require_complete_response(
            getattr(getattr(response, "incomplete_details", None), "reason", None)
            or getattr(response, "status", None), max_tokens)
        return {
            "content": str(getattr(response, "output_text", "") or ""),
            "reasoning_content": responses_reasoning_content(response),
            "model": str(getattr(response, "model", model) or model),
            "usage": _responses_usage(response),
            "tool_calls": _responses_tool_calls(response),
            "provider_state": _responses_provider_state(response),
        }

    async def _stream_responses_completion(
        self,
        *,
        messages: list[dict],
        model: str,
        max_tokens: int | None,
        extra_body: dict | None,
        tools: list[dict] | None,
        tool_choice: str | dict | None,
    ) -> AsyncGenerator[dict, None]:
        client = self._get_client()
        stream = await client.responses.create(**self._responses_kwargs(
            messages=messages,
            model=model,
            max_tokens=max_tokens,
            extra_body=extra_body,
            tools=tools,
            tool_choice=tool_choice,
            stream=True,
        ))
        tool_buffers: dict[int, dict[str, Any]] = {}
        completed = False

        async for event in stream:
            event_type = str(getattr(event, "type", ""))
            if event_type == "response.output_text.delta":
                delta = str(getattr(event, "delta", "") or "")
                if delta:
                    yield {"type": "content_delta", "delta": delta}
                continue
            if event_type in {"response.reasoning_summary_text.delta", "response.reasoning_text.delta"}:
                delta = str(getattr(event, "delta", "") or "")
                if delta:
                    yield {"type": "reasoning_delta", "delta": delta}
                continue
            if event_type == "response.output_item.added":
                item = getattr(event, "item", None)
                if getattr(item, "type", None) == "function_call":
                    index = int(getattr(event, "output_index", len(tool_buffers)) or 0)
                    buffer = {
                        "id": str(getattr(item, "call_id", "") or ""),
                        "name": str(getattr(item, "name", "") or ""),
                        "arguments": "",
                    }
                    tool_buffers[index] = buffer
                    yield {
                        "type": "tool_call_delta",
                        "index": index,
                        "id": buffer["id"],
                        "name": buffer["name"],
                        "arguments_delta": "",
                    }
                continue
            if event_type == "response.function_call_arguments.delta":
                index = int(getattr(event, "output_index", 0) or 0)
                delta = str(getattr(event, "delta", "") or "")
                buffer = tool_buffers.setdefault(index, {"id": "", "name": "", "arguments": ""})
                buffer["arguments"] += delta
                if delta:
                    yield {
                        "type": "tool_call_delta",
                        "index": index,
                        "id": buffer["id"],
                        "name": None,
                        "arguments_delta": delta,
                    }
                continue
            if event_type == "response.output_item.done":
                item = getattr(event, "item", None)
                if getattr(item, "type", None) == "function_call":
                    index = int(getattr(event, "output_index", 0) or 0)
                    buffer = tool_buffers.setdefault(index, {"id": "", "name": "", "arguments": ""})
                    call_id = str(getattr(item, "call_id", "") or "")
                    name = str(getattr(item, "name", "") or "")
                    arguments = str(getattr(item, "arguments", "") or "")
                    if (call_id and not buffer["id"]) or (name and not buffer["name"]):
                        buffer["id"] = buffer["id"] or call_id
                        buffer["name"] = buffer["name"] or name
                        yield {
                            "type": "tool_call_delta",
                            "index": index,
                            "id": buffer["id"],
                            "name": buffer["name"],
                            "arguments_delta": "",
                        }
                    if arguments and not buffer["arguments"]:
                        buffer["arguments"] = arguments
                        yield {
                            "type": "tool_call_delta",
                            "index": index,
                            "id": buffer["id"],
                            "name": None,
                            "arguments_delta": arguments,
                        }
                continue
            if event_type == "response.failed":
                response = getattr(event, "response", None)
                error = getattr(response, "error", None)
                raise LLMError(str(getattr(error, "message", None) or error or "Responses API generation failed"))
            if event_type in {"response.completed", "response.incomplete"}:
                response = getattr(event, "response", None)
                completed = True
                incomplete_details = getattr(response, "incomplete_details", None)
                incomplete_reason = getattr(incomplete_details, "reason", None)
                yield {
                    "type": "done",
                    "finish_reason": str(
                        incomplete_reason
                        or getattr(response, "status", None)
                        or ("incomplete" if event_type == "response.incomplete" else "completed")
                    ),
                    "usage": _responses_usage(response),
                    "provider_state": _responses_provider_state(response),
                }

        if not completed:
            yield {
                "type": "done",
                "finish_reason": "incomplete",
                "usage": None,
                "provider_state": [],
            }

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
        try:
            if self.api_protocol == "responses":
                return await self._responses_chat_completion(
                    messages=messages,
                    model=model,
                    max_tokens=max_tokens,
                    extra_body=extra_body,
                    tools=tools,
                    tool_choice=tool_choice,
                )
            client = self._get_client()
            kwargs = compact_openai_kwargs(dict(
                model=model,
                messages=messages,
                temperature=temperature,
                max_tokens=max_tokens,
            ))
            if tools:
                kwargs["tools"] = tools
                tool_choice = provider_tool_choice(self.base_url, "chat_completions", tool_choice)
                if tool_choice is not None:
                    kwargs["tool_choice"] = tool_choice
            provider_body = provider_extra_body(extra_body, self.base_url, text_only=not tools)
            if provider_body:
                kwargs["extra_body"] = provider_body

            response = await client.chat.completions.create(**provider_request_kwargs(kwargs, self.base_url, "chat_completions"))
            choice = response.choices[0]
            require_complete_response(getattr(choice, "finish_reason", None), max_tokens)
            return {
                "content": choice.message.content or "",
                "reasoning_content": message_reasoning_content(choice.message),
                "model": response.model,
                "usage": {
                    "prompt_tokens": response.usage.prompt_tokens if response.usage else 0,
                    "completion_tokens": response.usage.completion_tokens if response.usage else 0,
                    "total_tokens": response.usage.total_tokens if response.usage else 0,
                },
                "tool_calls": _extract_tool_calls(choice.message),
            }
        except AuthenticationError as e:
            raise LLMError(f"OpenAI API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"OpenAI API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"OpenAI 调用失败: {e}")

    async def stream_chat_completion(
        self,
        messages: list[dict],
        model: str,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        extra_body: dict | None = None,
    ) -> AsyncGenerator[str, None]:
        """Text-only streaming — no tool calls surfaced. Use stream_chat_completion_with_tools for tools."""
        self.last_stream_finish_reason = None
        try:
            if self.api_protocol == "responses":
                async for chunk in self._stream_responses_completion(
                    messages=messages,
                    model=model,
                    max_tokens=max_tokens,
                    extra_body=extra_body,
                    tools=None,
                    tool_choice=None,
                ):
                    if chunk.get("type") == "content_delta":
                        yield str(chunk.get("delta") or "")
                    elif chunk.get("type") == "done":
                        self.last_stream_finish_reason = str(
                            chunk.get("finish_reason") or "stop"
                        )
                    else:
                        yield ""  # Transport activity without exposing reasoning as prose.
                return
            client = self._get_client()
            kwargs = compact_openai_kwargs(dict(
                model=model,
                messages=messages,
                temperature=temperature,
                max_tokens=max_tokens,
                stream=True,
            ))
            provider_body = provider_extra_body(extra_body, self.base_url, text_only=True)
            if provider_body:
                kwargs["extra_body"] = provider_body
            stream = await client.chat.completions.create(**provider_request_kwargs(kwargs, self.base_url, "chat_completions"))
            async for chunk in stream:
                yield ""
                choices = getattr(chunk, "choices", None) or []
                if not choices:
                    continue
                if getattr(choices[0], "finish_reason", None):
                    self.last_stream_finish_reason = str(choices[0].finish_reason)
                delta = getattr(getattr(choices[0], "delta", None), "content", None)
                if delta:
                    yield delta
            self.last_stream_finish_reason = self.last_stream_finish_reason or "incomplete"
        except AuthenticationError as e:
            raise LLMError(f"OpenAI API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"OpenAI API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"OpenAI 流式调用失败: {e}")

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
        """Streaming chat completion that yields both text and tool call deltas."""
        try:
            if self.api_protocol == "responses":
                async for chunk in self._stream_responses_completion(
                    messages=messages,
                    model=model,
                    max_tokens=max_tokens,
                    extra_body=extra_body,
                    tools=tools,
                    tool_choice=tool_choice,
                ):
                    yield chunk
                return
            client = self._get_client()
            kwargs = compact_openai_kwargs(dict(
                model=model,
                messages=messages,
                temperature=temperature,
                max_tokens=max_tokens,
                stream=True,
            ))
            if tools:
                kwargs["tools"] = tools
                tool_choice = provider_tool_choice(self.base_url, "chat_completions", tool_choice)
                if tool_choice is not None:
                    kwargs["tool_choice"] = tool_choice
            provider_body = provider_extra_body(extra_body, self.base_url, text_only=not tools)
            if provider_body:
                kwargs["extra_body"] = provider_body

            stream = await client.chat.completions.create(**provider_request_kwargs(kwargs, self.base_url, "chat_completions"))
            # Track tool call accumulation across chunks
            tool_call_buffers: dict[int, dict] = {}
            finish_reason = None
            usage = None

            async for chunk in stream:
                # Track usage from final chunk
                if getattr(chunk, 'usage', None):
                    u = chunk.usage
                    if isinstance(u, dict):
                        usage = {
                            "prompt_tokens": u.get("prompt_tokens", 0),
                            "completion_tokens": u.get("completion_tokens", 0),
                            "total_tokens": u.get("total_tokens", 0),
                        }
                    else:
                        usage = {
                            "prompt_tokens": getattr(u, 'prompt_tokens', 0),
                            "completion_tokens": getattr(u, 'completion_tokens', 0),
                            "total_tokens": getattr(u, 'total_tokens', 0),
                        }

                # OpenAI-compatible providers may emit usage-only or heartbeat
                # chunks with an empty choices list. They are valid stream
                # events and must not terminate the user's generation.
                choices = getattr(chunk, "choices", None) or []
                if not choices:
                    continue
                choice = choices[0]
                delta = getattr(choice, "delta", None)
                finish_reason = getattr(choice, "finish_reason", None) or finish_reason
                if delta is None:
                    continue

                # Text content delta
                content = getattr(delta, "content", None)
                if content:
                    yield {"type": "content_delta", "delta": content}

                reasoning = message_reasoning_content(delta)
                if reasoning:
                    yield {"type": "reasoning_delta", "delta": reasoning}

                # Tool call deltas
                tool_calls = getattr(delta, "tool_calls", None)
                if tool_calls:
                    for tc in tool_calls:
                        event = normalize_openai_tool_call_delta(tc, tool_call_buffers)
                        if event:
                            yield event

            yield {
                "type": "done",
                "finish_reason": finish_reason or "incomplete",
                "usage": usage,
            }

        except AuthenticationError as e:
            raise LLMError(f"OpenAI API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"OpenAI API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"OpenAI 流式调用失败: {e}")
