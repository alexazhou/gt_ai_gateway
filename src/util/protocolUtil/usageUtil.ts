import { SgModel } from "../../model/sgModel";
import { ApiFormat, PRICE_UNIT_TOKENS } from "../../constants";
import { SgRecordUsage } from "../../model/sgRecord";
import billingUtils from "./billingUtil";

export type Dict = Record<string, unknown>;

// at 为请求发起时刻（潮汐计价按该时刻匹配时段费率；为空取当前时间；flat 忽略）
export function calculateCost(
    model: SgModel,
    promptTokens: number,
    outputTokens: number,
    cacheReadTokens: number = 0,
    at?: Date | null,
): number {
    const rates = model.getPricingConfig().resolveRates(at);
    const inputPrice = rates.input ?? 0;
    const cacheReadPrice = rates.cache_read ?? 0;
    const outputPrice = rates.output ?? 0;

    const normalPromptTokens = Math.max(0, promptTokens - cacheReadTokens);
    // 价格单位为每百万（PRICE_UNIT_TOKENS）token；结果取整到最小扣减单位（0.000001 元）的整数倍
    const promptCost = (normalPromptTokens / PRICE_UNIT_TOKENS) * inputPrice;
    const cacheCost = (cacheReadTokens / PRICE_UNIT_TOKENS) * cacheReadPrice;
    const outputCost = (outputTokens / PRICE_UNIT_TOKENS) * outputPrice;
    return billingUtils.quantizeAmount(promptCost + cacheCost + outputCost);
}

export function normalizeUsage(format: ApiFormat, usage: Dict | null | undefined) {
    if (!usage) return null;

    // 存储口径原始值（v2 总量口径），交由 SgRecordUsage 构造时统一归一为展示口径；
    // 计价用数字单独计算：缺失按 0 计费，落库字段保留「缺失 = null / 返回 0 = 0」的区分。
    let promptTotal: number | null = null;
    let completionRaw: number | null = null;
    let cacheReadRaw: number | null = null;
    let cacheWriteRaw: number | null = null;

    if (format === ApiFormat.OPENAI) {
        promptTotal = (usage.prompt_tokens as number | undefined) ?? null;
        completionRaw = (usage.completion_tokens as number | undefined) ?? null;
        cacheReadRaw = ((usage.prompt_tokens_details as Dict | undefined)?.cached_tokens as number | undefined)
            ?? (usage.cache_read_tokens as number | undefined)
            ?? null;
        // accumulator 归一化后 Anthropic 的 cache 写入以 cache_write_tokens 出现，统一键名落库
        cacheWriteRaw = ((usage.prompt_tokens_details as Dict | undefined)?.cache_write_tokens as number | undefined)
            ?? (usage.cache_write_tokens as number | undefined)
            ?? null;
    }

    if (format === ApiFormat.ANTHROPIC) {
        const inputRaw = usage.input_tokens as number | undefined;
        const cacheBase = (usage.cache_read_input_tokens as number | undefined)
            ?? (usage.cache_read_tokens as number | undefined);
        const cacheWrite = (usage.cache_creation_input_tokens as number | undefined)
            ?? (usage.cache_creation_tokens as number | undefined);
        // Anthropic 三个字段**互不包含**（Bedrock prompt-caching 文档：inputTokens 既不含 cache read 也不含
        // cache write）：总输入 = input_tokens + cache_read_input_tokens + cache_creation_input_tokens。
        // 单个字段缺失按 0 相加；**只有三者全缺**才落 null —— 保住「缺失 = null / 明确 0 = 0」的落库区分，
        // 又不把「给了 cache 但没给 input_tokens」这种上游残缺样例误判成「整段用量缺失」。
        const hasAnyAnthropicInput = inputRaw != null || cacheBase != null || cacheWrite != null;
        promptTotal = hasAnyAnthropicInput ? ((inputRaw ?? 0) + (cacheBase ?? 0) + (cacheWrite ?? 0)) : null;
        completionRaw = (usage.output_tokens as number | undefined) ?? null;
        cacheReadRaw = cacheBase ?? null;
        cacheWriteRaw = cacheWrite ?? null;
    }

    if (format === ApiFormat.RESPONSES) {
        promptTotal = (usage.input_tokens as number | undefined)
            ?? (usage.prompt_tokens as number | undefined)
            ?? null;
        completionRaw = (usage.output_tokens as number | undefined)
            ?? (usage.completion_tokens as number | undefined)
            ?? null;
        cacheReadRaw = ((usage.input_tokens_details as Dict | undefined)?.cached_tokens as number | undefined)
            ?? ((usage.prompt_tokens_details as Dict | undefined)?.cached_tokens as number | undefined)
            ?? (usage.cache_read_input_tokens as number | undefined)
            ?? (usage.cache_read_tokens as number | undefined)
            ?? null;
    }

    const promptTokens = promptTotal ?? 0;
    const outputTokens = completionRaw ?? 0;
    const cacheReadTokens = cacheReadRaw ?? 0;

    // 构造即归一：SgRecordUsage 实例内部为 OpenAI 口径（prompt_tokens = 含缓存的总量）
    const recordUsage = new SgRecordUsage({
        // v3：Anthropic 的 prompt_tokens 起包含 cache_creation（v2 只含 cache_read）；读取侧 v>=2 一律原样返回
        version: 3,
        prompt_tokens: promptTotal,
        completion_tokens: completionRaw,
        cache_read_tokens: cacheReadRaw,
        cache_creation_tokens: cacheWriteRaw,
    });

    return { recordUsage, promptTokens, outputTokens, cacheReadTokens };
}


/**
 * 把规整后的 recordUsage 序列化为落库存储串（v3 总量口径 + usage_version 标记）。
 * 写侧统一走这里（裸 query().update() 不走模型 cast，不能依赖 SgRecordUsage.set()）。
 */
export function serializeStoredUsage(recordUsage: SgRecordUsage | null | undefined): string | null {
    if (!recordUsage) return null;
    return JSON.stringify(recordUsage.toStorageJSON());
}

export class UpstreamUsageCollector {
    private format: ApiFormat;
    private hasUsage = false;
    private rawUsage: Dict = {};

    constructor(format: ApiFormat) {
        this.format = format;
    }


    addEvent(dataStr: string): void {
        if (!dataStr || dataStr === "[DONE]") return;
        let parsed: Dict;
        try {
            const obj: unknown = JSON.parse(dataStr);
            if (!obj || typeof obj !== "object") return;
            parsed = obj as Dict;
        } catch {
            return;
        }

        if (this.format === ApiFormat.OPENAI) {
            const usage = parsed.usage as Dict | undefined;
            if (!usage || typeof usage !== "object") return;
            this.hasUsage = true;
            if (usage.prompt_tokens != null) this.rawUsage.prompt_tokens = usage.prompt_tokens;
            if (usage.completion_tokens != null) this.rawUsage.completion_tokens = usage.completion_tokens;
            const details = usage.prompt_tokens_details as Dict | undefined;
            if (details && typeof details === "object") {
                const prevDetails = (this.rawUsage.prompt_tokens_details as Dict | undefined) ?? {};
                if (details.cached_tokens != null) prevDetails.cached_tokens = details.cached_tokens;
                if (details.cache_write_tokens != null) prevDetails.cache_write_tokens = details.cache_write_tokens;
                this.rawUsage.prompt_tokens_details = prevDetails;
            }
            return;
        }

        if (this.format === ApiFormat.ANTHROPIC) {
            const msg = parsed.message as Dict | undefined;
            const usage = (parsed.usage ?? msg?.usage) as Dict | undefined;
            if (!usage || typeof usage !== "object") return;
            this.hasUsage = true;
            if (usage.input_tokens != null) this.rawUsage.input_tokens = usage.input_tokens;
            if (usage.output_tokens != null) this.rawUsage.output_tokens = usage.output_tokens;
            if (usage.cache_read_input_tokens != null) this.rawUsage.cache_read_input_tokens = usage.cache_read_input_tokens;
            if (usage.cache_creation_input_tokens != null) this.rawUsage.cache_creation_input_tokens = usage.cache_creation_input_tokens;
            return;
        }

        if (this.format === ApiFormat.RESPONSES) {
            const resp = parsed.response as Dict | undefined;
            const usage = resp?.usage as Dict | undefined;
            if (!usage || typeof usage !== "object") return;
            this.hasUsage = true;
            if (usage.input_tokens != null) this.rawUsage.input_tokens = usage.input_tokens;
            if (usage.output_tokens != null) this.rawUsage.output_tokens = usage.output_tokens;
            const details = usage.input_tokens_details as Dict | undefined;
            if (details && typeof details === "object") {
                const prevDetails = (this.rawUsage.input_tokens_details as Dict | undefined) ?? {};
                if (details.cached_tokens != null) prevDetails.cached_tokens = details.cached_tokens;
                this.rawUsage.input_tokens_details = prevDetails;
            }
        }
    }


    getUsage(): Dict | null {
        return this.hasUsage ? this.rawUsage : null;
    }
}


export default {
    calculateCost,
    normalizeUsage,
    serializeStoredUsage,
    UpstreamUsageCollector,
};
