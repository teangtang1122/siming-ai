"""Gemini adapter using Google's OpenAI-compatible API endpoint."""
from typing import AsyncGenerator, Optional

from openai import APIConnectionError, APIError, APITimeoutError, AuthenticationError

from ..core.exceptions import LLMError
from .base import BaseAdapter
from .transport_timeouts import model_timeout_error, model_connection_error
from .completion_status import require_complete_response
from .openai_adapter import (
    _extract_tool_calls,
    compact_openai_kwargs,
    create_openai_compatible_client,
    message_reasoning_content,
    normalize_openai_tool_call_delta,
)
from .request_policy import provider_extra_body, provider_tool_choice, provider_request_kwargs


class GeminiAdapter(BaseAdapter):
    """Adapter for Google Gemini through the OpenAI-compatible API."""

    DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"

    @property
    def provider_name(self) -> str:
        return "gemini"

    def _get_client(self):
        return create_openai_compatible_client(
            self.api_key,
            self.base_url or self.DEFAULT_BASE_URL,
        )

    @staticmethod
    def _normalize_model(model: str) -> str:
        return model.removeprefix("models/")

    @staticmethod
    def _usage_payload(usage) -> dict:
        if not usage:
            return {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
        if isinstance(usage, dict):
            return {
                "prompt_tokens": usage.get("prompt_tokens", 0),
                "completion_tokens": usage.get("completion_tokens", 0),
                "total_tokens": usage.get("total_tokens", 0),
            }
        return {
            "prompt_tokens": getattr(usage, "prompt_tokens", 0),
            "completion_tokens": getattr(usage, "completion_tokens", 0),
            "total_tokens": getattr(usage, "total_tokens", 0),
        }

    async def chat_completion(
        self,
        messages: list[dict],
        model: str,
        temperature: float = 0.7,
        max_tokens: Optional[int] = None,
        extra_body: Optional[dict] = None,
        tools: Optional[list[dict]] = None,
        tool_choice: Optional[str | dict] = None,
    ) -> dict:
        client = self._get_client()
        model = self._normalize_model(model)
        kwargs = compact_openai_kwargs(dict(
            model=model,
            messages=messages,
            temperature=temperature,
            max_tokens=max_tokens,
        ))
        provider_body = provider_extra_body(
            extra_body, self.base_url or self.DEFAULT_BASE_URL, text_only=not tools,
        )
        if provider_body:
            kwargs["extra_body"] = provider_body
        if tools:
            kwargs["tools"] = tools
            tool_choice = provider_tool_choice(
                self.base_url or self.DEFAULT_BASE_URL, "chat_completions", tool_choice,
            )
            if tool_choice is not None:
                kwargs["tool_choice"] = tool_choice

        try:
            response = await client.chat.completions.create(**provider_request_kwargs(kwargs, self.base_url or self.DEFAULT_BASE_URL, "chat_completions"))
            choice = response.choices[0]
            require_complete_response(getattr(choice, "finish_reason", None), max_tokens)
            return {
                "content": choice.message.content or "",
                "reasoning_content": message_reasoning_content(choice.message),
                "model": response.model,
                "usage": self._usage_payload(response.usage),
                "tool_calls": _extract_tool_calls(choice.message),
            }
        except AuthenticationError as e:
            raise LLMError(f"Gemini API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"Gemini API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"Gemini 调用失败: {e}")

    async def stream_chat_completion(
        self,
        messages: list[dict],
        model: str,
        temperature: float = 0.7,
        max_tokens: Optional[int] = None,
        extra_body: Optional[dict] = None,
    ) -> AsyncGenerator[str, None]:
        client = self._get_client()
        model = self._normalize_model(model)
        self.last_stream_finish_reason = None
        kwargs = compact_openai_kwargs(dict(
            model=model,
            messages=messages,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=True,
        ))
        provider_body = provider_extra_body(
            extra_body, self.base_url or self.DEFAULT_BASE_URL, text_only=True,
        )
        if provider_body:
            kwargs["extra_body"] = provider_body

        try:
            stream = await client.chat.completions.create(**provider_request_kwargs(kwargs, self.base_url or self.DEFAULT_BASE_URL, "chat_completions"))
            async for chunk in stream:
                yield ""
                choices = getattr(chunk, "choices", None)
                if not choices:
                    continue
                finish_reason = getattr(choices[0], "finish_reason", None)
                if finish_reason:
                    self.last_stream_finish_reason = str(finish_reason)
                delta = getattr(choices[0], "delta", None)
                content = getattr(delta, "content", None) if delta is not None else None
                if content:
                    yield content
            self.last_stream_finish_reason = self.last_stream_finish_reason or "incomplete"
        except AuthenticationError as e:
            raise LLMError(f"Gemini API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"Gemini API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"Gemini 流式调用失败: {e}")

    async def stream_chat_completion_with_tools(
        self,
        messages: list[dict],
        model: str,
        temperature: float = 0.7,
        max_tokens: Optional[int] = None,
        extra_body: Optional[dict] = None,
        tools: Optional[list[dict]] = None,
        tool_choice: Optional[str | dict] = None,
    ) -> AsyncGenerator[dict, None]:
        client = self._get_client()
        model = self._normalize_model(model)
        kwargs = compact_openai_kwargs(dict(
            model=model,
            messages=messages,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=True,
        ))
        provider_body = provider_extra_body(
            extra_body, self.base_url or self.DEFAULT_BASE_URL, text_only=not tools,
        )
        if provider_body:
            kwargs["extra_body"] = provider_body
        if tools:
            kwargs["tools"] = tools
            tool_choice = provider_tool_choice(
                self.base_url or self.DEFAULT_BASE_URL, "chat_completions", tool_choice,
            )
            if tool_choice is not None:
                kwargs["tool_choice"] = tool_choice

        try:
            stream = await client.chat.completions.create(**provider_request_kwargs(kwargs, self.base_url or self.DEFAULT_BASE_URL, "chat_completions"))
            tool_call_buffers: dict[int, dict] = {}
            finish_reason = None
            usage = None
            reasoning_buffer = ""
            async for chunk in stream:
                if getattr(chunk, "usage", None):
                    usage = self._usage_payload(chunk.usage)
                choices = getattr(chunk, "choices", None)
                if not choices:
                    continue
                delta = getattr(choices[0], "delta", None)
                finish_reason = getattr(choices[0], "finish_reason", None) or finish_reason
                if delta is None:
                    continue
                if delta.content:
                    yield {"type": "content_delta", "delta": delta.content}
                reasoning = message_reasoning_content(delta)
                if reasoning:
                    reasoning_buffer += reasoning
                    yield {"type": "reasoning_delta", "delta": reasoning}
                if delta.tool_calls:
                    for tc in delta.tool_calls:
                        event = normalize_openai_tool_call_delta(tc, tool_call_buffers)
                        if event:
                            yield event
            yield {
                "type": "done",
                "finish_reason": finish_reason or "incomplete",
                "usage": usage,
                "reasoning_content": reasoning_buffer,
            }
        except AuthenticationError as e:
            raise LLMError(f"Gemini API Key 无效: {e}")
        except APITimeoutError as e:
            raise model_timeout_error(e) from e
        except APIConnectionError as e:
            raise model_connection_error(e) from e
        except APIError as e:
            raise LLMError(f"Gemini API 错误: {e}")
        except LLMError:
            raise
        except Exception as e:
            raise LLMError(f"Gemini 流式调用失败: {e}")
