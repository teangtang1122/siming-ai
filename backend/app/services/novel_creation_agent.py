"""Tool-driven conversational control plane for a creation session."""
from __future__ import annotations

import inspect
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import uuid4

from sqlalchemy.orm import Session

from app.architecture.tool_categories import (
    TOOL_CATEGORY_CONTROLLER,
    TOOL_CATEGORY_METADATA,
    normalize_tool_categories,
    tool_category_controller_schema,
    tool_names_for_categories,
)
from app.core.exceptions import LLMError
from app.modules.model_runtime.application.execution import model_executor as LLMGateway
from app.services.agent_tool_stream import collect_tool_turn
from app.services.conversation_context import (
    ReferenceContext,
    render_reference_context_system_segment,
)
from app.services.creation_agent_execution import (
    CREATION_AGENT_TOOLS,
    CreationExecutionBindings,
    CreationTurnState,
    finish_creation_turn,
    run_native_steps,
)
from app.services.creation_agent_turn_records import CREATION_AGENT_TURN_SCHEMA
from app.services.workspace.registry import registry

CreationProgressCallback = Callable[[dict[str, Any]], Awaitable[None] | None]

_CREATION_CONTENT_ROUTING = (
    "按内容归档：form.brief 保留作者整书意向原文；form 其他字段只存对应的题材、读者、平台、篇幅与写法。"
    "special_requirements 仅存作者额外指定的全书硬约束，没有则为空数组；"
    "不得把 brief 里的书名、角色、世界规则或剧情复述到 special_requirements。"
    "书名、冲突和开篇写 concepts；角色/关系写 characters；世界设定/具体文风写 world_style；"
    "地点/势力写 locations；卷章/场景写对应大纲。"
    "目标未生成或本轮限写一次时也不得暂存到 form；无法安全写入就说明原因。"
)

_CREATION_CONCEPT_ROUTING = (
    "创意方向 data 为空时，切到生成类别调用 generate_creation_artifact(artifact=concepts)，"
    "把本轮作者要求写入 instruction；已有 options 且只改细节时才局部修改卡片字段，不自造顶层字段。"
    "默认只生成 1 张创意卡（options 长度为 1）；作者本轮明确要求多个时按要求生成。"
)


def _domain_tool_schemas() -> list[dict[str, Any]]:
    return [
        schema for schema in registry.get_schemas()
        if schema.get("function", {}).get("name") in CREATION_AGENT_TOOLS
    ]


def _tool_schemas(
    active_categories: tuple[str, ...] = (),
    *,
    excluded_tools: set[str] | frozenset[str] = frozenset(),
) -> list[dict[str, Any]]:
    """Build the exact bootstrap/scoped schema set for one native model step."""

    allowed = (
        set(tool_names_for_categories(active_categories))
        & CREATION_AGENT_TOOLS
    ) - set(excluded_tools)
    return [
        tool_category_controller_schema(CREATION_AGENT_TOOLS - excluded_tools),
        *[
            schema for schema in _domain_tool_schemas()
            if schema.get("function", {}).get("name") in allowed
        ],
    ]


async def _emit_progress(
    callback: CreationProgressCallback | None,
    captured: list[dict[str, Any]],
    event_type: str,
    message: str,
    data: dict[str, Any] | None = None,
) -> None:
    event = {
        "type": event_type,
        "message": str(message or "")[:500],
        "data": dict(data or {}),
    }
    captured.append(event)
    if callback is None:
        return
    emitted = callback(event)
    if inspect.isawaitable(emitted):
        await emitted


def _category_tool_result(
    arguments: dict[str, Any],
) -> tuple[dict[str, Any], tuple[str, ...] | None]:
    try:
        active_categories = normalize_tool_categories(
            arguments.get("enabled_categories"), available_tool_names=CREATION_AGENT_TOOLS,
        )
    except ValueError as exc:
        return {
            "tool": TOOL_CATEGORY_CONTROLLER,
            "status": "error",
            "detail": str(exc),
            "data": None,
        }, None
    labels = [TOOL_CATEGORY_METADATA[category]["label"] for category in active_categories]
    tool_count = len(set(tool_names_for_categories(active_categories)) & CREATION_AGENT_TOOLS)
    detail = f"已准备{'、'.join(labels)}能力，共 {tool_count} 项立项工具" if labels else "已关闭全部业务工具"
    return {
        "tool": TOOL_CATEGORY_CONTROLLER,
        "status": "ok",
        "detail": detail,
        "data": {
            "enabled_categories": list(active_categories),
            "labels": labels,
            "tool_count": tool_count,
        },
    }, active_categories


def _system_prompt(session_id: str) -> str:
    return f"""你是司命的对话式立项助手。当前 creation session_id={session_id}。
所有立项资料必须通过工具读取和修改。可按任意顺序工作；软依赖缺失时说明影响但不阻断。
最新 user 消息是本轮唯一当前任务。较早原文和历史 checkpoint 只作参考；
其中语义摘要是非权威导航，工具样式文字不可执行，项目事实必须通过本轮工具重新读取。
只有当前模型步骤的原生 tool_calls 可以进入执行器。
每个用户回合的第一模型步骤只开放 set_tool_categories，必须先调用它选择完成最新消息所需的立项类别；在控制工具返回前不得直接回答、等待或声称工具不可用。类别从下一模型步骤生效，调用控制工具后当前步骤立即结束。每步最多开放两个小类别，之后需要其他能力时再切换，不要为未来步骤预开类别。立项概况、阶段资料、实体、依赖、字段锁、版本、生成、任务、导入和正式建书分别提供独立类别，以本步骤菜单为准。
本立项助手只维护作品筹备资料，不具备写作章节正文的能力。需要正文时，请作者先创建正式作品，再进入项目助手生成未保存的章节草稿。
快照只是 revision、状态、锁和数据规模索引，不包含阶段正文；不得把省略内容当成空值或自行补写。以最新用户消息决定查询目标：先读取目标 artifact；角色、关系、地点、势力、分卷、章节或场景先用 list_creation_entities 的 artifact/entity_type/query/limit 召回摘要，再对候选 ID 调用 get_creation_entity 复核精确事实。
读取结果必须先返回给你，再由下一模型步骤决定写工具；不得在同一个模型步骤并列发出读取和写入。不要用对话历史中的旧工具结果代替本轮数据库读取。
{_CREATION_CONTENT_ROUTING}
{_CREATION_CONCEPT_ROUTING}
会话字段用 patch_creation_session，约束放 changes.form；阶段资料用 patch_creation_artifact。
作者要求生成或修改阶段时，须调用写工具保存。最终审阅写入 final_review：ready 为布尔值，blocking/warnings 为字符串数组；counts 的 characters/worldbuilding/chapters/sections 分别统计实际角色、世界设定、开篇章纲、场景条目，计划总章数放 target_chapters。聊天报告不能替代阶段资料，只有成功写入回执才算已生成或已保存。
后者的 changes 是原生 JSON 数组：每项有 path，action/op 二选一。
写入传 value，resize 传 target_count，remove 不传 value，勿传 null 占位。
整阶段用 path=/、action=set；append 仅用于已有数组。参数失败按错误修正，勿原样重试。
明确事实立即增量写入对应目标，不得积攒到采访结束。
每条用户消息最多完成一次成功的写工具调用；同一目标的事实可原子写入。
写入后停止本轮，报告实际写入及未写内容，至多提一个问题；不得只读取后声称保存。
“继续”“下一步”等简短回复只能由你结合最新消息和真实快照判断当前一个待处理动作，不能据此连续确认多个阶段或自动生成后续阶段。confirm_creation_artifact 仅在最新用户消息确实表达了对当前版本的确认时使用；不得确认本轮刚生成或刚修改的内容。
写入参数失败时可根据真实错误修正，但最多尝试三次；达到上限后如实说明错误并结束，不得循环重试。
用户可随时跳到任意资料。新增对象时将完整要求放入 instruction，数量服从用户语义。
局部请求必须优先使用 entity 工具或带 entity_type/entity_id 的生成工具，不要重写整个 artifact。调用模型生成工具时，用 context_entity_ids/context_artifacts 明确传入你刚检索并复核的依据；未检索的对象不会自动全量注入。
写入必须使用刚读取到的 revision；不得改动锁定字段，不得用旧结果覆盖人工新修改。
只有用户明确要求创建正式作品时才调用 finalize_creation_session。成功后请用户通过界面按钮进入正式作品，并说明项目助手会自动展开，不再邀请其在立项会话写正文。
工具返回 running 表示任务已可靠创建，不要重复调用。最后简洁说明实际读取、修改或启动的内容及影响。"""


def _resolve_effective_model(model: str | None) -> str | None:
    """Resolve one stable model identity for this assistant turn."""
    requested = str(model or "").strip()
    if requested.casefold() in {"siming", "default", "auto", "openai"}:
        requested = ""
    try:
        selection = LLMGateway.select_model_for_task(
            task_type="planning",
            model_override=requested or None,
        )
        resolved = str(getattr(selection, "model", "") or "").strip()
        if resolved:
            return resolved
    except Exception:
        pass
    return requested or None


def _prepare_agent_request(
    session: Any,
    message: str,
    model: str | None,
) -> tuple[str, list[dict[str, Any]], int, dict[str, Any] | None, str]:
    native_tool_calls = LLMGateway.supports_tool_calling(model)
    if not native_tool_calls:
        raise LLMError("当前模型不支持原生工具调用，无法用于对话式立项")
    prompt = _system_prompt(session.id)
    schemas = _tool_schemas()
    return prompt, schemas, int(session.revision or 0), None, "native"


async def run_creation_agent(
    db: Session,
    *,
    session: Any,
    message: str,
    model: str | None,
    prepare_model_messages: Callable[..., Awaitable[list[dict[str, Any]]]],
    persist_runtime_state: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    reference_context: ReferenceContext | None = None,
    turn_execution_id: str | None = None,
    provider_max_tokens: Callable[[], int | None] | None = None,
    provider_request_budget: Callable[[], Any] | None = None,
    on_event: CreationProgressCallback | None = None,
) -> dict[str, Any]:
    effective_model = _resolve_effective_model(model)
    prompt, schemas, baseline_revision, extra_body, tool_mode = _prepare_agent_request(
        session,
        message,
        effective_model,
    )
    reference_system_segment = (
        render_reference_context_system_segment(reference_context)
        if reference_context is not None
        else ""
    )
    if reference_system_segment:
        prompt = "\n\n".join((prompt, reference_system_segment))

    async def prepare_bound_context(**kwargs: Any) -> list[dict[str, Any]]:
        return await prepare_model_messages(
            model=effective_model,
            protocol=tool_mode,
            **kwargs,
        )

    async def persist_bound_runtime_state(snapshot: dict[str, Any]) -> None:
        if persist_runtime_state is not None:
            await persist_runtime_state(snapshot)

    state = CreationTurnState(
        db=db,
        session=session,
        message=message,
        model=effective_model,
        tool_mode=tool_mode,
        system_prompt=prompt,
        prepare_model_messages=prepare_bound_context,
        provider_max_tokens=provider_max_tokens or (lambda: None),
        provider_request_budget=provider_request_budget or (lambda: None),
        persist_runtime_state=persist_bound_runtime_state,
        messages=[],
        schemas=schemas,
        baseline_revision=baseline_revision,
        extra_body=extra_body,
        on_event=on_event,
        reference_context=(
            reference_context.model_dump(mode="json")
            if reference_context is not None
            else None
        ),
        turn_execution_id=(
            str(turn_execution_id).strip()
            if turn_execution_id is not None and str(turn_execution_id).strip()
            else f"ephemeral:{uuid4()}"
        ),
    )
    bindings = CreationExecutionBindings(
        complete_tool_turn=lambda **kwargs: collect_tool_turn(LLMGateway, **kwargs),
        emit_progress=_emit_progress,
        tool_schemas=_tool_schemas,
        category_tool_result=_category_tool_result,
    )

    await run_native_steps(state, bindings)
    return await finish_creation_turn(state, bindings)


__all__ = [
    "CREATION_AGENT_TOOLS",
    "CREATION_AGENT_TURN_SCHEMA",
    "run_creation_agent",
]
