import { Context } from "hono";
import { streamSSE, SSEStreamingApi } from "hono/streaming";
import { StatusCode } from "hono/utils/http-status";
import type { WriteStream } from "fs";
import type { ProtocolStreamEvent } from "../util/protocol/commonTypes";
import { SgModel } from "../model/sgModel";
import { SgUser } from "../model/sgUser";
import { SgRecord } from "../model/sgRecord";
import { ApiFormat, FailedCode, SgRecordStatus, RequestActivityStage, ActivityLevel, ConfigKey } from "../constants";
import { BaseConverter } from "../util/protocolConverter/BaseConverter";
import stopReasonSourceUtil from "../util/protocolUtil/stopReasonSourceUtil";
import { AccumulatorBase } from "../util/accumulator/accumulatorBase";
import recordService, { type MarkFailedOptions } from "./recordService";
import billingSettlementService from "./billingSettlementService";
import requestActivityService from "./requestActivityService";
import configService from "./configService";
import abortTimeoutUtil from "../util/abortTimeoutUtil";
import streamLogService from "./streamLogService";
import usageUtils, { type Dict } from "../util/protocolUtil/usageUtil";
import upstreamFailureUtil from "../util/protocolUtil/upstreamFailureUtil";
import openaiChatAccumulator from "../util/accumulator/openaiChatAccumulator";
import anthropicAccumulator from "../util/accumulator/anthropicAccumulator";
import responsesAccumulator from "../util/accumulator/responsesAccumulator";
import sseEventUtil from "../util/protocolUtil/sseEventUtil";
import runInBackgroundUtil from "../util/runInBackgroundUtil";
import customError from "../customError";


// ====================================================================
// 内部类型
// ====================================================================

interface StreamRunResult {
    accumulator: AccumulatorBase;
    upstreamUsage: Dict | null;
    failedCode: string | null;
    /** 失败的可读文案（abort 检出的时刻与失败码一并确定；非 abort 类失败为 null） */
    errorMessage: string | null;
}


interface RunSSELoopOptions {
    accumulator: AccumulatorBase;
    converter: BaseConverter | null;
    upstreamUsageCollector: InstanceType<typeof usageUtils.UpstreamUsageCollector>;
    /** 记录 id：只用于流式 chunk 日志（debug 逐条输出时要能指认是哪条请求） */
    recordId: number;
}

// 流式读循环日志前缀（runSSELoop 只被 handleStreamResponse 一处调用，直接固化）
const SSE_LOOP_LOG_PREFIX = "[responseHandlerService]";


/**
 * 按 HTTP 语义不允许携带 body 的状态码（RFC 9110）：
 * 1xx（信息性）/ 204 No Content / 205 Reset Content / 304 Not Modified。
 *
 * 这类状态码一旦用 `new Response("", { status })`（即 `c.body("")`）构造响应，
 * 运行时直接抛 `TypeError: Invalid response status code 204` → 网关返回 500，
 * 客户端拿不到上游真实状态码（P2-02：上游 204 无 body → 500 就出在这里）。
 * 注意 204/205 是合法 2xx，必须记 success + cost=0，不能当 upstream_error 绕过去。
 */
function isBodyForbiddenStatus(status: number): boolean {
    return status === 204 || status === 205 || status === 304 || (status >= 100 && status < 200);
}


/**
 * 构造「无 body」的透传响应：不设 body，并摘掉 Content-Type
 * （声明有体却无体是自相矛盾的，部分客户端会据此等待 body 直到超时）。
 */
function buildEmptyResponse(c: Context, status: StatusCode): Response {
    const response = c.body(null, status) as Response;
    response.headers.delete("Content-Type");
    return response;
}


/**
 * 安全解析上游 JSON 响应体：解析失败或不是对象时返回 null。
 * 用于把「上游 200 + 非 JSON 体」识别为上游故障（而不是 success + cost=0）。
 */
function parseJsonSafely(text: string): Record<string, unknown> | null {
    try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== "object") {
            return null;
        }
        return parsed as Record<string, unknown>;
    } catch (e) {
        return null;
    }
}


// ====================================================================
// 内部方法
// ====================================================================

/**
 * 向客户端写入一个事件块：
 * - 心跳注释块（comment 有值）→ stream.write 原样透传（writeSSE 只能输出 data: 行，注释需原样写）
 * - 数据事件 → writeSSE 输出 data:/event:/id:
 * 任一路写失败都视为客户端断开，统一包成 ClientWriteError 由外层 catch 按类型归类。
 */
async function writeEventToClient(
    stream: SSEStreamingApi,
    event: ProtocolStreamEvent & { comment?: string },
): Promise<void> {
    try {
        if (event.comment) {
            await stream.write(event.comment + "\n\n");
        } else {
            await stream.writeSSE({
                data: event.data,
                event: event.event,
                id: event.id,
            });
        }
    } catch (e) {
        throw new customError.ClientWriteError(e);
    }
}


/**
 * 消费上游 SSE 流：decode → 拆分事件 → 协议转换 → 累加 → 实时转发给客户端。
 * 返回统一状态供收尾使用（finalizeStreamResult）。
 */
async function runSSELoop(
    c: Context,
    upstreamRes: Response,
    stream: SSEStreamingApi,
    logStream: WriteStream | null,
    opts: RunSSELoopOptions,
): Promise<StreamRunResult> {
    const { accumulator } = opts;
    const upstreamReader = upstreamRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    // 上游 chunk 序号（跨 decode 调用累加）：debug 级别逐条输出原文，info 级别按它采样
    let upstreamChunkIndex = 0;
    let failedCode: string | null = null;
    let errorMessage: string | null = null;

    // 相邻 chunk 空闲超时：超时置 UPSTREAM_TIMEOUT 并取消上游 body
    const idleTimeoutMs = await configService.getNumber(ConfigKey.UPSTREAM_STREAM_IDLE_TIMEOUT_MS);

    // 流式总时长上限（P2-23 兜底）：空闲超时只看「相邻 chunk 间隔」，上游一直有数据在流时它不会触发；
    // 而客户端断开在本地 wrangler dev 不会传播到 c.req.raw.signal（生产 CF 会），循环就只能一直读下去，
    // 记录长期停在 processing 等人工孤儿回收。给一个总时长硬上限，到点必定 break → 收尾落库。
    // 0 = 不限（长文本生成的正常场景由空闲超时兜底即可）。
    const maxDurationMs = await configService.getNumber(ConfigKey.STREAM_MAX_DURATION_MS);
    const streamDeadline = maxDurationMs > 0 ? Date.now() + maxDurationMs : 0;

    // P1-05：读缓冲上限。上游若一直不吐空行（坏流/超大单帧），buffer 会无上限增长把 isolate 内存吃爆；
    // 超过阈值即按 sse_parse_error 收尾并取消上游读（0 = 不限）。
    const maxBufferBytes = await configService.getNumber(ConfigKey.SSE_MAX_BUFFER_BYTES);

    // 失败打标（先到先得）：循环内所有失败写入方都经此收口，守卫只写这一处——
    // 各写入方只管报告失败，不各自判断"是否已有失败"；abort 类失败的可读文案在此一并确定
    const markFailure = (code: FailedCode, message: string | null): void => {
        if (failedCode !== null) return;
        failedCode = code;
        errorMessage = message;
    };

    // 客户端断开感知：直接订阅客户端信号，已断开则立即触发
    const unsubscribeClientAbort = abortTimeoutUtil.onSignalAbort(c.req.raw.signal, () => {
        markFailure(FailedCode.CLIENT_DISCONNECTED, "客户端断开连接，网关已中止上游请求");
        upstreamReader.cancel().catch(() => {});
    });

    // 投递一组客户端事件：先喂旁路累加器（只记录流状态供收尾判定成败，不决定是否转发 ——
    // 上游的错误事件因此会照常下发，客户端能看到错误详情，而不是只等到一条被截断的流，
    // HTTP 已是 200，SSE 体是唯一的错误通道），再写 SSE。主循环与 EOF 收尾共用。
    async function deliverClientEvents(clientEvents: ProtocolStreamEvent[]): Promise<void> {
        for (const clientEvent of clientEvents) {
            if (!clientEvent.data) continue;

            accumulator.addEvent(clientEvent);
            if (accumulator.isErrored()) {
                markFailure(
                    accumulator.isParseFailed() ? FailedCode.SSE_PARSE_ERROR : FailedCode.UPSTREAM_ERROR,
                    null,
                );
            }

            await writeEventToClient(stream, clientEvent);
        }
    }

    /**
     * 把一段解码后的文本喂进解析链路：记流日志 → 追加缓冲 → 拆帧 → 协议转换 → 转发/累加。
     * 主循环与 EOF flush 共用（P1-04 之前 EOF 时 decoder 里残留的多字节字符没人取）。
     */
    async function consumeUpstreamText(text: string): Promise<void> {
        if (!text) return;

        upstreamChunkIndex += 1;
        streamLogService.recordUpstreamChunk(opts.recordId, upstreamChunkIndex, text, logStream);
        buffer += text;

        const splitResult = sseEventUtil.splitEvents(buffer);
        buffer = splitResult.remainingBuffer;

        for (const upstreamEvent of splitResult.events) {
            // 心跳等注释事件：无 data、不做协议转换与累加，原样透传保持下游 SSE 连接活跃
            if (upstreamEvent.comment) {
                await writeEventToClient(stream, upstreamEvent);
                continue;
            }

            // 上游原始 usage 旁路采集（按 upstreamFormat 解析）：协议转换后 accumulator 的 usage
            // 是客户端口径，跨协议时缓存字段会失真，收尾优先用这份原始值
            opts.upstreamUsageCollector.addEvent(upstreamEvent.data);

            const clientEvents = opts.converter
                ? opts.converter.convertStreamEvent(upstreamEvent.data, upstreamEvent.event, upstreamEvent.id)
                : [upstreamEvent];

            await deliverClientEvents(clientEvents);
        }

        // P1-05：缓冲超限 → 不再继续读，按解析失败收尾（避免 isolate 内存被坏流吃爆）
        if (maxBufferBytes > 0 && buffer.length > maxBufferBytes) {
            markFailure(
                FailedCode.SSE_PARSE_ERROR,
                `上游 SSE 数据超过缓冲上限（${maxBufferBytes} 字节未切出完整事件），网关已中止读取`,
            );
            upstreamReader.cancel().catch(() => {});
        }
    }

    try {
        while (true) {
            if (streamDeadline > 0 && Date.now() >= streamDeadline) {
                markFailure(
                    FailedCode.UPSTREAM_TIMEOUT,
                    `流式响应超过总时长上限 ${maxDurationMs}ms，网关已中止上游请求`,
                );
                upstreamReader.cancel().catch(() => {});
                break;
            }

            // 单次读的等待上限要按「总时长剩余额度」收窄，否则上游发几个 chunk 后挂住时，
            // 循环会整个阻塞在 readChunk 里等满空闲超时（默认 180s），deadline 检查根本没机会执行
            const readTimeoutMs = streamDeadline > 0
                ? Math.max(1, Math.min(idleTimeoutMs, streamDeadline - Date.now()))
                : idleTimeoutMs;
            const result = await abortTimeoutUtil.readChunk(upstreamReader, readTimeoutMs);
            if (result.done) {
                // P1-04：TextDecoder({stream:true}) 会把跨 chunk 的多字节字符留在内部，
                // EOF 时不 flush 就丢掉最后 1~3 字节（中文常见），表现为尾部内容/usage 缺失。
                await consumeUpstreamText(decoder.decode());

                // 上游干净结束（EOF，不是超时/断开）：部分 OpenAI 兼容上游会给全内容、finish_reason
                // 与 usage，却省略冗余的 [DONE] 直接关连接。此时数据是完整的，交给协议侧各自收尾 ——
                // 转换器补齐客户端还缺的终止事件，累加器据已到齐的数据补记完成，否则会漏记 usage、
                // 误判 failed。
                const tailEvents = opts.converter ? opts.converter.onUpstreamEnd() : [];
                await deliverClientEvents(tailEvents);
                accumulator.onUpstreamEnd();
                break;
            }

            await consumeUpstreamText(decoder.decode(result.value, { stream: true }));

            // 逻辑上已经结束——正常收尾（收到终止标记）或已出错——就不必再等上游关连接了，
            // 立即收尾。否则上游发完终止标记后挂着不断开时，客户端要等空闲超时（默认 180s）
            // 才能拿到流结束，收尾落库（含成功计费）也被拖到那时。
            if (accumulator.isCompleted() || failedCode !== null) {
                upstreamReader.cancel().catch(() => {});
                break;
            }
        }
    } catch (e) {
        // 失败一律记日志（含预期内的空闲超时，日志里保留完整失败流水）。
        // TaggedError = 读上游失败（超时 / 上游断开，readChunk 已归因）；
        // 其余 = 循环体异常（写客户端 / 转换 / 日志写入）：写客户端失败 → 客户端断开，
        // 其他与上下游连接无关（内部错误），不冒充上游断开
        console.error(`${SSE_LOOP_LOG_PREFIX} Stream error:`, e);
        if (streamDeadline > 0 && Date.now() >= streamDeadline) {
            // 收窄过读等待后，超时到底是「空闲」还是「总时长」到这里已经分不清了：
            // 以 deadline 是否到点为准归因，文案才和真实原因一致（两者失败码相同）
            markFailure(
                FailedCode.UPSTREAM_TIMEOUT,
                `流式响应超过总时长上限 ${maxDurationMs}ms，网关已中止上游请求`,
            );
        } else if (abortTimeoutUtil.isTaggedError(e)) {
            markFailure(e.failedCode, e.message);
        } else {
            markFailure(
                e instanceof customError.ClientWriteError ? FailedCode.CLIENT_DISCONNECTED : FailedCode.UNKNOWN,
                null,
            );
        }
    }

    unsubscribeClientAbort();
    return {
        accumulator,
        upstreamUsage: opts.upstreamUsageCollector.getUsage(),
        failedCode,
        errorMessage,
    };
}


/**
 * 流式收尾（后台执行）：完成 → 记成功 + 扣费；中断 / 上游错误 / 流不完整 → 记 FAILED。
 * 成功分支的 usage 口径：优先用上游原始 usage（按 upstreamFormat 归一化，跨协议时缓存字段才准），
 * 上游没给才回落到累加器输出的客户端口径。
 */
function finalizeStreamResult(
    c: Context,
    record: SgRecord,
    model: SgModel,
    user: SgUser,
    upstreamFormat: ApiFormat,
    state: StreamRunResult,
    converter: BaseConverter | null,
): void {
    const { accumulator, upstreamUsage, failedCode, errorMessage } = state;

    runInBackgroundUtil.runInBackground(c, async () => {
        try {
            await settleStreamResult(
                record,
                model,
                user,
                upstreamFormat,
                upstreamUsage,
                accumulator,
                failedCode,
                errorMessage,
                converter,
            );
        } catch (e) {
            // 收尾失败必须"可见"：只 console.error 的话在 Worker 里等于静默丢账。
            // 这里兜底把记录标失败（含 activity），让「钱账不一致」在库里能被查到。
            console.error("[responseHandlerService] Failed to finalize stream record:", {
                recordId: record.id,
                error: abortTimeoutUtil.describeError(e),
            });
            await recordService.markFailed(record.id, FailedCode.UNKNOWN, {
                message: "请求收尾失败",
                detail: { error: abortTimeoutUtil.describeError(e) },
            }).catch((markError) => {
                console.error("[responseHandlerService] Failed to mark record failed:", {
                    recordId: record.id,
                    error: abortTimeoutUtil.describeError(markError),
                });
            });
        }
    });
}


/**
 * 流式收尾的主体逻辑（被 finalizeStreamResult 包在 try/catch 与后台任务里调用）。
 */
async function settleStreamResult(
    record: SgRecord,
    model: SgModel,
    user: SgUser,
    upstreamFormat: ApiFormat,
    upstreamUsage: Dict | null,
    accumulator: AccumulatorBase,
    failedCode: string | null,
    errorMessage: string | null,
    converter: BaseConverter | null,
): Promise<void> {
    // 已完整接收即视为成功：即使随后连接断开，也可能只是客户端拿到完整结果后提前关闭
    // （客户端断开 / 上游超时不置 errored，不该覆盖成功）；标志语义见 AccumulatorBase
    if (accumulator.isCompleted()) {
        const fullResponse = accumulator.getResponse();
        // usage 优先取上游原始值（带 upstreamFormat 口径，跨协议时缓存字段才准）；
        // 上游没给（如省略 usage 的兼容实现）才回落到累加器的客户端口径
        const rawUsage = upstreamUsage ?? (accumulator.getUsage() as Dict | null);
        const usageFormat = upstreamUsage ? upstreamFormat : ApiFormat.OPENAI;
        const normalizedUsage = usageUtils.normalizeUsage(usageFormat, rawUsage);
        const usageJson = usageUtils.serializeStoredUsage(normalizedUsage?.recordUsage ?? null);
        const cost = normalizedUsage
            ? usageUtils.calculateCost(model, normalizedUsage.promptTokens, normalizedUsage.outputTokens, normalizedUsage.cacheReadTokens, record.created_at)
            : 0;
        const firstTokenTime = accumulator.getFirstTokenTime();
        // 潮汐计价对账标识：命中时段时附带时段名（flat / 未命中不附带）
        const pricingWindow = model.getPricingConfig().resolve(record.created_at).window;

        // 计费开关在事务外取（结算事务内不做额外 I/O），root 不扣费
        const chargeUserId = cost > 0 && user.type !== "root" && await configService.isModuleBillingEnabled()
            ? user.id
            : null;

        // 「记录收尾 + 扣费」同事务提交：要么都生效，要么都不留痕（见 billingSettlementService）
        await billingSettlementService.settleRecord({
            recordId: Number(record.id),
            status: SgRecordStatus.SUCCESS,
            usage: usageJson,
            cost,
            endAt: new Date(),
            firstTokenLatency: firstTokenTime !== null
                ? firstTokenTime - record.created_at.getTime()
                : null,
            responseData: JSON.stringify(fullResponse),
            chargeUserId,
            activity: {
                stage: RequestActivityStage.RESULT,
                message: "请求成功",
                details: {
                    status: SgRecordStatus.SUCCESS,
                    cost,
                    ...(pricingWindow ? { pricing_window: pricingWindow.name ?? "" } : {}),
                    ...stopReasonSourceUtil.stopReasonDetailsForConverter(converter),
                },
            },
        });
        return;
    }

    // 失败收尾：先归一化失败码，再按条件补收尾参数，最后统一写入。
    // ① 未记录失败码（流结束但归因不到具体原因）→ 兜底未知错误
    let code = failedCode;
    if (code === null) {
        code = FailedCode.UNKNOWN;
    }

    // ② 报错文案在 abort 检出的时刻已与失败码一并确定（不按失败码事后生成）；
    // 上游返回错误则附带 error body（真实上游数据）
    let failedOptions: MarkFailedOptions | null = null;
    if (errorMessage !== null) {
        failedOptions = { response_data: errorMessage };
    } else if (code === FailedCode.UPSTREAM_ERROR && accumulator.isErrored()) {
        const errorData = accumulator.getError();
        failedOptions = {
            response_data: errorData === null ? null : JSON.stringify(errorData),
        };
    }

    // ③ 统一收尾（null 表示无附加参数，交由 markFailed 默认处理）
    await recordService.markFailed(record.id, code, failedOptions);
}


/**
 * 收尾「上游返回无 body 状态码」的请求（204/205/304/1xx）：
 * - 2xx（204/205）：合法成功响应，记 success + cost=0。没有 body 就没有 usage，
 *   既不算 usage 也不扣费，更不能像修复前那样记成 upstream_error（会污染失败率与告警）。
 * - 非 2xx（304/1xx）：状态码本身不是成功，记失败，但不写 response_data（无处可取）。
 */
async function settleBodylessResponse(record: SgRecord, statusCode: StatusCode): Promise<void> {
    const endedAt = Date.now();

    if (statusCode >= 200 && statusCode < 300) {
        await billingSettlementService.settleRecord({
            recordId: Number(record.id),
            status: SgRecordStatus.SUCCESS,
            usage: null,
            cost: 0,
            endAt: new Date(endedAt),
            firstTokenLatency: endedAt - record.created_at.getTime(),
            chargeUserId: null,
            activity: {
                stage: RequestActivityStage.RESULT,
                message: "请求成功（上游返回无 body 状态码）",
                details: { status: SgRecordStatus.SUCCESS, upstream_status: statusCode, cost: 0 },
            },
        });
        return;
    }

    await recordService.markFailed(record.id, FailedCode.UPSTREAM_ERROR, {
        message: "上游返回无 body 的非成功响应",
        level: ActivityLevel.ERROR,
        detail: { upstream_status: statusCode, reason: "bodyless_status" },
    });
}


// ====================================================================
// 公开入口
// ====================================================================

/**
 * 非流式响应：各协议通用。协议转换按 converter 是否存在判断，上游 usage 按 upstreamFormat 解析。
 */
export async function handleNonStreamResponse(
    c: Context,
    upstreamRes: Response,
    record: SgRecord,
    model: SgModel,
    user: SgUser,
    upstreamFormat: ApiFormat,
    converter: BaseConverter | null = null,
): Promise<Response> {
    // 非流式 body 读取兜底：readTextWithTimeoutAndAbort 一次性处理「上游断开 / 超时 / 客户端断开」，
    // 失败统一抛 TaggedError（failedCode 与文案挂在错误上），异常时显式把 record 标 FAILED。
    const nonStreamTimeoutMs = await configService.getNumber(ConfigKey.UPSTREAM_NON_STREAM_TIMEOUT_MS);

    let responseText: string;
    try {
        responseText = await abortTimeoutUtil.readTextWithTimeoutAndAbort(upstreamRes, nonStreamTimeoutMs, c.req.raw.signal);
    } catch (e) {
        // 打标错误（TaggedError 自带失败码与文案）直接认领；其余兜底 → 上游断开。
        // 报错文案从错误对象提取，不按失败码事后生成
        const failedCode = abortTimeoutUtil.isTaggedError(e)
            ? e.failedCode
            : FailedCode.UPSTREAM_DISCONNECTED;
        await recordService.markFailed(record.id, failedCode, {
            response_data: abortTimeoutUtil.describeError(e),
        });
        throw e;
    }

    const statusCode = upstreamRes.status as StatusCode;

    // P2-02：无 body 状态码必须先收口，不能落到下面任何一个「带 body 返回」的分支。
    // 之前 204 会走到「非 JSON body → upstream_error」那条，最后用空串构造 204 响应 → TypeError → 500；
    // 304 更早一步落在 `!upstreamRes.ok` 分支，同一个 TypeError 换个入口复现。这里统一前置。
    if (isBodyForbiddenStatus(statusCode)) {
        await settleBodylessResponse(record, statusCode);
        return buildEmptyResponse(c, statusCode);
    }

    if (!upstreamRes.ok) {
        console.error("[responseHandlerService] Upstream non-stream error response:", {
            recordId: record.id,
            status: statusCode,
            contentType: upstreamRes.headers.get("content-type"),
            body: responseText,
        });

        // 非流式：首 token 时间 = 整体响应耗时
        await recordService.update(record.id, {
            response_data: responseText,
            status: SgRecordStatus.FAILED,
            usage: null,
            end_at: new Date(),
            cost: 0,
            first_token_latency: Date.now() - record.created_at.getTime(),
        });
        await requestActivityService.append(record.id, RequestActivityStage.RESULT, "上游返回非成功响应", {
            status: SgRecordStatus.FAILED,
            upstream_status: statusCode,
            response_body: responseText,
        }, ActivityLevel.ERROR);

        c.status(statusCode);
        c.res.headers.set("Content-Type", upstreamRes.headers.get("content-type") || "application/json");
        return c.body(responseText);
    }

    // 上游也可能把失败放进 HTTP 200 的响应体里（按协议各自的失败形态判定，见 upstreamFailureUtil）。
    // 只看状态码会把这类失败记成成功：status 记 success、failed_code 空着、活动日志记"请求成功"。
    const bodyFailure = upstreamFailureUtil.detectUpstreamBodyFailure(upstreamFormat, responseText);
    if (bodyFailure !== null) {
        console.error("[responseHandlerService] Upstream failure inside a 200 response body:", {
            recordId: record.id,
            upstreamErrorCode: bodyFailure.code,
            body: responseText,
        });

        await recordService.update(record.id, {
            response_data: responseText,
            status: SgRecordStatus.FAILED,
            failed_code: FailedCode.UPSTREAM_ERROR,
            usage: null,
            end_at: new Date(),
            cost: 0,
            first_token_latency: Date.now() - record.created_at.getTime(),
        });
        await requestActivityService.append(record.id, RequestActivityStage.RESULT, "上游在响应体中返回失败", {
            status: SgRecordStatus.FAILED,
            upstream_status: statusCode,
            upstream_error_code: bodyFailure.code,
            response_body: responseText,
        }, ActivityLevel.ERROR);

        // 响应仍按上游原样透传（HTTP 200 + 失败体），不擅自改成 5xx，保持上游协议语义
        c.status(statusCode);
        c.res.headers.set("Content-Type", upstreamRes.headers.get("content-type") || "application/json");
        return c.body(responseText);
    }

    // 上游 200 但响应体不是 JSON（空 body / HTML 错误页 / 被截断的 JSON）：
    // 既转不了协议也算不出 usage，属于上游故障，不能记 success + cost=0 污染统计与计费。
    // 按 upstream_error 记失败，响应仍原样透传（保持"不擅自改上游状态码"的约定）。
    const parsedUpstream = parseJsonSafely(responseText);
    if (parsedUpstream === null) {
        console.error("[responseHandlerService] Upstream returned a non-JSON body with a success status:", {
            recordId: record.id,
            status: statusCode,
            contentType: upstreamRes.headers.get("content-type"),
            bodyPreview: responseText.slice(0, 500),
        });

        await recordService.markFailed(record.id, FailedCode.UPSTREAM_ERROR, {
            message: "上游返回非 JSON 响应",
            level: ActivityLevel.ERROR,
            response_data: responseText,
            detail: {
                upstream_status: statusCode,
                content_type: upstreamRes.headers.get("content-type"),
                reason: responseText.length === 0 ? "empty_body" : "non_json_body",
            },
        });

        c.status(statusCode);
        c.res.headers.set("Content-Type", upstreamRes.headers.get("content-type") || "application/json");
        return c.body(responseText);
    }

    let clientResponseText = responseText;
    if (converter) {
        try {
            const clientRes = converter.convertResponse(parsedUpstream);
            clientResponseText = JSON.stringify(clientRes);
        } catch (e) {
            console.error("[responseHandlerService] Failed to convert response format:", e);
            throw new customError.AppError(
                `Failed to convert upstream response format: ${e instanceof Error ? e.message : String(e)}`,
                502,
                undefined,
                FailedCode.CONVERSION_ERROR,
            );
        }
    }

    let normalizedUsage: ReturnType<typeof usageUtils.normalizeUsage> | null = null;
    try {
        const responseJson = parsedUpstream as Record<string, unknown>;
        normalizedUsage = usageUtils.normalizeUsage(upstreamFormat, responseJson.usage as Dict | null | undefined);
    } catch (e) {
        console.log("Failed to parse response for token stats:", e);
    }

    const usageJson = normalizedUsage ? usageUtils.serializeStoredUsage(normalizedUsage.recordUsage) : null;
    const cost = normalizedUsage
        ? usageUtils.calculateCost(model, normalizedUsage.promptTokens, normalizedUsage.outputTokens, normalizedUsage.cacheReadTokens, record.created_at)
        : 0;

    // 2xx 全算成功：只看 === 200 会把 201/202/204 等合法 2xx 上游记成 FAILED（失败率虚高、误触发告警）
    const isSuccessStatus = statusCode >= 200 && statusCode < 300;
    const recordStatus = isSuccessStatus ? SgRecordStatus.SUCCESS : SgRecordStatus.FAILED;
    // 非流式：首 token 时间 = 整体响应耗时
    const endedAt = Date.now();
    // 潮汐计价对账标识：成功且命中时段时附带时段名（flat / 未命中不附带）
    const pricingWindow = recordStatus === SgRecordStatus.SUCCESS
        ? model.getPricingConfig().resolve(record.created_at).window
        : null;

    // 计费开关在事务外取（结算事务内不做额外 I/O），root / 失败请求不扣费
    const chargeUserId = recordStatus === SgRecordStatus.SUCCESS
        && cost > 0
        && user.type !== "root"
        && await configService.isModuleBillingEnabled()
        ? user.id
        : null;

    // 「记录收尾 + 扣费」同事务提交：要么都生效，要么都不留痕（见 billingSettlementService）
    await billingSettlementService.settleRecord({
        recordId: Number(record.id),
        status: recordStatus,
        usage: usageJson,
        cost,
        endAt: new Date(endedAt),
        firstTokenLatency: endedAt - record.created_at.getTime(),
        responseData: clientResponseText,
        chargeUserId,
        activity: {
            stage: RequestActivityStage.RESULT,
            message: recordStatus === SgRecordStatus.SUCCESS ? "请求成功" : "请求失败",
            details: {
                status: recordStatus,
                upstream_status: statusCode,
                ...(recordStatus === SgRecordStatus.SUCCESS ? { cost } : {}),
                ...(pricingWindow ? { pricing_window: pricingWindow.name ?? "" } : {}),
                // 失败记录没有可谈的 stop_reason 来源，只在成功时落标记
                ...(recordStatus === SgRecordStatus.SUCCESS
                    ? stopReasonSourceUtil.stopReasonDetailsForConverter(converter)
                    : {}),
            },
            level: recordStatus === SgRecordStatus.SUCCESS ? ActivityLevel.INFO : ActivityLevel.ERROR,
        },
    });

    c.status(statusCode);
    c.header("Content-Type", "application/json");
    return c.body(clientResponseText);
}


/**
 * 流式响应：按客户端协议格式选择累加器（anthropic / responses / openai chat）。
 */
export async function handleStreamResponse(
    c: Context,
    upstreamRes: Response,
    record: SgRecord,
    model: SgModel,
    user: SgUser,
    format: ApiFormat,
    upstreamFormat: ApiFormat = format,
    converter: BaseConverter | null = null,
): Promise<Response> {
    const logStream = await streamLogService.prepareStreamLog(record);

    let accumulator: AccumulatorBase;
    if (format === ApiFormat.ANTHROPIC) {
        accumulator = new anthropicAccumulator.AnthropicAccumulator();
    } else if (format === ApiFormat.RESPONSES) {
        accumulator = new responsesAccumulator.ResponsesAccumulator();
    } else {
        accumulator = new openaiChatAccumulator.OpenAIChatAccumulator();
    }

    const upstreamUsageCollector = new usageUtils.UpstreamUsageCollector(upstreamFormat);

    return streamSSE(c, async (stream: SSEStreamingApi) => {
        const state = await runSSELoop(c, upstreamRes, stream, logStream, {
            accumulator,
            converter,
            upstreamUsageCollector,
            recordId: Number(record.id),
        });
        console.log(`[responseHandlerService] Stream ended, completed: ${state.accumulator.isCompleted()}, failedCode: ${state.failedCode}`);
        finalizeStreamResult(c, record, model, user, upstreamFormat, state, converter);
        // 等日志真正 flush：不 await 的话尾部内容可能丢（P2-12）
        await streamLogService.finishStreamLog(logStream);
    });
}


export default {
    handleStreamResponse,
    handleNonStreamResponse,
};