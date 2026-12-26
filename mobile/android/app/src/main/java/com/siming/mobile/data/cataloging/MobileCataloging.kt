package com.siming.mobile.data.cataloging

import androidx.room.withTransaction
import com.siming.mobile.data.MobileCatalogingProgress
import com.siming.mobile.data.toUserFacingMessage
import com.siming.mobile.data.agent.pcExactCharacterArchive
import com.siming.mobile.data.local.LocalCatalogingRun
import com.siming.mobile.data.local.ReplicaEntity
import com.siming.mobile.data.local.SimingDatabase
import com.siming.mobile.data.network.DirectAgentTurn
import com.siming.mobile.data.network.DirectAgentStreamActivity
import com.siming.mobile.data.network.DirectApiClient
import com.siming.mobile.data.network.DirectToolArgumentsException
import com.siming.mobile.data.network.DirectApiConfig
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal class MobileCataloging(
    private val database: SimingDatabase,
    private val contract: CatalogingContract,
    private val config: DirectApiConfig,
    private val api: DirectApiClient = DirectApiClient(),
    private val turn: suspend (List<JsonObject>, JsonArray, suspend (DirectAgentStreamActivity) -> Unit) -> DirectAgentTurn,
) {
    private val dao = database.dao()

    suspend fun run(projectId: String, chapterIds: List<String>, onProgress: suspend (MobileCatalogingProgress, String?) -> Unit): MobileCatalogingProgress = mutex.withLock {
        require(chapterIds.isNotEmpty() && chapterIds.distinct().size == chapterIds.size) { "请选择唯一的已保存章节 ID" }
        var done = 0
        var latest = MobileCatalogingProgress("", "running", chapterIds.size, 0, 0)
        for (chapterId in chapterIds) {
            val source = catalogRecords(projectId, dao.projectSnapshot(projectId))
            if (source.singleOrNull { it.recordType == "chapter" && it.id == chapterId }?.payload?.text("content").isNullOrBlank()) { done++; continue }
            val plan = CatalogingPlan(contract, projectId, chapterId, source)
            if (plan.chapter["cataloging_required"] == JsonPrimitive(false)) { done++; continue }
            val hash = catalogingHash(plan.chapter.text("content"))
            val previous = dao.catalogingRuns(projectId).firstOrNull { it.chapterId == chapterId && it.chapterVersion == plan.chapter.number("current_version") && it.contentHash == hash }
            val fingerprint = catalogingFingerprint(source)
            val reusable = previous?.takeIf { it.sourceFingerprint == fingerprint && it.status != "completed" }
            val now = Instant.now().toString()
            val job = LocalCatalogingRun(
                id = reusable?.id ?: "local-cat-${UUID.randomUUID()}", projectId = projectId, chapterId = chapterId,
                chapterVersion = plan.chapter.number("current_version"), contentHash = hash,
                sourceFingerprint = fingerprint, sourceJson = JsonArray(source.map(CatalogRecord::toJson)).toString(),
                candidatesJson = reusable?.candidatesJson ?: "[]", transcriptJson = reusable?.transcriptJson ?: "[]",
                model = config.model, attempt = reusable?.attempt?.plus(1) ?: 1, createdAt = reusable?.createdAt ?: now, updatedAt = now,
            )
            active.add(job.id)
            try {
                database.withTransaction {
                    dao.sealCatalogingSourceMutations(projectId, job.id)
                    dao.saveCatalogingRun(job)
                }
                latest = MobileCatalogingProgress(job.id, "running", chapterIds.size, done, 0)
                onProgress(latest, "正在为《${plan.chapter.text("title")}》建档；正文已保存")
                execute(job) { message -> onProgress(latest, message) }
                done++
                latest = latest.copy(completedChapters = done)
                onProgress(latest, "《${plan.chapter.text("title")}》建档完成，故事资料已保存")
            } catch (e: CancellationException) {
                withContext(NonCancellable) { dao.stopCatalogingRun(job.id, "cancelled", "作者取消或页面任务结束；正文和未应用计划已保留", Instant.now().toString()) }
                throw e
            } catch (e: Exception) {
                val detail = e.toUserFacingMessage()
                withContext(NonCancellable) { dao.stopCatalogingRun(job.id, "failed", detail.take(8000), Instant.now().toString()) }
                onProgress(latest.copy(status = "failed", failedChapters = 1), detail)
                throw e
            } finally { active.remove(job.id) }
        }
        latest.copy(status = "completed", completedChapters = done)
    }

    private suspend fun execute(initial: LocalCatalogingRun, onProgress: suspend (String) -> Unit) {
        var job = initial
        val records = Json.parseToJsonElement(job.sourceJson).jsonArray.map { CatalogRecord.fromJson(it.jsonObject) }
        val saved = Json.parseToJsonElement(job.candidatesJson).jsonArray.map { CatalogCandidate.fromJson(it.jsonObject) }
        val plan = CatalogingPlan(contract, job.projectId, job.chapterId, records, saved)
        // A new attempt uses the fixed task contract and persisted candidate IDs. Old tool transcripts
        // are diagnostic only and never manufacture a fresh authorization.
        val history = CatalogingContext(contract.systemPrompt, buildJsonObject {
            put("task", "为当前已保存章节建档"); put("project_id", job.projectId); put("job_id", job.id)
            put("chapter_id", job.chapterId); put("chapter_run_id", job.id); put("chapter_version", job.chapterVersion)
        }, plan.candidates)
        var chapterRead = false
        var failures = 0
        var toolNameRejections = 0
        var mixedWriteBatchRejections = 0
        var argumentFailures = 0
        var selectedType: String? = null
        for (step in 1..contract.maxSteps) {
            checkActive(job)
            onProgress("正在等待建档模型（步骤 $step，连续 ${contract.modelRequest.idleTimeoutSeconds} 秒无有效输出将超时）")
            var lastActivity: DirectAgentStreamActivity? = null
            var lastActivityAt = 0L
            val summaryRequired = plan.requiresSummary()
            if (summaryRequired) selectedType = null
            val linkedOutlineId = plan.chapter.text("outline_node_id").takeIf { id ->
                id.isNotBlank() && records.any { it.recordType == "outline_node" && it.id == id &&
                    it.payload.text("node_type") == "chapter" }
            }
            val sectionOutlineIds = if (linkedOutlineId == null) emptyList() else records.filter {
                it.recordType == "outline_node" && it.payload.text("node_type") == "section" &&
                    it.payload.text("parent_id") == linkedOutlineId &&
                    it.payload.text("source_chapter_id").let { source -> source.isBlank() || source == job.chapterId }
            }.map { it.id }
            val summary = plan.candidates.singleOrNull { it.kind == "chapter_summary" }?.payload
            val sceneCount = summary?.get("scenes")?.let { (it as? JsonArray)?.size }
            val offeredSchemas = contract.schemasForPlan(
                summaryRequired, selectedType, linkedOutlineId, sectionOutlineIds, sceneCount, summary,
                sceneCandidateIds = plan.sceneRepairContext().strings("expected_candidate_ids"),
            )
            val checkpointCount = history.checkpoints.size
            val messages = history.prepare(plan.candidates, selectedType, plan.diagnostics()) {
                contract.modelRequest.budget(api, config, it, offeredSchemas)
            }
            if (history.checkpoints.size > checkpointCount) {
                onProgress("已按当前候选整理建档工具历史，完整正文和已读档案均保留（步骤 $step）")
            }
            val response = try {
                turn(messages, offeredSchemas) { activity ->
                    val now = System.nanoTime()
                    if (activity != lastActivity || now - lastActivityAt >= 1_000_000_000L) {
                        checkActive(job)
                        val detail = when (activity) {
                            DirectAgentStreamActivity.REASONING -> "模型正在分析建档资料"
                            DirectAgentStreamActivity.CONTENT -> "模型正在返回建档响应"
                            DirectAgentStreamActivity.TOOL_ARGUMENTS -> "正在接收建档工具参数"
                        }
                        onProgress("$detail（步骤 $step）")
                        lastActivity = activity
                        lastActivityAt = now
                    }
                }
            } catch (error: DirectToolArgumentsException) {
                checkActive(job)
                argumentFailures++
                history.append(catalogingToolArgumentFailure(error, offeredSchemas, argumentFailures, contract.maxErrors))
                job = saveProgress(job, initial, plan, history)
                onProgress("建档工具参数 JSON 无效，整批未执行；已保留原响应（$argumentFailures/${contract.maxErrors}）")
                require(argumentFailures < contract.maxErrors) {
                    "建档模型累计 ${contract.maxErrors} 次返回无效工具参数 JSON；候选和原始响应已保留，整批未执行：${error.message}"
                }
                continue
            }
            checkActive(job)
            val calls = response.toolCalls
            val allowed = offeredSchemas.map { it.jsonObject.getValue("function").jsonObject.text("name") }.toSet()
            val unavailable = calls.map { it.name }.filter { it !in allowed }.distinct()
            val mixedWriteBatch = unavailable.isEmpty() && calls.size != 1 &&
                calls.map { it.id }.distinct().size == calls.size &&
                calls.any { it.name == "save_external_cataloging_candidates" }
            // Fixed task tools are supplied directly; reject the whole batch before any write.
            val batchError = when {
                calls.isEmpty() -> "文字回复不能作为建档完成回执，请继续通过工具修正计划并 finalize"
                unavailable.isNotEmpty() -> "工具 ${unavailable.joinToString("、")} 本步骤未开放，整批未执行；请按当前工具名称和字段格式重新调用"
                mixedWriteBatch -> "保存建档候选必须是本模型步骤唯一的工具调用，不能与读取或另一次保存同批；整批未执行，请重新单独调用保存工具"
                calls.map { it.id }.distinct().size != calls.size -> "工具调用 ID 重复"
                else -> null
            }
            val transaction = mutableListOf(response.assistantMessage)
            var complete = false
            if (unavailable.isNotEmpty()) toolNameRejections++
            else if (mixedWriteBatch) mixedWriteBatchRejections++
            else if (calls.isNotEmpty() && batchError != null) failures++
            if (calls.isEmpty()) {
                failures++
                transaction += message("user", requireNotNull(batchError) + "；" + plan.diagnostics().joinToString("；"))
            }
            for (call in calls) {
                val result = try {
                    require(batchError == null) { requireNotNull(batchError) }
                    val args = call.arguments
                    contract.validateTool(call.name, args, offeredSchemas)
                    for ((key, expected) in listOf("project_id" to job.projectId, "job_id" to job.id, "chapter_id" to job.chapterId, "chapter_run_id" to job.id)) {
                        require(key !in args || args.text(key) == expected) { "$key 不属于当前建档任务" }
                    }
                    val data = when (call.name) {
                        "get_next_external_cataloging_chapter" -> {
                            require(args["include_content"] != JsonPrimitive(false)) { "手机建档需要 include_content=true，必须读取完整正文" }
                            chapterRead = true
                            buildJsonObject {
                                put("chapter", plan.chapter); put("chapter_id", job.chapterId); put("chapter_run_id", job.id)
                                put("chapter_version", job.chapterVersion); put("content", plan.chapter.text("content"))
                                put("candidate_count", plan.candidates.size)
                                put("governance", JsonArray(records.filter { it.recordType in setOf("foreshadowing", "narrative_debt", "causal_edge") }.map { it.payload }))
                                put("instruction", "用 read_cataloging_archive 分页读取真实档案索引，再按真实 ID 读取完整卡片。")
                            }
                        }
                        "read_cataloging_archive" -> archive(records, args)
                        "list_cataloging_candidates" -> candidates(plan, args, job)
                        "select_cataloging_candidate_types" -> {
                            selectedType = args.strings("types").single()
                            buildJsonObject {
                                put("selected_types", jsonStrings(listOf(requireNotNull(selectedType))))
                                put("scene_repair", plan.sceneRepairContext())
                                put("instruction", "同类可分批提交，重新选择才切换字段格式")
                            }
                        }
                        "save_external_cataloging_candidates" -> {
                            require(chapterRead) { "必须先读取本章完整正文，再提交建档计划" }
                            val submitted = plan.submit(args)
                            if (submitted["candidate_set_complete"] == JsonPrimitive(true)) {
                                // Exercise all deterministic writes before a successful finalize receipt.
                                CatalogingProjection(plan, job.id, Instant.now().toString()).apply()
                                complete = true
                            }
                            submitted
                        }
                        else -> error("没有可执行的建档工具：${call.name}")
                    }
                    val isSaveTool = call.name == "save_external_cataloging_candidates"
                    val finalizeRequested = isSaveTool && args["finalize"] == JsonPrimitive(true)
                    val rejectedAny = isSaveTool && args.strings("reject_candidate_ids").isNotEmpty()
                    val hasCandidateErrors = data.objects("candidate_errors").isNotEmpty()
                    val hasMissingOnFinalize = finalizeRequested && data.strings("missing_required_items").isNotEmpty()
                    val bad = hasCandidateErrors || hasMissingOnFinalize
                    val madeProgress = data.number("candidates_saved") > 0 || (isSaveTool && !bad && rejectedAny)
                    failures = when {
                        madeProgress -> 0
                        bad -> failures + 1
                        else -> failures
                    }
                    buildJsonObject { put("tool", call.name); put("status", if (bad) "error" else "ok"); put("data", data) }
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) {
                    if (batchError == null) failures++
                    buildJsonObject {
                        put("tool", call.name); put("status", "error"); put("detail", e.message.orEmpty())
                        put("data", buildJsonObject {
                            put("scene_repair", plan.sceneRepairContext())
                            if (unavailable.isNotEmpty() || mixedWriteBatch) {
                                put("reason", if (mixedWriteBatch) "cataloging_tool_must_be_only_call" else "native_tool_not_open")
                                if (unavailable.isNotEmpty()) put("unavailable_tools", jsonStrings(unavailable))
                                if (mixedWriteBatch) put("tools", jsonStrings(calls.map { it.name }))
                                put("available_tools", jsonStrings(allowed.sorted()))
                                put("batch_call_count", calls.size); put("executed", false)
                                put("retryable", if (mixedWriteBatch) mixedWriteBatchRejections < contract.maxErrors
                                    else toolNameRejections < contract.maxToolNameRejections)
                            }
                        })
                    }
                }
                if (result.text("status") == "ok") history.rememberRead(call.name, call.arguments, result)
                transaction += buildJsonObject { put("role", "tool"); put("tool_call_id", call.id); put("content", result.toString()) }
                onProgress(if (result.text("status") == "error") "计划校验未通过，已将具体问题交给模型修正" else "已完成建档工具：${call.name}")
            }
            history.append(transaction)
            job = saveProgress(job, initial, plan, history)
            require(toolNameRejections < contract.maxToolNameRejections) {
                "模型累计 ${contract.maxToolNameRejections} 次调用本步骤未开放的工具 ${unavailable.joinToString("、")}；整批未执行，候选已保留"
            }
            require(mixedWriteBatchRejections < contract.maxErrors) {
                "模型累计 ${contract.maxErrors} 次混合调用建档保存工具；整批未执行，正文和候选已保留，可重试。" +
                    catalogingFailureDetail(transaction)
            }
            if (complete) { commit(job, plan); return }
            require(failures < contract.maxErrors) {
                "建档连续 ${contract.maxErrors} 次未通过工具校验：${catalogingFailureDetail(transaction)}。正文和候选已保留，可重试。"
            }
        }
        error("建档已达到 ${contract.maxSteps} 步上限；正文和候选已保留，可重试")
    }

    private suspend fun saveProgress(
        job: LocalCatalogingRun, initial: LocalCatalogingRun,
        plan: CatalogingPlan, history: CatalogingContext,
    ): LocalCatalogingRun {
        val updated = job.copy(
            candidatesJson = JsonArray(plan.snapshotCandidates().map(CatalogCandidate::toJson)).toString(),
            transcriptJson = buildJsonObject {
                put("previous_attempt", Json.parseToJsonElement(initial.transcriptJson)); put("attempt", initial.attempt)
                put("messages", JsonArray(history.auditMessages)); put("context_checkpoints", JsonArray(history.checkpoints))
            }.toString(), updatedAt = Instant.now().toString(),
        )
        database.withTransaction { checkActive(updated); dao.saveCatalogingRun(updated) }
        return updated
    }

    private suspend fun checkActive(run: LocalCatalogingRun) {
        currentCoroutineContext().ensureActive()
        check(dao.catalogingRun(run.id)?.status == "running") { "建档任务已取消或失效" }
    }

    private suspend fun commit(job: LocalCatalogingRun, plan: CatalogingPlan) = database.withTransaction {
        checkActive(job)
        val current = catalogRecords(job.projectId, dao.projectSnapshot(job.projectId))
        val referencedScope = referencedRecordKeys(job.chapterId, plan)
        val snapshotScope = plan.records.filter { (it.recordType to it.id) in referencedScope }
        val currentScope = current.filter { (it.recordType to it.id) in referencedScope }
        check(catalogingFingerprint(currentScope) == catalogingFingerprint(snapshotScope)) {
            "建档期间本章正文或引用的故事资料已变化；未写入过期计划，请重试"
        }
        val changes = CatalogingProjection(plan, job.id, Instant.now().toString()).apply()
        changes.upserts.forEach { row ->
            val key = ReplicaEntity.key(job.projectId, row.entityType, row.id)
            val old = dao.entity(key)
            val encoded = row.payload.toString()
            dao.saveEntity(ReplicaEntity(key, job.projectId, row.entityType, row.id, old?.revision ?: 0, "upsert", encoded,
                catalogingHash(encoded), old?.serverModifiedAt ?: job.createdAt, dirty = true))
        }
        changes.deletes.forEach { row ->
            val key = ReplicaEntity.key(job.projectId, row.entityType, row.id)
            dao.entity(key)?.let { dao.saveEntity(it.copy(operation = "delete", payloadJson = null, contentHash = catalogingHash("null"), dirty = true)) }
        }
        dao.saveCatalogingRun(job.copy(status = "completed", changesJson = changes.toJson().toString(), syncState = "pending", updatedAt = Instant.now().toString()))
    }

    private fun referencedRecordKeys(chapterId: String, plan: CatalogingPlan): Set<Pair<String, String>> {
        val keys = mutableSetOf("chapter" to chapterId)
        val linkedOutlineId = plan.chapter.text("outline_node_id")
        if (linkedOutlineId.isNotBlank()) {
            keys += "outline_node" to linkedOutlineId
            plan.records.filter {
                it.recordType == "outline_node" && it.payload.text("parent_id") == linkedOutlineId
            }.forEach { keys += "outline_node" to it.id }
        }
        plan.candidates.forEach { candidate ->
            val payload = candidate.payload
            when (candidate.kind) {
                "chapter_summary" -> {
                    payload.objects("character_bindings")
                        .filter { it.text("decision") == "existing" }
                        .forEach { keys += "character" to it.text("id") }
                    payload.objects("worldbuilding_bindings")
                        .filter { it.text("decision") == "existing" }
                        .forEach { keys += "world_entry" to it.text("id") }
                }
                "outline_create", "outline_update" -> {
                    payload.text("id").takeIf(String::isNotBlank)?.let { keys += "outline_node" to it }
                    payload.text("parent_id").takeIf(String::isNotBlank)?.let { keys += "outline_node" to it }
                }
                "character_update", "character_state_update", "character_timeline" -> {
                    payload.text("id").takeIf(String::isNotBlank)?.let { keys += "character" to it }
                }
                "worldbuilding_update", "worldbuilding_timeline" -> {
                    payload.text("id").takeIf(String::isNotBlank)?.let { keys += "world_entry" to it }
                }
            }
        }
        return keys
    }

    private fun archive(records: List<CatalogRecord>, args: JsonObject): JsonObject {
        val type = when (args.text("kind")) { "character" -> "character"; "worldbuilding" -> "world_entry"; "outline" -> "outline_node"; "relationship" -> "character_relationship"; else -> error("未知档案类型") }
        val rows = records.filter { it.recordType == type && (type != "world_entry" || it.payload.text("status").ifBlank { "active" } == "active") }.sortedBy { it.id }
        val ids = args.strings("ids")
        if (ids.isNotEmpty()) {
            require(ids.all { id -> rows.any { it.id == id } }) { "部分档案 ID 不存在、不属于本作品或已停用" }
            return buildJsonObject { put("items", JsonArray(ids.map { id ->
                val record = rows.first { it.id == id }.payload
                if (type == "character") {
                    val archive = Json.parseToJsonElement(pcExactCharacterArchive(records.map { it.payload }, record)).jsonObject
                    JsonObject(archive.filterKeys { it != "state" } + archive.obj("state"))
                } else record
            })); put("has_more", false) }
        }
        val offset = args.number("cursor")
        val limit = args.number("limit", 20)
        val page = rows.drop(offset).take(limit)
        return buildJsonObject {
            put("items", JsonArray(page.map { row -> JsonObject(row.payload.filterKeys { it in setOf("id", "name", "role_type", "title", "dimension", "node_type", "parent_id", "from", "to", "relationship_type") }) }))
            put("has_more", offset + page.size < rows.size)
            put("next_arguments", if (offset + page.size < rows.size) JsonObject(args + ("cursor" to JsonPrimitive(offset + page.size))) else JsonNull)
        }
    }

    private fun candidates(plan: CatalogingPlan, args: JsonObject, job: LocalCatalogingRun): JsonObject {
        val rows = plan.snapshotCandidates().filter {
            (args.text("item_type").isBlank() || it.kind == args.text("item_type")) &&
                (args.text("status").isBlank() || it.status == args.text("status"))
        }
        val offset = args.number("offset")
        val page = rows.drop(offset).take(args.number("limit", 2))
        return buildJsonObject {
            put("scene_repair", plan.sceneRepairContext())
            put("items", JsonArray(page.map(CatalogCandidate::toJson))); put("total", rows.size); put("has_more", offset + page.size < rows.size)
            put("next_arguments", if (offset + page.size < rows.size) JsonObject(args + mapOf("job_id" to JsonPrimitive(job.id), "offset" to JsonPrimitive(offset + page.size))) else JsonNull)
        }
    }

    private fun message(role: String, content: String) = buildJsonObject { put("role", role); put("content", content) }

    companion object {
        private val mutex = Mutex()
        private val active = ConcurrentHashMap.newKeySet<String>()
        suspend fun recoverInterrupted(database: SimingDatabase) {
            val dao = database.dao()
            dao.localProjectIds().forEach { projectId -> dao.catalogingRuns(projectId).filter { it.status == "running" && it.id !in active }.forEach {
                dao.stopCatalogingRun(it.id, "interrupted", "上次建档因应用退出中断；正文和计划已保留，可点击重试", Instant.now().toString())
            } }
        }
    }
}


/** Full receipts remain in the audit log; the UI displays the actionable validation reason. */
internal fun catalogingFailureDetail(transaction: List<JsonObject>): String {
    for (message in transaction.asReversed()) {
        val content = message.text("content")
        val result = runCatching { Json.parseToJsonElement(content).jsonObject }.getOrNull() ?: continue
        if (result.text("status") != "error") continue
        val data = result.obj("data")
        return (listOf(result.text("detail")) + data.objects("candidate_errors").map { it.text("message") } +
            data.objects("validation_errors").map { it.text("message") } +
            data.strings("missing_required_items")).filter(String::isNotBlank).distinct().joinToString("；").take(1200)
    }
    return "模型未提交符合当前字段契约的完整计划"
}
