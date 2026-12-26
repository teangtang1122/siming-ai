"""Helper routines for checkpoint generation budget, retry compatibility, and stale cleanup."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta, timezone
from typing import Any

from app.core.config import get_settings
from app.core.exceptions import LLMError

from .budget import TokenCounter
from .checkpoint_prompt import checkpoint_navigation_json_schema
from .contracts import AuthorQuote, GenerationModelBinding
from .errors import ConversationContextError, ConversationContextErrorCode

_ACTIVE_CHECKPOINT_ATTEMPTS: set[str] = set()
_STALE_COMPRESSING_SECONDS = 600


def checkpoint_output_tokens(binding: GenerationModelBinding) -> int:
    return min(get_settings().checkpoint_output_tokens, max(1, binding.max_output_tokens))


def should_retry_without_response_format(exc: Exception) -> bool:
    if not isinstance(exc, LLMError):
        return False
    text = str(exc).lower()
    return any(
        token in text
        for token in (
            "response_format",
            "json_schema",
            "text.format",
            "structured output",
            "unsupported parameter",
            "unknown parameter",
            "strict",
            "400",
            "422",
        )
    )


def is_stale_in_flight_record(record: Any) -> bool:
    record_id = str(getattr(record, "id", "") or "")
    if record_id and record_id in _ACTIVE_CHECKPOINT_ATTEMPTS:
        return False
    timestamp = getattr(record, "updated_at", None) or getattr(record, "created_at", None)
    if not isinstance(timestamp, datetime):
        return False
    now = datetime.now(timezone.utc) if timestamp.tzinfo else datetime.utcnow()
    return (now - timestamp) >= timedelta(seconds=_STALE_COMPRESSING_SECONDS)


def checkpoint_completion_body(*, include_response_format: bool = True) -> dict[str, Any]:
    body: dict[str, Any] = {"moshu_context_manifest_disabled": True}
    if include_response_format:
        body["response_format"] = {
            "type": "json_schema",
            "json_schema": checkpoint_navigation_json_schema(),
        }
    return body


def checkpoint_prompt_fits(
    *,
    messages: Sequence[Mapping[str, Any]],
    binding: GenerationModelBinding,
    counter: TokenCounter,
    safety_margin_tokens: int,
    output_tokens: int | None = None,
) -> bool:
    output = output_tokens or checkpoint_output_tokens(binding)
    body = checkpoint_completion_body()
    rendered_request = {
        "messages": list(messages),
        "tools": [],
        "tool_choice": "none",
        "temperature": 0,
        "max_tokens": output,
        "response_format": body.get("response_format"),
        "provider_wrapper": {key: value for key, value in body.items() if key != "response_format"},
    }
    return counter.count_value(rendered_request) <= max(
        0, binding.context_window_tokens - output - safety_margin_tokens
    )


def prior_quote_output_tokens(quotes: Sequence[AuthorQuote], counter: TokenCounter) -> int:
    required_output = {
        "schema": "conversation_checkpoint_navigation.v1",
        "semantic_navigation": {
            "authority": "non_authoritative_navigation",
            "current_objectives": [],
            "resolved_decisions": [],
            "superseded_directions": [],
            "unresolved_questions": [],
            "next_context_needed": [],
        },
        "author_quote_positions": [],
        "prior_author_quote_states": [
            {
                "message_id": quote.message_id,
                "start_char": quote.start_char,
                "end_char": quote.end_char,
                "quote_sha256": quote.quote_sha256,
                "status": "active",
            }
            for quote in quotes
            if not quote.superseded
        ],
    }
    return counter.count_value(required_output)


def require_prior_quote_rollup_capacity(
    *,
    active: Any,
    binding: GenerationModelBinding,
    counter: TokenCounter,
) -> int:
    active_quotes = tuple(
        quote
        for quote in (active.checkpoint.author_quotes if active is not None else ())
        if not quote.superseded
    )
    required_tokens = prior_quote_output_tokens(active_quotes, counter)
    output_limit = max(1, binding.max_output_tokens)
    if required_tokens > output_limit:
        raise ConversationContextError(
            ConversationContextErrorCode.REQUIRED_STATE_OVER_CAPACITY,
            "仍有效的作者原话状态无法完整放入 checkpoint 模型输出预算。",
            details={
                "active_author_quote_count": len(active_quotes),
                "required_output_tokens": required_tokens,
                "checkpoint_output_limit": output_limit,
            },
        )
    return required_tokens
