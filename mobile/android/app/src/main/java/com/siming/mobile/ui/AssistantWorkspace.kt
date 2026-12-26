package com.siming.mobile.ui

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material.icons.outlined.History

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.StopCircle
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.siming.mobile.data.AssistantModelRoute
import com.siming.mobile.data.formatApiDateTime
import com.siming.mobile.data.agent.MobileConversationContextErrorCode
import kotlinx.coroutines.delay

internal data class AssistantQuickAction(
    val label: String,
    val prompt: String,
)

internal val assistantQuickActions = listOf(
    AssistantQuickAction("续写下一章", "用质量模式续写下一章。先读取与本章相关的角色、世界观和大纲信息，再开始写作；保持已有设定，不要自行改名或重写核心规则。"),
    AssistantQuickAction("规划后 3 章", "基于当前主线和已完成正文，规划接下来 3 章细纲。每章给出推进目标、冲突、关键角色和章末钩子。"),
    AssistantQuickAction("检查人物动机", "检查当前主要角色的目标、冲突和行为动机是否与最近正文一致；指出可能 OOC 的位置，并给出最小修改建议。"),
    AssistantQuickAction("检查世界观冲突", "结合现有世界观设定和最近正文，检查规则冲突、时间线矛盾和新增但未建档的设定。"),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AssistantWorkspace(
    projectId: String,
    viewModel: MainViewModel,
    onConfigureDirectApi: () -> Unit,
) {
    var prompt by rememberSaveable { mutableStateOf("") }
    var showModels by rememberSaveable { mutableStateOf(false) }
    var showHistory by rememberSaveable { mutableStateOf(false) }
    val ui by viewModel.uiState
    val connection by viewModel.connection.collectAsStateWithLifecycle()
    val directApi = (ui.directApiProfiles.firstOrNull {
        it.id == ui.directApiTaskProfiles[com.siming.mobile.data.network.DirectApiConfig.TASK_ASSISTANT]
    } ?: ui.directApi)?.let { it.copy(model = it.taskModels[com.siming.mobile.data.network.DirectApiConfig.TASK_ASSISTANT] ?: it.model) }
    val defaultRoute = if (directApi == null && connection != null) "pc" else "mobile"
    var modelRoute by rememberSaveable(projectId, defaultRoute) { mutableStateOf(defaultRoute) }
    val listState = rememberLazyListState()

    val canUseAi = if (modelRoute == "mobile") directApi != null else connection != null

    LaunchedEffect(projectId, modelRoute) {
        viewModel.refreshAssistantConversations(projectId, modelRoute = if (modelRoute == "mobile") AssistantModelRoute.MobileKey else AssistantModelRoute.Pc)
    }

    val belongsToProject = ui.assistantProjectId == null || ui.assistantProjectId == projectId

    LaunchedEffect(ui.pendingAssistantRequest, ui.pendingAssistantRequestProjectId, canUseAi, ui.assistantRunning) {
        val queued = ui.pendingAssistantRequest
        val matchesProject = ui.pendingAssistantRequestProjectId == null || ui.pendingAssistantRequestProjectId == projectId
        if (!queued.isNullOrBlank() && matchesProject && canUseAi && !ui.assistantRunning) {
            val outgoing = viewModel.takePendingAssistantRequest(projectId) ?: return@LaunchedEffect
            viewModel.runAssistant(
                projectId,
                outgoing,
                if (modelRoute == "mobile") AssistantModelRoute.MobileKey else AssistantModelRoute.Pc,
            )
        }
    }

    LaunchedEffect(ui.assistantLiveTurnId, ui.assistantMessages.lastOrNull()?.id) {
        if (ui.assistantLiveTurnId != null || ui.assistantMessages.isNotEmpty()) {
            runCatching { listState.animateScrollToItem(maxOf(0, listState.layoutInfo.totalItemsCount - 1)) }
        }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { showModels = true }, enabled = !ui.assistantRunning, modifier = Modifier.weight(1f)) {
                Text(if (modelRoute == "pc") "电脑模型" else directApi?.displayName ?: "配置手机 AI",
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                Icon(Icons.Outlined.KeyboardArrowDown, "选择模型")
            }
            IconButton(onClick = { showHistory = true }, enabled = !ui.assistantRunning) { Icon(Icons.Outlined.History, "对话记录") }
            IconButton(onClick = { viewModel.newAssistantConversation() }, enabled = !ui.assistantRunning) { Icon(Icons.Outlined.Add, "新对话") }
        }
        HorizontalDivider()
        LazyColumn(
            state = listState,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(start = 14.dp, top = 14.dp, end = 14.dp, bottom = 18.dp),
            verticalArrangement = Arrangement.spacedBy(11.dp),
        ) {
            if (!canUseAi) {
                item {
                    OutlinedButton(onClick = { showModels = true }, modifier = Modifier.fillMaxWidth()) { Text("选择模型，开始共创") }
                }
            }

            if (
                ui.assistantLiveTurnId == null && ui.assistantOutput.isBlank() &&
                ui.assistantMessages.isEmpty() && !ui.assistantRunning
            ) {
                item { AssistantBubble("想从哪里开始？你可以直接描述任务，也可以先选一个常用动作。") }
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                        Text("常用动作", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        assistantQuickActions.forEach { action ->
                            OutlinedButton(
                                onClick = {
                                    prompt = action.prompt
                                },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(action.label, modifier = Modifier.weight(1f))
                                Icon(Icons.Outlined.Add, "填入输入框", Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }

            ui.assistantMessages.forEach { message ->
                item(key = message.id) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        AssistantMessageTime(message.createdAt, message.role == "user")
                        if (message.role == "user") UserBubble(message.content)
                        else {
                            AssistantBubble(message.content)
                            AssistantToolLogDisclosure(message.toolLogs, message.id)
                            ContextInspectorButton(correlationId = message.turnId ?: message.id, label = "查看本轮调用")
                        }
                    }
                }
            }

            if (!belongsToProject && ui.assistantRunning) {
                item {
                    AssistantActivityBubble(activity = "另一部作品的助手任务正在后台执行，完成后可在此继续对话…")
                }
            }

            if (
                belongsToProject && ui.assistantLiveTurnId != null && ui.assistantCurrentPrompt.isNotBlank()
            ) {
                item(key = "live-user-${ui.assistantLiveTurnId}") {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        AssistantMessageTime(ui.assistantCurrentStartedAt, true)
                        UserBubble(ui.assistantCurrentPrompt)
                    }
                }
            }

            if (belongsToProject) ui.assistantContextState?.let { contextState ->
                val retryPrompt = ui.assistantCurrentPrompt.ifBlank {
                    ui.assistantMessages.lastOrNull { it.role == "user" }?.content.orEmpty()
                }
                item(
                    key = "assistant-context-${contextState.status}-${contextState.activeCheckpointId}-${contextState.latestCheckpointId}",
                ) {
                    ConversationContextNotice(
                        state = contextState,
                        onConfigureDirectApi = onConfigureDirectApi,
                        onRetry = {
                            if (retryPrompt.isNotBlank() && !ui.assistantRunning) {
                                viewModel.runAssistant(
                                    projectId,
                                    retryPrompt,
                                    if (modelRoute == "mobile") {
                                        AssistantModelRoute.MobileKey
                                    } else {
                                        AssistantModelRoute.Pc
                                    },
                                )
                            }
                        },
                        onNewConversation = {
                            viewModel.newAssistantConversation()
                        },
                        canRetry = retryPrompt.isNotBlank() && !ui.assistantRunning,
                    )
                }
            }

            if (belongsToProject && ui.assistantRunning) {
                item {
                    AssistantActivityBubble(
                        activity = ui.assistantActivity.ifBlank { "正在读取作品上下文并执行任务…" },
                    )
                }
            }

            if (belongsToProject && ui.assistantLiveTurnId != null && ui.assistantReasoning.isNotBlank()) {
                item {
                    AssistantReasoningDisclosure(
                        text = ui.assistantReasoning,
                        streaming = ui.assistantRunning,
                        runKey = ui.assistantLiveTurnId.orEmpty(),
                    )
                }
            }

            if (belongsToProject && ui.assistantLiveTurnId != null) {
                item(key = "live-assistant-${ui.assistantLiveTurnId}") {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        if (ui.assistantOutput.isNotBlank()) AssistantBubble(ui.assistantOutput)
                        AssistantToolLogDisclosure(ui.assistantToolLog, ui.assistantLiveTurnId.orEmpty())
                    }
                }
            }
        }

        MessageComposer(value = prompt, onValueChange = { prompt = it }, placeholder = "想写什么，直接告诉我…",
            running = ui.assistantRunning, canSend = canUseAi,
            onStop = { viewModel.cancelAssistant(projectId) }, onSend = {
                val outgoing = prompt.trim()
                if (outgoing.isNotBlank()) {
                    prompt = ""
                    viewModel.runAssistant(projectId, outgoing,
                        if (modelRoute == "mobile") AssistantModelRoute.MobileKey else AssistantModelRoute.Pc)
                }
            })
    }
    if (showModels) {
        ModalBottomSheet(onDismissRequest = { showModels = false }) {
            Text("使用哪个 AI？", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(20.dp))
            WorkspaceActionRow("手机 AI", directApi?.let { "${it.displayName} · ${it.model}" } ?: "配置后可独立创作",
                Icons.Outlined.PhoneAndroid, {
                    showModels = false
                    if (directApi == null) onConfigureDirectApi() else modelRoute = "mobile"
                })
            if (connection != null) WorkspaceActionRow("电脑模型", connection!!.gatewayName,
                Icons.Outlined.Devices, { modelRoute = "pc"; showModels = false })
            TextButton(onClick = { showModels = false; onConfigureDirectApi() }, modifier = Modifier.padding(16.dp)) { Text("管理手机 AI 配置") }
        }
    }
    if (showHistory) {
        ModalBottomSheet(onDismissRequest = { showHistory = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Text("对话记录", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(20.dp))
            LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
                item { WorkspaceActionRow("新对话", "保留已有记录", Icons.Outlined.Add, {
                    showHistory = false; viewModel.newAssistantConversation()
                }) }
                items(ui.assistantConversations, key = { it.id }) { conversation ->
                    WorkspaceActionRow(conversation.title, if (conversation.id == ui.assistantConversationId) "当前对话" else "",
                        Icons.Outlined.History, {
                            showHistory = false; viewModel.loadAssistantConversation(projectId, conversation.id)
                        })
                }
            }
        }
    }
}

@Composable
private fun AssistantMessageTime(createdAt: String, user: Boolean) {
    formatApiDateTime(createdAt)?.let { time ->
        Row(Modifier.fillMaxWidth(), horizontalArrangement = if (user) Arrangement.End else Arrangement.Start) {
            Text(time, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun AssistantToolLogDisclosure(entries: List<String>, messageId: String) {
    if (entries.isEmpty()) return
    var expanded by rememberSaveable(messageId) { mutableStateOf(false) }
    Card(
        colors = CardDefaults.cardColors(containerColor = SimingPaperWarm),
        modifier = Modifier.fillMaxWidth(0.92f),
    ) {
        Column(Modifier.padding(horizontal = 9.dp, vertical = 4.dp)) {
            TextButton(onClick = { expanded = !expanded }, modifier = Modifier.fillMaxWidth()) {
                Text("工具执行记录（${entries.size}）", Modifier.weight(1f))
                Icon(if (expanded) Icons.Outlined.KeyboardArrowUp else Icons.Outlined.KeyboardArrowDown,
                    if (expanded) "收起工具记录" else "展开工具记录")
            }
            if (expanded) entries.forEach { entry ->
                Text("• $entry", modifier = Modifier.padding(horizontal = 4.dp, vertical = 3.dp),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun ConversationContextNotice(
    state: MobileAssistantContextState,
    onConfigureDirectApi: () -> Unit,
    onRetry: () -> Unit,
    onNewConversation: () -> Unit,
    canRetry: Boolean,
) {
    var expanded by rememberSaveable(
        state.activeCheckpointId,
        state.latestCheckpointId,
        state.status,
    ) { mutableStateOf(false) }
    val title = when (state.status) {
        "pending", "compressing" -> "正在整理较早上下文"
        "ready" -> if (state.activeCheckpointId == null) "完整上下文在容量内" else "较早上下文已整理"
        "failed" -> if (state.errorCode == MobileConversationContextErrorCode.PROTOCOL_INVALID) {
            "工具调用或对话协议校验未通过"
        } else "上下文整理失败"
        "cancelled" -> "上下文整理已取消"
        "stale", "superseded" -> "上下文需要重新整理"
        "syncing_transcript" -> "正在同步手机完整会话"
        "transcript_synced" -> "手机完整会话已同步"
        else -> "会话上下文"
    }
    Card(
        colors = CardDefaults.cardColors(containerColor = SimingPaperWarm),
        modifier = Modifier.fillMaxWidth(0.92f),
    ) {
        Column(
            Modifier.padding(horizontal = 13.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(title, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
            state.detail.takeIf(String::isNotBlank)?.let {
                Text(it, style = MaterialTheme.typography.bodySmall)
            }
            val metrics = buildList {
                state.recentExactTurnCount?.let { add("最近原文 $it 轮") }
                state.capacityAssurance?.let { add("容量校验 $it") }
                if (state.originalHistoryTokens != null && state.activeHistoryTokens != null) {
                    add("历史 ${state.originalHistoryTokens} → ${state.activeHistoryTokens} tokens")
                }
            }
            if (metrics.isNotEmpty()) {
                Text(
                    metrics.joinToString(" · "),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            state.errorDetail?.takeIf(String::isNotBlank)?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
            if (hasConversationContextDetails(state)) {
                TextButton(onClick = { expanded = !expanded }) {
                    Text(if (expanded) "收起详情" else "查看详情")
                    Icon(
                        if (expanded) Icons.Outlined.KeyboardArrowUp else Icons.Outlined.KeyboardArrowDown,
                        null,
                        Modifier.size(18.dp),
                    )
                }
            }
            if (expanded) {
                HorizontalDivider()
                ConversationContextDetail(state)
            }
            if (requiresDirectContextCapacityConfiguration(state)) {
                OutlinedButton(onClick = onConfigureDirectApi) {
                    Text("配置上下文容量")
                }
            }
            if (state.status in setOf("failed", "cancelled", "stale", "superseded")) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (state.retryable) {
                        Button(onClick = onRetry, enabled = canRetry) {
                            Text("发送新消息重试")
                        }
                    }
                    OutlinedButton(onClick = onNewConversation) {
                        Text("新建对话")
                    }
                }
            }
        }
    }
}

@Composable
internal fun ConversationContextDetail(state: MobileAssistantContextState) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ContextDetailRow("状态", conversationContextStatusLabel(state.status))
        ContextDetailRow("触发原因", conversationContextTriggerLabel(state.trigger))
        ContextDetailRow("来源范围", conversationContextRangeLabel(state))
        ContextDetailRow(
            "上下文 token",
            "原始 ${contextTokenLabel(state.originalHistoryTokens)} → " +
                "活动 ${contextTokenLabel(state.activeHistoryTokens)}" +
                (state.checkpointTokens?.let { " · checkpoint ${contextTokenLabel(it)}" } ?: ""),
        )
        ContextDetailRow(
            "保留原文",
            state.recentExactTurnCount?.let { "最近 $it 个完整回合" } ?: "未提供",
        )
        ContextDetailRow(
            "模型",
            listOfNotNull(state.provider, state.model).distinct().joinToString(":").ifBlank { "未提供" },
        )
        ContextDetailRow("容量保证", conversationContextAssuranceLabel(state.capacityAssurance))
        ContextDetailRow(
            "版本",
            "policy ${state.policyVersion ?: "—"} · schema ${state.schemaVersion ?: "—"}",
        )

        if (state.warnings.isNotEmpty()) {
            Text("整理警告", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
            state.warnings.forEach { warning ->
                Text("• $warning", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
        }

        Text("作者原话", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
        if (!state.checkpointDetailLoaded && state.activeCheckpointId != null) {
            Text(
                "checkpoint 详情尚未加载；不会据此判断没有作者原话。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else if (state.authorQuotes.isEmpty()) {
            Text(
                "此 checkpoint 没有需要逐字保留的作者原话。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            state.authorQuotes.forEach { quote ->
                Text(
                    "“${quote.exactQuote}”" +
                        (quote.purpose?.let { " · $it" } ?: "") +
                        (if (quote.superseded) " · 已被后续要求替代" else ""),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }

        Text("真实执行回执", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
        if (!state.checkpointDetailLoaded && state.activeCheckpointId != null) {
            Text(
                "checkpoint 详情尚未加载；不会据此判断没有执行回执。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else if (state.executionLedger.isEmpty()) {
            Text(
                "覆盖范围内没有需要保留的写入回执。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            state.executionLedger.forEach { entry ->
                val resources = entry.resourceIds.takeIf { it.isNotEmpty() }
                    ?.joinToString(prefix = " · ")
                    .orEmpty()
                Text(
                    "• ${entry.tool} · ${entry.status}" +
                        entry.detail.takeIf(String::isNotBlank)?.let { " · $it" }.orEmpty() +
                        resources,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}

@Composable
private fun ContextDetailRow(label: String, value: String) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodySmall)
    }
}

internal fun hasConversationContextDetails(state: MobileAssistantContextState): Boolean =
    state.sourceRange != null || state.coveredSequenceRanges.isNotEmpty() ||
        state.originalHistoryTokens != null || state.activeHistoryTokens != null ||
        state.recentExactTurnCount != null || state.model != null || state.provider != null ||
        state.warnings.isNotEmpty() || state.authorQuotes.isNotEmpty() || state.executionLedger.isNotEmpty() ||
        state.errorCode != null

internal fun conversationContextRangeLabel(state: MobileAssistantContextState): String {
    val ranges = state.coveredSequenceRanges.ifEmpty { listOfNotNull(state.sourceRange) }
    if (ranges.isEmpty()) return "未提供"
    return ranges.joinToString("；") { range ->
        if (range.firstSequence != null && range.lastSequence != null) {
            "消息序号 ${range.firstSequence}–${range.lastSequence}" +
                (range.messageCount?.let { "（$it 条）" } ?: "")
        } else {
            range.messageCount?.let { "$it 条消息" } ?: "未提供"
        }
    }
}

internal fun conversationContextTriggerLabel(trigger: String?): String = when (trigger) {
    "projected_next_step_over_capacity" -> "下一模型步骤预计超过当前模型容量"
    "active_history_over_capacity" -> "活动对话历史超过当前模型容量"
    "tool_schema_growth_over_capacity" -> "开放工具后预计超过当前模型容量"
    "model_window_changed" -> "模型窗口变化后需要重新规划"
    "manual_rebuild" -> "作者主动要求重新整理"
    "within_capacity" -> "当前完整上下文仍在模型容量内"
    null, "" -> "未提供"
    else -> trigger
}

internal fun conversationContextStatusLabel(status: String): String = when (status) {
    "pending" -> "等待整理"
    "compressing" -> "正在整理"
    "ready" -> "可用"
    "failed" -> "失败"
    "cancelled" -> "已取消"
    "stale", "superseded" -> "需要重建"
    else -> status
}

internal fun conversationContextAssuranceLabel(assurance: String?): String = when (assurance) {
    "exact" -> "精确计数"
    "conservative" -> "保守上界"
    "unverified" -> "未验证容量（已启用安全兜底窗口）"
    null, "" -> "未提供"
    else -> assurance
}

private fun contextTokenLabel(value: Int?): String = value?.let { "%,d tokens".format(it) } ?: "未提供"

internal fun requiresDirectContextCapacityConfiguration(state: MobileAssistantContextState): Boolean =
    state.errorCode == MobileConversationContextErrorCode.CAPACITY_UNKNOWN
private fun renderSimpleMarkdown(raw: String): AnnotatedString = buildAnnotatedString {
    val lines = raw.replace("\r\n", "\n").split("\n")
    val inlineRegex = Regex("(`[^`]+`|\\*\\*[^*]+\\*\\*)")
    lines.forEachIndexed { idx, line ->
        if (idx > 0) append("\n")
        val trimmed = line.trimStart()
        val heading = Regex("^#{1,4}\\s+(.+)$").matchEntire(trimmed)
        if (heading != null) {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                append(heading.groupValues[1])
            }
            return@forEachIndexed
        }
        val contentLine = when {
            trimmed.startsWith("- ") || trimmed.startsWith("* ") -> "• " + trimmed.drop(2)
            trimmed.startsWith("> ") -> "┃ " + trimmed.drop(2)
            else -> line
        }
        var cursor = 0
        for (match in inlineRegex.findAll(contentLine)) {
            if (match.range.first > cursor) append(contentLine.substring(cursor, match.range.first))
            val token = match.value
            if (token.startsWith("`") && token.endsWith("`")) {
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) {
                    append(token.substring(1, token.length - 1))
                }
            } else if (token.startsWith("**") && token.endsWith("**")) {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                    append(token.substring(2, token.length - 2))
                }
            } else {
                append(token)
            }
            cursor = match.range.last + 1
        }
        if (cursor < contentLine.length) append(contentLine.substring(cursor))
    }
}

@Composable
private fun UserBubble(text: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Surface(
            color = MaterialTheme.colorScheme.primaryContainer,
            shape = RoundedCornerShape(topStart = 18.dp, topEnd = 5.dp, bottomStart = 18.dp, bottomEnd = 18.dp),
            modifier = Modifier.fillMaxWidth(0.86f),
        ) {
            SelectionContainer {
                Text(text, modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun AssistantBubble(text: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Start) {
        Card(
            colors = CardDefaults.cardColors(containerColor = Color.White),
            shape = RoundedCornerShape(topStart = 5.dp, topEnd = 18.dp, bottomStart = 18.dp, bottomEnd = 18.dp),
            modifier = Modifier.fillMaxWidth(0.92f),
        ) {
            Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("司命", style = MaterialTheme.typography.labelMedium, color = SimingCinnabar, fontWeight = FontWeight.SemiBold)
                SelectionContainer {
                    Text(renderSimpleMarkdown(text), style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}

@Composable
private fun AssistantActivityBubble(activity: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
        Text(
            activity,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
@Composable
private fun AssistantReasoningDisclosure(
    text: String,
    streaming: Boolean,
    runKey: String,
) {
    var expanded by rememberSaveable(runKey) { mutableStateOf(streaming) }
    LaunchedEffect(streaming) {
        if (!streaming) expanded = false
    }
    val visibleText = text

    Card(
        onClick = { expanded = !expanded },
        colors = CardDefaults.cardColors(containerColor = SimingPaperWarm),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth(0.92f),
    ) {
        Column(Modifier.padding(horizontal = 13.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(Icons.Outlined.AutoAwesome, null, Modifier.size(16.dp), tint = SimingCinnabar)
                    Text("模型思考摘要", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        if (streaming) "实时生成" else "已完成",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (streaming) SimingCinnabar else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Icon(
                        if (expanded) Icons.Outlined.KeyboardArrowUp else Icons.Outlined.KeyboardArrowDown,
                        if (expanded) "收起模型思考摘要" else "展开模型思考摘要",
                        Modifier.size(18.dp),
                    )
                }
            }
            if (expanded) {
                Text(
                    "仅展示模型 API 实际返回的可见推理内容",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    visibleText + if (streaming || visibleText.length < text.length) "▍" else "",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
