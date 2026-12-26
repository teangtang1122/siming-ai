package com.siming.mobile.data.agent

import com.siming.mobile.data.network.DirectToolArgumentsException
import java.util.UUID
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put

internal const val MAX_NATIVE_TOOL_NAME_REJECTIONS = 3
internal const val MAX_NATIVE_TOOL_ARGUMENT_REJECTIONS = 3

internal data class MobileNativeToolNameRejection(
    val results: List<JsonObject>,
    val recoveryFits: Boolean,
    val failure: MobileConversationContextException,
)

/** Only called after category/terminal batch validation. No business call is admitted here. */
internal fun rejectMobileUnopenedToolBatch(
    assistantPayload: JsonObject,
    orderedToolNames: List<String>,
    offeredToolNames: Set<String>,
    requestBudget: MobileRequestBudgetEnvelope,
    rejectionCount: Int,
): MobileNativeToolNameRejection? {
    val unavailable = orderedToolNames.filterNot(offeredToolNames::contains).distinct()
    if (unavailable.isEmpty()) return null
    val rawCalls = validateMobileNativeAssistantCalls(assistantPayload, orderedToolNames)

    fun results(retryable: Boolean) = orderedToolNames.map { tool -> buildJsonObject {
        put("tool", tool)
        put("status", "error")
        put("detail", "本批次含有当前未开放的工具，所有调用均未执行。请根据本步骤实际提供的工具名称与" +
            "参数 Schema 重新选择调用；需要其他能力时单独调用 set_tool_categories。" +
            "不要猜测工具别名，也不要把同批其他调用当作已成功。")
        put("data", buildJsonObject {
            put("reason", "native_tool_not_open")
            put("unavailable_tools", JsonArray(unavailable.map(::JsonPrimitive)))
            put("available_tools", JsonArray(offeredToolNames.sorted().map(::JsonPrimitive)))
            put("batch_call_count", orderedToolNames.size)
            put("executed", false)
            put("retryable", retryable)
        })
    } }
    val provisional = results(true)
    val messages = buildJsonArray {
        add(assistantPayload)
        rawCalls.zip(provisional).forEach { (call, result) -> add(buildJsonObject {
            put("role", "tool")
            put("tool_call_id", (call.getValue("id") as JsonPrimitive).content)
            put("content", mobileCanonicalJson(result))
        }) }
    }
    val canContinue = rejectionCount < MAX_NATIVE_TOOL_NAME_REJECTIONS &&
        mobileCanonicalJson(messages).toByteArray(Charsets.UTF_8).size <= requestBudget.toolTransactionBudgetTokens
    return MobileNativeToolNameRejection(
        results = if (canContinue) provisional else results(false),
        recoveryFits = canContinue,
        failure = MobileConversationContextException(
            MobileConversationContextErrorCode.PROTOCOL_INVALID,
            "模型调用了当前未开放的工具 ${unavailable.first()}，本批次未执行，此前进度已保留。" +
                if (rejectionCount >= MAX_NATIVE_TOOL_NAME_REJECTIONS) "已用完本轮两次自动修正机会。" else "",
        ),
    )
}

internal data class MobileNativeToolArgumentsRejection(
    val transaction: MobileToolTransaction,
    val results: List<JsonObject>,
    val recoveryFits: Boolean,
    val failure: MobileConversationContextException,
)

/** Receipt an unexecuted batch with malformed arguments JSON for same-model repair. */
internal fun rejectMobileInvalidToolArgumentsBatch(
    error: DirectToolArgumentsException,
    offeredToolNames: Set<String>,
    requestBudget: MobileRequestBudgetEnvelope,
    rejectionCount: Int,
    idPrefix: String = "tool",
): MobileNativeToolArgumentsRejection {
    fun JsonObject.text(key: String): String = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()
    val assistant = error.assistantMessage
    val rawCalls = (assistant["tool_calls"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
    val callRecords = rawCalls.map { raw ->
        val function = raw["function"] as? JsonObject
        MobileToolCallRecord(
            id = raw.text("id"),
            name = function?.text("name").orEmpty(),
            argumentsJson = function?.text("arguments").orEmpty(),
        )
    }
    fun buildResults(retryable: Boolean): List<JsonObject> = callRecords.map { call ->
        buildJsonObject {
            put("tool", call.name)
            put("status", "error")
            put(
                "detail",
                "本批次 arguments JSON 无效，所有调用均未执行。" +
                    "请检查字符串引号转义、逗号与括号，按当前 Schema 重新提交完整合法 JSON 对象；" +
                    "不能把本批其他调用当作已成功。",
            )
            put("data", buildJsonObject {
                put("reason", "native_tool_arguments_invalid")
                put("executed", false)
                put("retryable", retryable)
                put("available_tools", JsonArray(offeredToolNames.sorted().map(::JsonPrimitive)))
                put("batch_call_count", callRecords.size)
                put("validation_errors", JsonArray(error.validationErrors))
            })
        }
    }
    val provisional = buildResults(true)
    val previewMessages = buildJsonArray {
        add(assistant)
        callRecords.zip(provisional).forEach { (call, result) ->
            add(buildJsonObject {
                put("role", "tool")
                put("tool_call_id", call.id)
                put("content", mobileCanonicalJson(result))
            })
        }
    }
    val fitsCapacity = mobileCanonicalJson(previewMessages)
        .toByteArray(Charsets.UTF_8).size <= requestBudget.toolTransactionBudgetTokens
    val canContinue = rejectionCount < MAX_NATIVE_TOOL_ARGUMENT_REJECTIONS && fitsCapacity
    val finalResults = if (canContinue) provisional else buildResults(false)
    val transaction = MobileToolTransaction(
        transactionId = "$idPrefix-transaction-${UUID.randomUUID()}",
        assistantMessageId = "$idPrefix-assistant-${UUID.randomUUID()}",
        assistantContent = assistant.text("content"),
        assistantReasoningContent = assistant.text("reasoning_content"),
        assistantProviderState = (assistant["provider_state"] as? JsonArray)
            .orEmpty()
            .mapNotNull { it as? JsonObject },
        state = MobileToolTransactionState.PENDING,
        calls = callRecords,
        results = emptyList(),
    ).let { pending ->
        callRecords.zip(finalResults).fold(pending) { current, (call, result) ->
            current.addResult(
                MobileToolResultRecord(
                    toolCallId = call.id,
                    content = mobileCanonicalJson(result),
                ),
            )
        }.markDelivered()
    }
    return MobileNativeToolArgumentsRejection(
        transaction = transaction,
        results = finalResults,
        recoveryFits = canContinue,
        failure = MobileConversationContextException(
            if (fitsCapacity) MobileConversationContextErrorCode.PROTOCOL_INVALID
            else MobileConversationContextErrorCode.TOOL_TRANSACTION_OVER_CAPACITY,
            (error.message ?: "模型返回的工具参数 JSON 无效，整批未执行。") +
                if (rejectionCount >= MAX_NATIVE_TOOL_ARGUMENT_REJECTIONS) "已用完本轮两次自动修正机会。" else "",
        ),
    )
}
