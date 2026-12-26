"""Model selection for project cataloging."""
from __future__ import annotations

from ...modules.model_runtime.application.execution import model_executor as LLMGateway
from ...modules.model_runtime.domain.configuration import TaskModelSelection


def cataloging_model_selection(model_override: str | None = None) -> TaskModelSelection:
    return LLMGateway.select_model_for_task(
        task_type="cataloging",
        model_override=model_override,
    )


def default_cataloging_model(model_override: str | None = None) -> str | None:
    return cataloging_model_selection(model_override).model


def cataloging_extra_body(
    model: str | None,
    *,
    cwd: str | None = None,
    attachments: list[str] | None = None,
) -> dict | None:
    del cwd, attachments
    base: dict | None = {"moshu_task_type": "cataloging"}
    if model == "local_llama_cpp:qwen3.8-27b-q3":
        # Cataloging has a fixed tool set. Its prior thinking turn generated
        # 9,732 tokens over 315 seconds before making a four-record repair;
        # the same model can call the corrected cataloging schema directly.
        base["chat_template_kwargs"] = {"enable_thinking": False}
    return base
