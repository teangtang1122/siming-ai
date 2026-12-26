"""Production orchestration for one workspace-assistant SSE turn."""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import AsyncGenerator
from datetime import datetime, timedelta
from typing import Any

from app.architecture.tool_categories import (
    TOOL_CATEGORY_CONTROLLER,
    tool_category_controller_schema,
    tool_names_for_categories,
)
from app.architecture.uow import commit_session
from app.core.db_helpers import get_project_or_404
from app.core.exceptions import LLMError, NotFoundError, ValidationError
from app.modules.operations.application.trace_capture import correlate
from app.modules.operations.application.trace_decorators import observed
from app.prompts.workspace_assistant import build_workspace_assistant_runtime_system_prompt
from app.services.agent.prompt_builder import build_system_prompt, get_workspace_pack
from app.services.content_store import ensure_project_folder
from app.services.context_orchestrator import ContextOrchestrator
from app.services.conversation_context import (
    ConversationContextError,
    ConversationContextErrorCode,
    ModelToolCapability,
    ToolTransactionState,
)
from app.services.conversation_context.execution_ledger import (
    execution_source_hashes_from_run_steps,
    fold_execution_ledger,
)
from app.services.workspace.assistant_native_turn import WorkspaceNativeTurn
from app.services.workspace.assistant_public_errors import (
    PublicAssistantFailure,
    public_context_failure,
    public_model_failure,
    public_server_failure,
)
from app.services.workspace.assistant_response import (
    _assistant_conversation_to_dict,
    _assistant_message_to_dict,
    finalize_workspace_assistant_turn,
)
from app.services.workspace.assistant_stream_runtime import assistant_cancel_was_explicit
from app.services.workspace.assistant_turn_state import (
    ContextPreparer,
    SseEncoder,
    WorkspaceActionExecutor,
    WorkspaceAssistantTurnState,
    WorkspaceTurnSuperseded,
)
from app.services.workspace.assistant_turn_support import (
    assistant_title_from_message,
    load_durable_reference_context,
    reference_context_audit,
    reference_context_record,
    workspace_category_instruction,
)
from app.services.workspace.chapter_writing_state import load_chapter_writing_state
from app.services.workspace.conversation_context_adapter import (
    build_workspace_context_input,
    workspace_checkpoint_source_turns,
    workspace_execution_ledger_from_run_steps,
)
from app.services.workspace.run_log import (
    create_assistant_run,
    mark_assistant_run,
    run_payload,
)
from app.services.workspace.tool_result_projection import (
    max_model_visible_result_tokens_for_open_tool_schemas,
    max_native_tool_transaction_wrapper_tokens,
)
from app.services.workspace.tool_schemas import (
    build_workspace_tool_schemas,
    select_workspace_tool_names,
)
from app.services.workspace.transcript_import import (
    ensure_workspace_transcript_from_system_conversation,
)

_SCOPE = "project"
_TIMEOUT_SECONDS = 300
_NATIVE_ORCHESTRATION_MAX_OUTPUT_TOKENS = 4096
_FINAL_SYNTHESIS_ATTEMPTS = 2
_FINAL_SYNTHESIS_INSTRUCTION = (
    "业务工具阶段已经结束。禁止继续调用或建议调用任何工具；"
    "只依据本轮已验证的工具结果，直接回答作者最新消息。"
    "必须给出具体结论、依据和仍缺少的信息；不能只声称已分析、已完成或让作者等待。"
)
logger = logging.getLogger(__name__)


class WorkspaceAssistantTurnRunner:
    """Coordinate persistence, context preparation and provider steps."""

    def __init__(
        self,
        *,
        project_id: str,
        payload: Any,
        selected_provider: str,
        gateway: Any,
        registry: Any,
        workspace_factory: Any,
        execute_action: WorkspaceActionExecutor,
        prepare_context: ContextPreparer,
        encode_event: SseEncoder,
    ) -> None:
        self.project_id = project_id
        self.payload = payload
        self.selected_provider = selected_provider
        self.gateway = gateway
        self.registry = registry
        self.workspace_factory = workspace_factory
        self.execute_action = execute_action
        self.prepare_context = prepare_context
        self.encode_event = encode_event

    @observed(
        kind="turn",
        scope_kind="project_conversation",
        scope_id="self.project_id",
        correlations={"conversation_id": "self.payload.conversation_id"},
        output_layer="adapter_output",
    )
    async def events(self, db: Any) -> AsyncGenerator[str, None]:
        supports_native = self._supports_native_tools()
        if not supports_native:
            error = ConversationContextError(
                ConversationContextErrorCode.TOOL_CAPABILITY_UNAVAILABLE,
                "当前模型不支持原生工具调用；Agent 本轮未启动。",
                details={
                    "provider": self.selected_provider or None,
                    "model": self.payload.model,
                    "remediation": "请选择支持原生工具调用的模型。",
                },
            )
            public_error = public_context_failure(error)
            yield self.encode_event({"type": "error", **public_error.to_dict()})
            yield self.encode_event("[DONE]")
            return
        # The outer native Agent emits one tool decision per model call. Its
        # default reserve should not consume the nested writer's context
        # budget; an explicit caller max_tokens remains authoritative.
        payload = (
            self.payload.model_copy(update={"max_tokens": _NATIVE_ORCHESTRATION_MAX_OUTPUT_TOKENS})
            if self.payload.max_tokens is None
            else self.payload
        )
        state = WorkspaceAssistantTurnState(
            db=db,
            project_id=self.project_id,
            payload=payload,
            selected_provider=self.selected_provider,
            supports_function_calling=True,
            encode_event=self.encode_event,
            execute_action=self.execute_action,
            prepare_context=self.prepare_context,
        )
        try:
            self._bootstrap_canonical(state)
            for event in self._setup_records(state):
                yield event
            for event in self._configure(state):
                yield event
            async for event in self._run_iterations(state):
                yield event
            yield state.event({"type": "complete", "data": self._finalize(state)})
            yield state.event("[DONE]")
        except WorkspaceTurnSuperseded:
            db.rollback()
            yield state.event(
                {
                    "type": "superseded",
                    "message": "本轮已被更新的作者消息替换，未继续执行模型或业务工具。",
                }
            )
            yield state.event("[DONE]")
        except (GeneratorExit, asyncio.CancelledError):
            self._handle_cancel(state)
            raise
        except ConversationContextError as exc:
            public_error = public_context_failure(exc)
            logger.warning(
                "Workspace context blocked run=%s code=%s",
                getattr(state.assistant_run, "id", None),
                exc.code.value,
            )
            self._persist_failure(
                state,
                public_error,
                phase="conversation_context_error",
            )
            yield state.event({"type": "error", **public_error.to_dict()})
            yield state.event("[DONE]")
        except LLMError as exc:
            public_error = public_model_failure(exc)
            logger.error(
                "Workspace model request failed run=%s class=%s provider_status=%s parameter=%s",
                getattr(state.assistant_run, "id", None),
                public_error.failure_class,
                public_error.details.get("provider_status"),
                public_error.details.get("parameter"),
            )
            self._persist_failure(state, public_error, phase="llm_error")
            yield state.event({"type": "error", **public_error.to_dict()})
            yield state.event("[DONE]")
        except Exception as exc:
            error_id = uuid.uuid4().hex
            public_error = public_server_failure(error_id)
            logger.error(
                "Workspace assistant failed error_id=%s run=%s type=%s",
                error_id,
                getattr(state.assistant_run, "id", None),
                type(exc).__name__,
            )
            self._persist_failure(state, public_error, phase="server_error")
            yield state.event({"type": "error", **public_error.to_dict()})
            yield state.event("[DONE]")

    def _supports_native_tools(self) -> bool:
        try:
            return bool(self.gateway.supports_tool_calling(self.payload.model))
        except Exception:
            return False

    def _bootstrap_canonical(self, state: WorkspaceAssistantTurnState) -> None:
        payload = state.payload
        if not payload.canonical_conversation_id or payload.conversation_id:
            return
        imported = ensure_workspace_transcript_from_system_conversation(
            state.db,
            project_id=state.project_id,
            system_conversation_id=payload.canonical_conversation_id,
        )
        commit_session(state.db)
        payload.conversation_id = imported.conversation.id

    def _setup_records(self, state: WorkspaceAssistantTurnState) -> list[str]:
        payload = state.payload
        workspace = self.workspace_factory(state.db)
        state.workspace = workspace
        if payload.conversation_id:
            conversation = workspace.conversation(state.project_id, payload.conversation_id)
            if conversation is None:
                raise NotFoundError("助手对话不存在")
            conversation.scope = _SCOPE
            if (
                payload.canonical_conversation_id
                and conversation.canonical_conversation_id != payload.canonical_conversation_id
            ):
                raise ValidationError(
                    "Canonical project conversation does not match the execution transcript"
                )
        else:
            conversation = workspace.create_conversation(
                project_id=state.project_id,
                title=assistant_title_from_message(payload.message),
                scope=_SCOPE,
            )
            state.db.flush()
        conversation.model = payload.model
        conversation.updated_at = datetime.utcnow()
        state.conversation = conversation
        state.reference_context_record = reference_context_record(payload.reference_context)
        state.reference_context_audit = reference_context_audit(payload.reference_context)
        created_at = datetime.utcnow()
        state.user_message = workspace.create_message(
            conversation_id=conversation.id,
            role="user",
            content=payload.message,
            payload_json=self._user_payload_json(state),
            status="completed",
            created_at=created_at,
            updated_at=created_at,
        )
        state.assistant_message = workspace.create_message(
            conversation_id=conversation.id,
            role="assistant",
            content="正在分析需求...",
            status="running",
            payload_json=self._assistant_payload_json(state),
            created_at=created_at + timedelta(microseconds=1),
            updated_at=created_at + timedelta(microseconds=1),
        )
        commit_session(state.db)
        for record in (conversation, state.user_message, state.assistant_message):
            state.db.refresh(record)
        correlate(conversation_id=conversation.id, assistant_message_id=state.assistant_message.id)
        state.assistant_run = create_assistant_run(
            state.db,
            project_id=state.project_id,
            conversation_id=conversation.id,
            user_message_id=state.user_message.id,
            assistant_message_id=state.assistant_message.id,
            scope=_SCOPE,
            model=payload.model,
        )
        current_sequence = int(state.user_message.sequence_no)
        correlate(run_id=str(state.assistant_run.id), operation_id=state.assistant_run.operation_id)
        newer_run_exists = False
        for prior in workspace.conversation_runs(state.project_id, conversation.id):
            if (
                str(prior.id) == str(state.assistant_run.id)
                or str(prior.status or "") not in {"queued", "running"}
            ):
                continue
            prior_user = workspace.message(str(prior.user_message_id or ""))
            prior_sequence = int(getattr(prior_user, "sequence_no", 0) or 0)
            if prior_sequence > current_sequence:
                newer_run_exists = True
                continue
            if 0 < prior_sequence < current_sequence:
                mark_assistant_run(
                    state.db,
                    prior,
                    status="superseded",
                    phase="superseded_by_new_user",
                    error="作品助手任务已被更新的作者消息替换",
                    final_reply="本轮已被更新的作者消息替换，未继续执行业务工具。",
                )
        if newer_run_exists:
            mark_assistant_run(
                state.db,
                state.assistant_run,
                status="superseded",
                phase="superseded_by_new_user",
                error="作品助手任务已被更新的作者消息替换",
                final_reply="本轮已被更新的作者消息替换，未继续执行业务工具。",
            )
        return [
            state.event(
                {
                    "type": "conversation",
                    "conversation": _assistant_conversation_to_dict(conversation),
                    "user_message": _assistant_message_to_dict(state.user_message),
                    "assistant_message": _assistant_message_to_dict(state.assistant_message),
                }
            ),
            state.event({"type": "run", "run": run_payload(state.assistant_run)}),
        ]

    @staticmethod
    def _user_payload_json(state: WorkspaceAssistantTurnState) -> str | None:
        if state.reference_context_record is None:
            return None
        return json.dumps({"reference_context": state.reference_context_record}, ensure_ascii=False)

    @staticmethod
    def _assistant_payload_json(state: WorkspaceAssistantTurnState) -> str:
        payload: dict[str, Any] = {"tool_logs": []}
        if state.reference_context_audit is not None:
            payload["reference_context_audit"] = state.reference_context_audit
        return json.dumps(payload, ensure_ascii=False)

    def _configure(self, state: WorkspaceAssistantTurnState) -> list[str]:
        payload = state.payload
        state.project = get_project_or_404(state.db, state.project_id)
        state.project_folder = str(ensure_project_folder(state.db, state.project))
        commit_session(state.db)
        state.extra_body = (
            {"moshu_operation_id": state.assistant_run.operation_id}
            if state.assistant_run.operation_id
            else {}
        )
        state.selected_text = (
            payload.selected_text
            if payload.selected_text and payload.selected_text.strip()
            else None
        )
        if state.selected_text and payload.selected_text_chapter_id:
            chapter = state.workspace.chapter(state.project_id, payload.selected_text_chapter_id)
            if chapter:
                state.selected_text_chapter_title = str(chapter.title or "") or None
        if payload.active_chapter_draft_id:
            from app.services.workspace.generated_drafts import find_chapter_draft

            draft = find_chapter_draft(
                state.db,
                state.project_id,
                str(payload.active_chapter_draft_id),
            )
            if draft is None or str(draft.status or "") != "pending":
                raise ValidationError("当前编辑器章节草稿已保存、丢弃或失效，请刷新后重试")
        state.authorized_tool_names = set(select_workspace_tool_names())
        state.workspace_tool_name_set = {TOOL_CATEGORY_CONTROLLER}
        state.workspace_tool_schemas = [tool_category_controller_schema(state.authorized_tool_names)]
        state.base_system_prompt = build_system_prompt(
            get_workspace_pack(), outline_batch_count=payload.outline_batch_count
        )
        state.all_write_tool_names = {
            name
            for name in state.authorized_tool_names
            if (definition := self.registry.get(name)) is not None
            and (
                definition.writes_project_data
                or definition.tool_type in {"write", "scheduler"}
            )
        }
        return [
            state.event(
                {
                    "type": "status",
                    "message": "AI 助手开始分析和检索资料...",
                    "tool": "agent_loop",
                }
            )
        ]

    async def _run_iterations(
        self,
        state: WorkspaceAssistantTurnState,
    ) -> AsyncGenerator[str, None]:
        native = WorkspaceNativeTurn(state, self.gateway, self.registry)
        iteration = 1
        while iteration <= 32:
            state.loop_action = "next"
            system_prompt, schemas, tool_choice = self._iteration_contract(state)
            yield state.event(
                {
                    "type": "iteration_start",
                    "iteration": iteration,
                    "message": f"第 {iteration} 轮推理",
                }
            )
            context_events: list[dict[str, Any]] = []
            try:
                messages = await self._prepare_model_step(
                    state,
                    system_prompt=system_prompt,
                    tool_schemas=schemas,
                    tool_choice=tool_choice,
                    event_buffer=context_events,
                )
            except Exception:
                for event in context_events:
                    yield state.event(event)
                raise
            for event in context_events:
                yield state.event(event)
            async for event in native.run(
                messages=messages,
                iteration=iteration,
                tool_schemas=schemas,
                tool_choice=tool_choice,
            ):
                yield event
            if state.loop_action == "synthesize":
                async for event in self._run_final_synthesis(
                    state,
                    iteration=iteration,
                ):
                    yield event
                return
            if state.loop_action == "break":
                return
            iteration += 1
        raise LLMError("作品助手本轮推理步骤已达上限（32 步），已保留当前进度，请继续发送指令。")

    async def _run_final_synthesis(
        self,
        state: WorkspaceAssistantTurnState,
        *,
        iteration: int,
    ) -> AsyncGenerator[str, None]:
        """Finish from persisted read results without replaying business tools."""

        for attempt in range(1, _FINAL_SYNTHESIS_ATTEMPTS + 1):
            state.require_current_run()
            yield state.event(
                {
                    "type": "status",
                    "message": (
                        "模型未返回可用答复，正在进行无工具补偿…"
                        if attempt == 1
                        else "模型未返回结论，正在进行一次无工具补偿重试…"
                    ),
                    "tool": "final_synthesis",
                }
            )
            system_prompt, _, _ = self._iteration_contract(state)
            context_events: list[dict[str, Any]] = []
            messages = await self._prepare_model_step(
                state,
                system_prompt=system_prompt,
                tool_schemas=[],
                tool_choice="none",
                event_buffer=context_events,
                extra_runtime_instruction=(
                    _FINAL_SYNTHESIS_INSTRUCTION
                    if attempt == 1
                    else _FINAL_SYNTHESIS_INSTRUCTION
                    + " 上一次无工具总结没有返回文字，本次必须输出可读的最终答复。"
                ),
                final_synthesis=True,
            )
            for event in context_events:
                yield state.event(event)

            chunks: list[str] = []

            def on_resume(info: dict[str, Any]) -> None:
                del info

            try:
                stream = self.gateway.stream_chat_completion(
                    messages=messages,
                    model=state.payload.model,
                    temperature=state.payload.temperature
                    if state.payload.temperature is not None
                    else 0.3,
                    max_tokens=state.payload.max_tokens,
                    timeout=_TIMEOUT_SECONDS,
                    retry=1,
                    resume=2,
                    on_resume=on_resume,
                    extra_body=state.extra_body,
                )
                async for chunk in stream:
                    text = str(chunk or "")
                    chunks.append(text)
                    state.turn_telemetry.report_model_activity(state.assistant_run, text)
                    yield state.event({"type": "content_delta", "delta": text})
            except Exception:
                if "".join(chunks).strip() or attempt >= _FINAL_SYNTHESIS_ATTEMPTS:
                    raise
                continue

            reply = "".join(chunks).strip()
            if reply:
                state.final_reply = reply
                state.final_model = state.payload.model or ""
                state.final_usage = None
                state.loop_action = "break"
                yield state.event(
                    {
                        "type": "iteration_end",
                        "iteration": iteration,
                        "message": "已依据本轮工具结果生成最终结论",
                    }
                )
                return

        raise LLMError("没有收到模型的文字回复：无工具补偿重试后仍无最终结论")

    def _iteration_contract(
        self,
        state: WorkspaceAssistantTurnState,
    ) -> tuple[str, list[dict[str, Any]], str]:
        state.db.refresh(state.user_message)
        durable_reference = load_durable_reference_context(
            state.user_message, expected=state.reference_context_record
        )
        scoped = state.authorized_tool_names & set(
            tool_names_for_categories(state.active_categories)
        )
        state.workspace_tool_names = sorted(scoped)
        state.workspace_tool_name_set = {TOOL_CATEGORY_CONTROLLER, *state.workspace_tool_names}
        schemas = [
            tool_category_controller_schema(state.authorized_tool_names),
            *build_workspace_tool_schemas(state.workspace_tool_names),
        ]
        state.workspace_tool_schemas = schemas
        # Re-read after every model step. Saving or finishing cataloging in
        # another request must supersede historical "unsaved draft" receipts.
        state.db.expire_all()
        writing_state = load_chapter_writing_state(state.db, state.project_id)
        pending_draft = writing_state["pending_draft"]
        state.active_chapter_draft = (
            pending_draft
            if pending_draft is not None
            and pending_draft["id"] == state.payload.active_chapter_draft_id
            else None
        )
        system_prompt = build_workspace_assistant_runtime_system_prompt(
            base_system_prompt=state.base_system_prompt,
            category_instruction=workspace_category_instruction(
                state.active_categories, category_selected=state.category_selected
            ),
            project_id=state.project_id,
            project_title=str(state.project.title or ""),
            selected_text=state.selected_text,
            selected_text_chapter_id=state.payload.selected_text_chapter_id,
            selected_text_chapter_title=state.selected_text_chapter_title,
            reference_context=durable_reference,
            outline_batch_count=state.payload.outline_batch_count,
            active_chapter_draft=state.active_chapter_draft,
            chapter_writing_state=writing_state,
        )
        return system_prompt, schemas, "required" if not state.category_selected else "auto"

    async def _prepare_model_step(
        self,
        state: WorkspaceAssistantTurnState,
        *,
        system_prompt: str,
        tool_schemas: list[dict[str, Any]],
        tool_choice: str,
        event_buffer: list[dict[str, Any]],
        extra_runtime_instruction: str = "",
        final_synthesis: bool = False,
    ) -> list[dict[str, Any]]:
        durable_conversation, context_input = self._load_context_input(state)
        (
            durable_steps,
            trusted_ledger,
            effective_ledger,
            source_hashes,
        ) = self._execution_snapshot(state, durable_conversation)
        delivered = tuple(
            tx for tx in state.tool_transactions
            if tx.state in {ToolTransactionState.DELIVERED, ToolTransactionState.CONSUMED}
        )

        def reload_turns():
            state.db.expire_all()
            conversation = state.workspace.conversation(
                state.project_id, state.conversation.id
            )
            if conversation is None:
                raise ValidationError("助手对话在 checkpoint 生成期间已不存在")
            messages = tuple(state.workspace.conversation_messages(conversation.id))
            return workspace_checkpoint_source_turns(
                conversation,
                messages,
                project_id=state.project_id,
                before_sequence=context_input.current_user_message.sequence_no,
            )

        async def emit_context_event(event: str, payload: dict[str, Any]) -> None:
            event_buffer.append({"type": event, **payload})

        actual_tools = [] if final_synthesis else tool_schemas
        result_reserve = max_model_visible_result_tokens_for_open_tool_schemas(
            actual_tools, resolve_tool=self.registry.get
        )
        prepared = await state.prepare_context(
            store=state.workspace,
            orchestrator=ContextOrchestrator(state.db),
            conversation=context_input.identity,
            owner_id=state.project_id,
            turns=context_input.turns,
            current_user_message=context_input.current_user_message,
            model=state.payload.model,
            task_type="assistant",
            protocol="native",
            system_prompt=system_prompt,
            current_tools=tuple(actual_tools),
            reload_turns=reload_turns,
            delivered_transactions=delivered,
            trusted_execution_ledger=trusted_ledger,
            effective_execution_ledger=effective_ledger,
            execution_source_hashes=source_hashes,
            provider_wrapper=self._provider_wrapper(
                state,
                final_synthesis=final_synthesis,
            ),
            provider_protocol_state={
                "tool_choice": tool_choice,
                "tool_transport": "native",
            },
            extra_runtime_instruction=extra_runtime_instruction,
            output_reserve_tokens=state.payload.max_tokens,
            max_model_visible_result_tokens_for_open_tools=result_reserve,
            next_step_wrapper=(
                0 if final_synthesis else max_native_tool_transaction_wrapper_tokens()
            ),
            model_capability=ModelToolCapability(
                supports_native_tool_calling=True,
            ),
            event_sink=emit_context_event,
        )
        # ``prepare`` updates the durable budget snapshot on the context state.
        # Persist it before ``require_current_run`` expires the identity map to
        # observe a concurrent superseding turn; otherwise the refresh silently
        # discards the freshly computed budget metrics.
        commit_session(state.db)
        state.require_current_run()
        state.request_budget = prepared.budget
        return prepared.provider_messages

    @staticmethod
    def _provider_wrapper(
        state: WorkspaceAssistantTurnState,
        *,
        final_synthesis: bool = False,
    ) -> dict[str, Any]:
        return {
            "transport": "stream",
            "temperature": state.payload.temperature
            if state.payload.temperature is not None
            else 0.3,
            "max_tokens": state.payload.max_tokens,
            "timeout": _TIMEOUT_SECONDS,
            "retry": 1,
            "resume": 2 if final_synthesis else 8,
            "tool_transport": "none" if final_synthesis else "native",
            "extra_body": state.extra_body or {},
        }

    @staticmethod
    def _load_context_input(state: WorkspaceAssistantTurnState):
        state.db.expire_all()
        conversation = state.workspace.conversation(state.project_id, state.conversation.id)
        if conversation is None:
            raise ValidationError("助手对话在上下文准备期间已不存在")
        messages = tuple(state.workspace.conversation_messages(conversation.id))
        return conversation, build_workspace_context_input(
            conversation,
            messages,
            project_id=state.project_id,
            current_user_message_id=state.user_message.id,
        )

    @staticmethod
    def _execution_snapshot(state: WorkspaceAssistantTurnState, conversation: Any):
        runs = tuple(state.workspace.conversation_runs(state.project_id, conversation.id))
        steps = tuple(step for run in runs for step in state.workspace.run_steps(run.id))
        trusted_ledger = workspace_execution_ledger_from_run_steps(
            conversation, runs, steps, project_id=state.project_id, fold=False
        )
        effective_ledger = fold_execution_ledger(trusted_ledger)
        return (
            steps,
            trusted_ledger,
            effective_ledger,
            execution_source_hashes_from_run_steps(steps),
        )

    @staticmethod
    def _finalize(state: WorkspaceAssistantTurnState) -> dict[str, Any]:
        return finalize_workspace_assistant_turn(
            state.db,
            assistant_run=state.assistant_run,
            assistant_message=state.assistant_message,
            conversation=state.conversation,
            final_reply=state.final_reply,
            applied_actions=state.applied_actions,
            tool_logs=state.tool_logs,
            searched_context=state.searched_context,
            final_model=state.final_model,
            final_usage=state.final_usage,
            visible_reasoning=state.visible_reasoning,
        )

    @staticmethod
    def _handle_cancel(state: WorkspaceAssistantTurnState) -> None:
        if not assistant_cancel_was_explicit():
            return
        if state.assistant_message:
            state.assistant_message.content = "任务已取消，本轮不会再写入章节。"
            state.assistant_message.status = "aborted"
            state.assistant_message.updated_at = datetime.utcnow()
            if state.conversation:
                state.conversation.updated_at = datetime.utcnow()
            commit_session(state.db)
        mark_assistant_run(
            state.db,
            state.assistant_run,
            status="cancelled",
            phase="cancelled",
            error="用户取消了任务",
            final_reply="任务已取消，本轮不会再写入章节。",
        )

    @staticmethod
    def _persist_failure(
        state: WorkspaceAssistantTurnState,
        failure: PublicAssistantFailure,
        *,
        phase: str,
    ) -> None:
        if state.assistant_message:
            state.assistant_message.content = failure.message
            state.assistant_message.status = "error"
            payload: dict[str, Any] = {
                "tool_logs": state.tool_logs,
                "assistant_error": failure.to_dict(),
            }
            if failure.failure_class == "conversation_context":
                payload["conversation_context_error"] = failure.to_dict()
            if state.reference_context_audit is not None:
                payload["reference_context_audit"] = state.reference_context_audit
            state.assistant_message.payload_json = json.dumps(payload, ensure_ascii=False)
            commit_session(state.db)
        if state.assistant_run is not None:
            mark_assistant_run(
                state.db,
                state.assistant_run,
                status="error",
                phase=phase,
                error=failure.persisted_error,
            )
