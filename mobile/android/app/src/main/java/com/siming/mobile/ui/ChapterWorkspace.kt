package com.siming.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CloudQueue
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.MenuBook
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.SwapVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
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
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.siming.mobile.data.local.ReplicaEntity
import com.siming.mobile.data.MobilePendingChapterDraft

@Composable
internal fun ChapterWorkspace(
    chapters: List<ReplicaEntity>,
    outlines: List<ReplicaEntity>,
    onOpen: (ReplicaEntity) -> Unit,
    onManageOrder: () -> Unit,
    onCreate: () -> Unit,
    onOpenAssistant: () -> Unit,
    onOpenCataloging: () -> Unit,
) {
    val totalWords = chapters.sumOf(::chapterWordCount)
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text("章节", style = MaterialTheme.typography.headlineSmall)
                        Text(
                            "${chapters.size} 章 · ${formatWordCount(totalWords)}",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    OutlinedButton(
                        onClick = onManageOrder,
                        enabled = chapters.size > 1,
                    ) {
                        Icon(Icons.Outlined.SwapVert, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("排序")
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onOpenAssistant, modifier = Modifier.weight(1f)) { Text("AI 写作") }
                    OutlinedButton(onClick = onCreate, modifier = Modifier.weight(1f)) { Text("手动新建") }
                }
                if (chapters.isNotEmpty()) TextButton(onClick = onOpenCataloging) { Text("建档进度与导出 →") }
            }
        }
        if (chapters.isEmpty()) {
            item {
                EmptyPanel(
                    icon = Icons.Outlined.MenuBook,
                    title = "还没有正文",
                    detail = "让助手根据大纲生成草稿，或手动写下第一章。",
                )
            }
        } else {
            itemsIndexed(chapters, key = { _, chapter -> chapter.key }) { index, chapter ->
                val volume = chapterVolumeLabel(chapter, outlines)
                val previousVolume = chapters.getOrNull(index - 1)?.let { chapterVolumeLabel(it, outlines) }
                Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    if (!volume.isNullOrBlank() && volume != previousVolume) {
                        Text(
                            volume,
                            style = MaterialTheme.typography.labelLarge,
                            color = SimingCinnabar,
                            modifier = Modifier.padding(start = 4.dp, top = if (index == 0) 2.dp else 8.dp),
                        )
                    }
                    ChapterDirectoryCard(
                        index = index + 1,
                        chapter = chapter,
                        onClick = { onOpen(chapter) },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PendingChapterDraftEditorScreen(
    draft: MobilePendingChapterDraft,
    online: Boolean,
    busy: Boolean,
    viewModel: MainViewModel,
    onBack: () -> Unit,
    onSaved: (String) -> Unit,
) {
    var title by rememberSaveable(draft.draftId) { mutableStateOf(draft.title) }
    var content by rememberSaveable(draft.draftId) { mutableStateOf(draft.content) }
    var lastGeneratedContent by rememberSaveable(draft.draftId) { mutableStateOf(draft.content) }
    var showingFormalText by rememberSaveable(draft.draftId) { mutableStateOf(false) }
    var showDiscardDialog by rememberSaveable(draft.draftId) { mutableStateOf(false) }
    var showCancelGeneratingDialog by rememberSaveable(draft.draftId) { mutableStateOf(false) }
    val saveState = chapterDraftSaveState(draft, title, online, busy, showingFormalText,
        directApiConfigured = viewModel.uiState.value.directApi != null)

    LaunchedEffect(draft.content, draft.status) {
        if (draft.generating || content == lastGeneratedContent) {
            content = draft.content
        }
        lastGeneratedContent = draft.content
        if (title.isBlank() && draft.title.isNotBlank()) title = draft.title
    }

    val leaveEditor = {
        if (!busy) {
            if (draft.generating) {
                showCancelGeneratingDialog = true
            } else {
                viewModel.updatePendingChapterDraft(
                    draft,
                    title,
                    content,
                    onUpdated = onBack,
                )
            }
        }
    }
    BackHandler(onBack = leaveEditor)

    if (showCancelGeneratingDialog) {
        AlertDialog(
            onDismissRequest = { showCancelGeneratingDialog = false },
            title = { Text("停止正在生成的章节？") },
            text = { Text("当前 AI 正在生成本章节，返回将中断生成。确认停止并返回吗？") },
            confirmButton = {
                TextButton(onClick = {
                    showCancelGeneratingDialog = false
                    viewModel.cancelAssistant(draft.projectId)
                    onBack()
                }) { Text("停止并返回", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { showCancelGeneratingDialog = false }) { Text("继续等待") }
            },
        )
    }

    Scaffold(
        containerColor = SimingPaper,
        modifier = Modifier.imePadding(),
        topBar = {
            CenterAlignedTopAppBar(
                title = {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            if (draft.generating) "正在写作"
                            else if (draft.revision) "修订草稿"
                            else "章节草稿",
                        )
                        Text(
                            "尚未写入正式章节",
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = leaveEditor, enabled = !busy) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, "返回")
                    }
                },
                actions = {
                    if (!draft.generating) {
                        IconButton(
                            onClick = { showDiscardDialog = true },
                            enabled = !busy,
                        ) {
                            Icon(
                                Icons.Outlined.DeleteOutline,
                                contentDescription = "丢弃章节草稿",
                                tint = MaterialTheme.colorScheme.error,
                            )
                        }
                    }
                },
            )
        },
        bottomBar = {
            Surface(color = SimingPaperWarm, tonalElevation = 3.dp) {
                if (draft.generating) {
                    OutlinedButton(
                        onClick = { viewModel.cancelAssistant(draft.projectId) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                    ) {
                        Text("停止生成并保留检查点")
                    }
                } else {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Button(
                            enabled = saveState.canSave,
                            onClick = {
                                viewModel.savePendingChapterDraft(
                                    draft, title, content, "save_only", onSaved,
                                )
                            },
                            modifier = Modifier.weight(1f),
                        ) { Text("保存正文") }
                        OutlinedButton(
                            enabled = saveState.canCatalog,
                            onClick = {
                                viewModel.savePendingChapterDraft(
                                    draft, title, content, "save_and_catalog", onSaved,
                                )
                            },
                            modifier = Modifier.weight(1.25f),
                        ) { Text("保存并建档") }
                    }
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .consumeWindowInsets(padding)
                .fillMaxSize()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (draft.generating || busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            Text(
                saveState.hint,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (draft.revision) {
                Text(
                    if (draft.versionConflict) {
                        "版本冲突：候选基于 v${draft.baseChapterVersion ?: "?"}，正式章节为 v${draft.targetChapterCurrentVersion ?: "?"}；系统不会覆盖正文。"
                    } else {
                        "候选基于正式章节 v${draft.baseChapterVersion}。只有你点击保存后，才会更新原章节并生成新快照。"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (draft.versionConflict) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedButton(
                    onClick = { showingFormalText = !showingFormalText },
                    enabled = !busy && !draft.generating,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(if (showingFormalText) "返回修订候选" else "对比当前正式正文")
                }
            }
            if (!draft.generating && !showingFormalText) {
                Text(
                    "草稿可继续修改，保存后才成为正式章节。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            OutlinedTextField(
                value = if (showingFormalText) draft.targetChapterTitle.orEmpty() else title,
                onValueChange = { title = it },
                enabled = !draft.generating && !busy && !showingFormalText,
                placeholder = { Text("章节标题") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = if (showingFormalText) draft.targetChapterContent.orEmpty() else content,
                onValueChange = { content = it },
                enabled = !draft.generating && !busy && !showingFormalText,
                placeholder = { Text(if (draft.generating) "模型正文会在这里实时出现…" else "检查并修改正文…") },
                minLines = 3,
                maxLines = Int.MAX_VALUE,
                modifier = Modifier.fillMaxWidth().weight(1f),
                textStyle = MaterialTheme.typography.bodyLarge.copy(lineHeight = 28.sp),
            )
            Text(
                when {
                    draft.generating -> "${content.count { !it.isWhitespace() }} 字 · 正在流式生成，尚未保存"
                    showingFormalText -> "当前正式正文 · 只读对比"
                    draft.versionConflict -> "修订候选已保留，但版本冲突时禁止覆盖保存"
                    draft.revision -> "${content.count { !it.isWhitespace() }} 字 · 修订候选，保存后更新原章节"
                    saveState.canCatalog -> "${content.count { !it.isWhitespace() }} 字 · 确认满意后再建档"
                    else -> "${content.count { !it.isWhitespace() }} 字 · 正文保存在手机；配置手机 API 或连接 Gateway 后可建档"
                },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }

    if (showDiscardDialog) {
        AlertDialog(
            onDismissRequest = { showDiscardDialog = false },
            title = { Text("丢弃这份章节草稿？") },
            text = {
                Text(
                    if (draft.revision) {
                        "已持久化的修订候选进入回收站，保留 7 天；尚未提交的编辑会丢失，正式正文不变。"
                    } else {
                        "已持久化的草稿进入回收站，保留 7 天；尚未提交的编辑会丢失，已有正式章节和大纲不变。"
                    },
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDiscardDialog = false
                        viewModel.discardPendingChapterDraft(draft)
                    },
                ) {
                    Text("丢弃", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDiscardDialog = false }) {
                    Text("继续编辑")
                }
            },
        )
    }
}

@Composable
private fun ChapterDirectoryCard(
    index: Int,
    chapter: ReplicaEntity,
    onClick: () -> Unit,
) {
    val title = chapter.formText("title").ifBlank { "未命名章节" }
    val content = chapter.formText("content")
    Card(
        onClick = onClick,
        colors = CardDefaults.cardColors(containerColor = SimingSurfaceRaised),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 14.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surfaceVariant,
                modifier = Modifier.size(38.dp),
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text(
                        index.toString().padStart(2, '0'),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        title,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    when {
                        chapter.conflicted -> Icon(
                            Icons.Outlined.ErrorOutline,
                            contentDescription = "存在版本分岔",
                            tint = MaterialTheme.colorScheme.error,
                            modifier = Modifier.size(17.dp),
                        )
                        chapter.dirty -> Icon(
                            Icons.Outlined.CloudQueue,
                            contentDescription = "等待同步",
                            tint = SimingBlue,
                            modifier = Modifier.size(17.dp),
                        )
                        else -> Icon(
                            Icons.Outlined.CheckCircle,
                            contentDescription = "已同步",
                            tint = SimingGreen,
                            modifier = Modifier.size(17.dp),
                        )
                    }
                }
                val snippet = chapterSnippet(content)
                if (snippet.isNotBlank()) {
                    Text(
                        snippet,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    formatWordCount(content.count { !it.isWhitespace() }),
                    style = MaterialTheme.typography.labelSmall,
                    color = SimingInkMuted,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChapterEditorScreen(
    projectId: String,
    chapter: ReplicaEntity?,
    suggestedTitle: String,
    viewModel: MainViewModel,
    onBack: () -> Unit,
    onOpenAi: () -> Unit,
    onOpenHistory: (() -> Unit)?,
) {
    val originalTitle = chapter?.formText("title").orEmpty()
    val originalContent = chapter?.formText("content").orEmpty()
    var title by rememberSaveable(chapter?.key) {
        mutableStateOf(originalTitle.ifBlank { suggestedTitle })
    }
    var content by rememberSaveable(chapter?.key) { mutableStateOf(originalContent) }
    var editing by rememberSaveable(chapter?.key) { mutableStateOf(chapter == null) }
    var showMore by remember { mutableStateOf(false) }
    var showDelete by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }
    var showLeaveConfirmation by rememberSaveable(chapter?.key) { mutableStateOf(false) }
    var savedTitle by rememberSaveable(chapter?.key) { mutableStateOf(originalTitle.ifBlank { suggestedTitle }) }
    var savedContent by rememberSaveable(chapter?.key) { mutableStateOf(originalContent) }
    val hasEdits = title != savedTitle || content != savedContent

    androidx.compose.runtime.LaunchedEffect(chapter?.payloadJson) {
        if (chapter != null && !editing && !hasEdits) {
            val latestTitle = chapter.formText("title").ifBlank { suggestedTitle }
            val latestContent = chapter.formText("content")
            title = latestTitle
            content = latestContent
            savedTitle = latestTitle
            savedContent = latestContent
        }
    }

    fun cancelEditing() {
        if (chapter == null) {
            onBack()
        } else {
            title = savedTitle
            content = savedContent
            editing = false
        }
    }

    fun requestLeaveEditor() {
        if (saving) return
        if (editing && hasEdits) showLeaveConfirmation = true
        else if (editing) cancelEditing()
        else onBack()
    }

    BackHandler(onBack = ::requestLeaveEditor)

    Scaffold(
        containerColor = SimingPaper,
        modifier = Modifier.imePadding(),
        topBar = {
            CenterAlignedTopAppBar(
                title = {
                    Text(
                        when {
                            chapter == null -> "新章节"
                            editing -> "编辑章节"
                            else -> title.ifBlank { "未命名章节" }
                        },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                navigationIcon = {
                    IconButton(onClick = ::requestLeaveEditor, enabled = !saving) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    if (chapter != null && !editing) {
                        IconButton(onClick = { showMore = true }) {
                            Icon(Icons.Outlined.MoreHoriz, contentDescription = "更多章节操作")
                        }
                    }
                },
            )
        },
        bottomBar = {
            if (editing) {
                Surface(color = SimingPaperWarm, tonalElevation = 3.dp) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedButton(
                            onClick = ::requestLeaveEditor,
                            enabled = !saving,
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(if (chapter == null) "取消" else "放弃修改")
                        }
                        Button(
                            onClick = {
                                if (saving) return@Button
                                saving = true
                                saveError = null
                                val fields = linkedMapOf<String, Any?>(
                                    "title" to title.trim(),
                                    "content" to content,
                                    "word_count" to content.count { !it.isWhitespace() },
                                )
                                if (chapter == null) fields["current_version"] = 1
                                viewModel.saveRecord(
                                    projectId = projectId,
                                    entityType = "chapter",
                                    entityId = chapter?.entityId,
                                    fields = fields,
                                    basePayload = chapter?.payload(),
                                    onFailed = { error ->
                                        saving = false
                                        saveError = error.message ?: "保存失败，请重试。"
                                    },
                                    onSaved = {
                                        saving = false
                                        savedTitle = title
                                        savedContent = content
                                        if (chapter == null) onBack() else editing = false
                                    },
                                )
                            },
                            enabled = !saving && title.isNotBlank() && (chapter == null || hasEdits),
                            modifier = Modifier.weight(1.4f),
                        ) {
                            Text(if (saving) "正在保存…" else "保存正文")
                        }
                    }
                }
            } else {
                Surface(color = SimingPaperWarm, tonalElevation = 3.dp) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(horizontal = 12.dp, vertical = 9.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(onClick = onOpenAi, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Outlined.AutoAwesome, null, Modifier.size(18.dp))
                            Spacer(Modifier.width(5.dp))
                            Text("AI 助手")
                        }
                        Button(onClick = { editing = true }, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Outlined.Edit, null, Modifier.size(18.dp))
                            Spacer(Modifier.width(5.dp))
                            Text("编辑")
                        }
                    }
                }
            }
        },
    ) { padding ->
        if (editing) {
            Column(
                modifier = Modifier
                    .padding(padding)
                    .consumeWindowInsets(padding)
                    .fillMaxSize()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (saving) LinearProgressIndicator(Modifier.fillMaxWidth())
                Text(
                    when {
                        saving -> "正在保存正文，请稍候。"
                        saveError != null -> "保存未完成：$saveError。编辑内容仍保留，可重试保存。"
                        title.isBlank() -> "先填写章节标题。"
                        chapter == null || hasEdits -> "当前正文尚未保存。确认修改后点击“保存正文”。"
                        else -> "正文已保存。可以继续修改本章。"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (saveError != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    enabled = !saving,
                    placeholder = { Text("章节标题") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = content,
                    onValueChange = { content = it },
                    enabled = !saving,
                    placeholder = { Text("开始写正文…") },
                    minLines = 3,
                    maxLines = Int.MAX_VALUE,
                    modifier = Modifier.fillMaxWidth().weight(1f),
                    textStyle = MaterialTheme.typography.bodyLarge.copy(lineHeight = 28.sp),
                )
                Text(
                    "${content.count { !it.isWhitespace() }} 字 · 点击保存后保存在手机",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            ChapterReadingView(
                title = title,
                content = content,
                chapter = requireNotNull(chapter),
                modifier = Modifier.padding(padding),
            )
        }
    }

    if (showLeaveConfirmation) {
        AlertDialog(
            onDismissRequest = { showLeaveConfirmation = false },
            title = { Text("还有未保存的修改") },
            text = { Text("离开后，这些修改不会保留。你可以继续编辑并保存，或放弃本次修改。") },
            confirmButton = {
                TextButton(onClick = {
                    showLeaveConfirmation = false
                    cancelEditing()
                }) { Text("放弃修改", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { showLeaveConfirmation = false }) { Text("继续编辑") }
            },
        )
    }

    if (showMore && chapter != null) {
        ModalBottomSheet(onDismissRequest = { showMore = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text("章节操作", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(vertical = 8.dp))
                TextButton(
                    onClick = {
                        showMore = false
                        onOpenHistory?.invoke()
                    },
                    enabled = onOpenHistory != null,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Outlined.History, null)
                    Spacer(Modifier.width(9.dp))
                    Text("版本历史")
                    Spacer(Modifier.weight(1f))
                }
                TextButton(
                    onClick = {
                        showMore = false
                        showDelete = true
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Outlined.DeleteOutline, null, tint = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.width(9.dp))
                    Text("删除章节", color = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.weight(1f))
                }
                Spacer(Modifier.height(14.dp))
            }
        }
    }

    if (showDelete && chapter != null) {
        AlertDialog(
            onDismissRequest = { showDelete = false },
            title = { Text("删除《${title.ifBlank { "未命名章节" }}》？") },
            text = { Text("将从手机删除本章。已配置同步时，删除会进入待同步记录。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDelete = false
                        viewModel.deleteRecord(projectId, "chapter", chapter.entityId, onBack)
                    },
                ) {
                    Text("确认删除", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { showDelete = false }) { Text("取消") } },
        )
    }
}

@Composable
private fun ChapterReadingView(
    title: String,
    content: String,
    chapter: ReplicaEntity,
    modifier: Modifier = Modifier,
) {
    val paragraphs = remember(content) { chapterParagraphs(content) }
    LazyColumn(
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, top = 18.dp, end = 20.dp, bottom = 36.dp),
        verticalArrangement = Arrangement.spacedBy(15.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    title.ifBlank { "未命名章节" },
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        formatWordCount(content.count { !it.isWhitespace() }),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text("·", color = SimingInkMuted)
                    Text(
                        when {
                            chapter.conflicted -> "存在版本分岔"
                            else -> "正文已保存"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = when {
                            chapter.conflicted -> MaterialTheme.colorScheme.error
                            chapter.dirty -> SimingBlue
                            else -> SimingGreen
                        },
                    )
                }
            }
        }
        if (paragraphs.isEmpty()) {
            item {
                Text(
                    "这一章还没有正文。点击下方“编辑”开始写作。",
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            itemsIndexed(paragraphs) { _, paragraph ->
                SelectionContainer {
                    Text(
                        paragraph,
                        style = MaterialTheme.typography.bodyLarge.copy(lineHeight = 30.sp),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
    }
}

internal fun chapterWordCount(chapter: ReplicaEntity): Int {
    val stored = chapter.formText("word_count").toIntOrNull()
    if (stored != null && stored >= 0) return stored
    return chapter.formText("content").count { !it.isWhitespace() }
}

internal fun chapterVolumeLabel(chapter: ReplicaEntity, outlines: List<ReplicaEntity>): String? {
    val outlineId = chapter.formText("outline_node_id").trim().takeIf(String::isNotBlank) ?: return null
    val byId = outlines.associateBy { it.entityId }
    var current = byId[outlineId] ?: return null
    val visited = mutableSetOf<String>()
    repeat(16) {
        if (!visited.add(current.entityId)) return null
        val title = current.formText("title").trim()
        if (current.formText("node_type") == "volume") return title.takeIf(String::isNotBlank)
        val parentId = current.formText("parent_id").trim().takeIf(String::isNotBlank) ?: return null
        current = byId[parentId] ?: return null
    }
    return null
}

internal fun chapterParagraphs(content: String): List<String> = content
    .replace("\r\n", "\n")
    .replace('\r', '\n')
    .split(Regex("\\n\\s*\\n"))
    .map(String::trim)
    .filter(String::isNotBlank)

private fun chapterSnippet(content: String): String = content
    .replace(Regex("\\s+"), " ")
    .trim()

private fun formatWordCount(count: Int): String = when {
    count >= 100_000 -> "%.1f 万字".format(count / 10_000.0)
    count >= 10_000 -> "%.1f 万字".format(count / 10_000.0)
    else -> "$count 字"
}
