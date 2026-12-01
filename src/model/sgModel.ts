import { CastsAttributes, Model } from "sutando";
import { inspect, InspectOptions } from "util";
import { ModelRoutingMode, PricingStrategy, MIN_MODEL_PRICE, PRICE_UNIT_TOKENS } from "../constants";
import customError from "../customError";
import timeUtil from "../util/timeUtil";

class ModelUpstreamConfig {
    vendor_id: number = 0;
    vendor_model_id?: number;
    enabled: boolean = true;

    constructor(data?: Partial<ModelUpstreamConfig>) {
        if (data?.vendor_id !== undefined) this.vendor_id = data.vendor_id;
        if (data?.vendor_model_id !== undefined) this.vendor_model_id = data.vendor_model_id;
        if (data?.enabled !== undefined) this.enabled = data.enabled;
    }

    toJSON() {
        return {
            vendor_id: this.vendor_id,
            ...(this.vendor_model_id !== undefined ? { vendor_model_id: this.vendor_model_id } : {}),
            enabled: this.enabled,
        };
    }
}

class ModelFailoverConfig {
    enabled: boolean = true;

    constructor(data?: Partial<ModelFailoverConfig>) {
        if (data?.enabled !== undefined && typeof data.enabled === "boolean") {
            this.enabled = data.enabled;
        }
    }

    toJSON() {
        return {
            enabled: this.enabled,
        };
    }
}

// @ts-expect-error Sutando .d.ts 声明 static get/set() 无参，运行时传 4 个实参
class ModelRoutingConfig extends CastsAttributes {
    upstreams: ModelUpstreamConfig[] = [];
    failover: ModelFailoverConfig = new ModelFailoverConfig();
    // 负载均衡策略：user = 按用户随机（用户 id 为种子，同用户路由稳定），request = 按请求随机
    load_balance_strategy: "user" | "request" = "user";

    constructor(data?: {
        upstreams?: Array<ModelUpstreamConfig | Partial<ModelUpstreamConfig>>;
        failover?: ModelFailoverConfig | Partial<ModelFailoverConfig>;
        load_balance_strategy?: "user" | "request";
    }) {
        super();
        if (Array.isArray(data?.upstreams)) {
            this.upstreams = data.upstreams.map(upstream => (
                upstream instanceof ModelUpstreamConfig
                    ? upstream
                    : new ModelUpstreamConfig(upstream)
            ));
        }
        if (data?.failover) {
            this.failover = data.failover instanceof ModelFailoverConfig
                ? data.failover
                : new ModelFailoverConfig(data.failover);
        }
        if (data?.load_balance_strategy === "user" || data?.load_balance_strategy === "request") {
            this.load_balance_strategy = data.load_balance_strategy;
        }
    }

    toJSON() {
        return {
            upstreams: this.upstreams.map(upstream => upstream.toJSON()),
            failover: this.failover.toJSON(),
            load_balance_strategy: this.load_balance_strategy,
        };
    }

    static get(self: SgModel, key: string, value: string): ModelRoutingConfig {
        let parsed: Record<string, any> = {};
        try { parsed = value ? JSON.parse(value) : {}; } catch {}
        return new ModelRoutingConfig(parsed);
    }

    static set(
        self: SgModel,
        key: string,
        value: ModelRoutingConfig | {
            upstreams?: Array<Partial<ModelUpstreamConfig>>;
            failover?: Partial<ModelFailoverConfig>;
            load_balance_strategy?: "user" | "request";
        },
    ): string {
        const config = value instanceof ModelRoutingConfig
            ? value
            : new ModelRoutingConfig(value);
        return JSON.stringify(config.toJSON());
    }
}

// ====================================================================
// 定价策略（prices cast）
// ====================================================================

// ---- 价格 value objects：摘取 + 校验一体（白名单键，非法内容直接 400），构造即合法，归一结果可直接落库 ----

// 费率三元组（计价原子）：元/百万 tokens，留空 / 0 = 该维度不计费
class RateCard {
    input?: number;
    output?: number;
    cache_read?: number;

    constructor(raw: Record<string, unknown> = {}) {
        for (const key of RATE_KEYS) {
            const value = raw[key];
            if (value === undefined || value === null) {
                continue;
            }
            if (
                typeof value !== "number"
                || !Number.isFinite(value)
                || value < 0
                || (value > 0 && value < MIN_MODEL_PRICE)
            ) {
                throw new customError.AppError(
                    `Price "${key}" must be 0 (free) or >= ${MIN_MODEL_PRICE} (per ${PRICE_UNIT_TOKENS} tokens)`,
                    400,
                );
            }
            this[key] = value;
        }
    }

    // 任一维度 > 0 即计费
    hasPositiveRate(): boolean {
        return RATE_KEYS.some(key => (this[key] ?? 0) > 0);
    }

    toJSON(): RateCardJSON {
        const json: RateCardJSON = {};
        for (const key of RATE_KEYS) {
            if (this[key] !== undefined) {
                json[key] = this[key];
            }
        }
        return json;
    }
}

type RateCardJSON = { input?: number; output?: number; cache_read?: number };

// 时段命中条件：三要素均可缺省，缺省 = 该维度不限
//（days 缺省 = 每天；start 缺省 = 00:00；end 缺省 = 24:00 当日结束）
class TidalWindowCondition {
    days?: number[];    // 生效星期（0-6，周日 = 0）
    start?: string;     // "HH:mm"
    end?: string;       // "HH:mm" 或 "24:00"；两端齐备时须 start < end，不允许跨午夜

    constructor(raw: unknown) {
        if (!isPlainObject(raw)) {
            throw new customError.AppError('Invalid tidal window "condition": must be an object', 400);
        }
        // days ⊆ {0..6} 非空
        const days = raw.days;
        if (days !== undefined && days !== null) {
            if (
                !Array.isArray(days)
                || days.length === 0
                || !days.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
            ) {
                throw new customError.AppError(
                    'Invalid tidal window "condition.days": must be a non-empty array of weekdays (0-6, Sunday = 0)',
                    400,
                );
            }
            this.days = days;
        }
        this.start = TidalWindowCondition.parseTime(raw.start, "start");
        this.end = TidalWindowCondition.parseTime(raw.end, "end");
        // 两端齐备时须 start < end（不允许跨午夜，夜间定价由配置方拆为
        //「当日 XX:00–24:00」+「次日 00:00–YY:00」两条）
        if (this.start !== undefined && this.end !== undefined
            && timeUtil.parseHHmm(this.start)! >= timeUtil.parseHHmm(this.end)!) {
            throw new customError.AppError(
                'Invalid tidal window: "condition.end" must be later than "condition.start" '
                + "(cross-midnight windows are not allowed; split into two windows)",
                400,
            );
        }
    }

    // 摘取并校验时间串：可缺省；"HH:mm"（end 额外允许 "24:00"）
    private static parseTime(value: unknown, key: "start" | "end"): string | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }
        if (typeof value !== "string" || !timeUtil.isValidHHmm(value, key === "end")) {
            throw new customError.AppError(
                `Invalid tidal window "condition.${key}": expected HH:mm${key === "end" ? " or 24:00" : ""}`,
                400,
            );
        }
        return value;
    }

    // 时段命中判定：days 缺省 = 每天；时刻左闭右开，无跨午夜分支
    matches(day: number, minutes: number): boolean {
        if (this.days && !this.days.includes(day)) {
            return false;
        }
        return timeUtil.isWithinDayWindow(minutes, this.start, this.end);
    }

    toJSON(): TidalConditionJSON {
        const json: TidalConditionJSON = {};
        if (this.days !== undefined) {
            json.days = this.days;
        }
        if (this.start !== undefined) {
            json.start = this.start;
        }
        if (this.end !== undefined) {
            json.end = this.end;
        }
        return json;
    }
}

type TidalConditionJSON = { days?: number[]; start?: string; end?: string };

// 潮汐时段：命中条件 + 命中费率（rates 独立完整，未设置的维度不计费）
class TidalWindow {
    name?: string;                      // 展示名 / 对账标识
    condition?: TidalWindowCondition;   // 生效条件，可缺省（恒命中）
    rates: RateCard;

    constructor(raw: unknown) {
        if (!isPlainObject(raw)) {
            throw new customError.AppError("Invalid tidal window: must be an object", 400);
        }
        if (!isPlainObject(raw.rates)) {
            throw new customError.AppError('Invalid tidal window "rates": must be an object', 400);
        }
        this.name = TidalWindow.parseName(raw.name);
        if (raw.condition != null) {
            this.condition = new TidalWindowCondition(raw.condition);
        }
        this.rates = new RateCard(raw.rates as Record<string, unknown>);
    }

    // 摘取并校验时段名：可缺省；字符串且长度受限
    private static parseName(value: unknown): string | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }
        if (typeof value !== "string" || value.length > WINDOW_NAME_MAX_LENGTH) {
            throw new customError.AppError(
                `Invalid tidal window "name": must be a string of at most ${WINDOW_NAME_MAX_LENGTH} characters`,
                400,
            );
        }
        return value;
    }

    toJSON(): TidalWindowJSON {
        return {
            ...(this.name !== undefined ? { name: this.name } : {}),
            ...(this.condition !== undefined ? { condition: this.condition.toJSON() } : {}),
            rates: this.rates.toJSON(),
        };
    }
}

type TidalWindowJSON = {
    name?: string;
    condition?: TidalConditionJSON;
    rates: RateCardJSON;
};

// tidal 的 price_config：时段列表（数组顺序即优先级，首个命中生效；未命中 = 免费）
class TidalPriceConfig {
    windows: TidalWindow[];

    constructor(raw: unknown) {
        if (!Array.isArray(raw) || raw.length === 0) {
            throw new customError.AppError('Invalid tidal prices: "windows" must be a non-empty array', 400);
        }
        this.windows = raw.map(window => new TidalWindow(window));
    }

    // 依数组顺序匹配首个命中窗口（start 缺省 00:00、end 缺省 24:00；左闭右开），未命中 → 空费率（免费）
    resolve(day: number, minutes: number): { rates: RateCard; window: TidalWindow | null } {
        for (const window of this.windows) {
            if (!window.condition || window.condition.matches(day, minutes)) {
                return { rates: window.rates, window };
            }
        }
        return { rates: new RateCard(), window: null };
    }

    toJSON(): { windows: TidalWindowJSON[] } {
        return { windows: this.windows.map(window => window.toJSON()) };
    }
}

// 费率三元组的键
const RATE_KEYS = ["input", "output", "cache_read"] as const;

// 时段展示名长度上限（沿用 name 列 255 量级）
const WINDOW_NAME_MAX_LENGTH = 255;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

// @ts-expect-error Sutando .d.ts 声明 static get/set() 无参，运行时传 4 个实参
class ModelPricingConfig extends CastsAttributes {
    strategy: PricingStrategy = PricingStrategy.FLAT;
    // 形状随 strategy：flat → 费率卡；tidal → { windows }（构造即归一，恒为白名单干净数据）
    priceConfig: RateCard | TidalPriceConfig = new RateCard();

    constructor(data?: ModelPricingConfig | Record<string, unknown> | null) {
        super();
        const { strategy, priceConfig } = data instanceof ModelPricingConfig
            ? data
            : ModelPricingConfig.fromRaw(data);
        this.strategy = strategy;
        this.priceConfig = priceConfig;
    }

    // 归一入口（写 / 读共用，摘取 + 校验一体，实例构造即合法）：
    // 存量形状（无 strategy，顶层三键）收进 price_config 归一为 flat；带 strategy 时严格二键——
    // 未知枚举 / price_config 缺失或非对象 / 与顶层价格键混写 → 400
    //（发生在 controller 构造 SgModel 时，全局错误中间件转 400 响应）
    private static fromRaw(value: unknown): { strategy: PricingStrategy; priceConfig: RateCard | TidalPriceConfig } {
        if (value == null) {
            return { strategy: PricingStrategy.FLAT, priceConfig: new RateCard() };
        }
        if (!isPlainObject(value)) {
            throw new customError.AppError("Invalid prices: must be an object", 400);
        }
        if (value.strategy === undefined || value.strategy === null) {
            return { strategy: PricingStrategy.FLAT, priceConfig: new RateCard(value) };
        }
        if (value.strategy !== PricingStrategy.FLAT && value.strategy !== PricingStrategy.TIDAL) {
            throw new customError.AppError(
                `Invalid prices.strategy: expected "${PricingStrategy.FLAT}" or "${PricingStrategy.TIDAL}"`,
                400,
            );
        }
        const mixedKeys = RATE_KEYS.filter(key => value[key] !== undefined && value[key] !== null);
        if (mixedKeys.length > 0) {
            throw new customError.AppError(
                `Invalid prices: top-level price keys (${mixedKeys.join(", ")}) must be inside "price_config" when "strategy" is set`,
                400,
            );
        }
        if (!isPlainObject(value.price_config)) {
            throw new customError.AppError('Invalid prices: "price_config" must be an object when "strategy" is set', 400);
        }
        if (value.strategy === PricingStrategy.TIDAL) {
            return {
                strategy: PricingStrategy.TIDAL,
                priceConfig: new TidalPriceConfig((value.price_config as Record<string, unknown>).windows),
            };
        }
        return { strategy: PricingStrategy.FLAT, priceConfig: new RateCard(value.price_config as Record<string, unknown>) };
    }

    // 读取边界（DB）：存量形状归一（幂等）；JSON 损坏 / 形状与内容非法等脏数据显式报错
    //（写边界校验保证库内不出现，静默降级为免费比报错更危险）
    static get(self: SgModel, key: string, value: string | null): ModelPricingConfig {
        if (!value) {
            return new ModelPricingConfig();
        }
        try {
            return new ModelPricingConfig(JSON.parse(value) as Record<string, unknown>);
        } catch (e) {
            if (e instanceof customError.AppError) {
                throw new customError.AppError(`Invalid prices in database: ${e.message}`, 500);
            }
            throw new customError.AppError(
                `Invalid prices JSON in database: ${e instanceof Error ? e.message : String(e)}`,
                500,
            );
        }
    }

    // 写入边界（请求体 / 二次 fill）：raw 对象经 fromRaw 归一，实例直接放行
    static set(
        self: SgModel,
        key: string,
        value: ModelPricingConfig | Record<string, unknown> | null,
    ): string {
        const config = value instanceof ModelPricingConfig
            ? value
            : new ModelPricingConfig(value);
        return JSON.stringify(config.toJSON());
    }

    // 恒输出 { strategy, price_config } 二键（price_config 已在归一时白名单化，未知键不落库）
    toJSON() {
        return {
            strategy: this.strategy,
            price_config: this.priceConfig,
        };
    }

    // 支点：所有策略收敛为「时刻 T 生效的费率卡」；at 为空取当前时间。
    // flat → 固定费率（window 恒 null）；tidal → 按服务器本地时区取星期与分钟，依数组顺序
    // 匹配首个命中窗口（start 缺省 00:00、end 缺省 24:00；左闭右开，无跨午夜分支），
    // 未命中 → 空费率（免费）
    resolve(at?: Date | null): { rates: RateCard; window: TidalWindow | null } {
        if (this.strategy === PricingStrategy.FLAT) {
            return { rates: this.priceConfig as RateCard, window: null };
        }
        const { day, minutes } = timeUtil.getLocalDayAndMinutes(at ?? new Date());
        return (this.priceConfig as TidalPriceConfig).resolve(day, minutes);
    }

    resolveRates(at?: Date | null): RateCard {
        return this.resolve(at).rates;
    }

    // 是否计费（时刻相关）：flat → 费率卡任一维度 > 0（与时刻无关）；
    // tidal → at 时刻命中的费率任一维度 > 0（命中免费时段 / 未命中 → 免费）
    hasBilling(at?: Date | null): boolean {
        if (this.strategy === PricingStrategy.FLAT) {
            return (this.priceConfig as RateCard).hasPositiveRate();
        }
        return this.resolveRates(at).hasPositiveRate();
    }

    // 幂等复检：归一入口承担全部校验（实例构造即合法），
    // modelService 的 validatePrices 调用点对序列化形态再走同一入口
    validate(): void {
        ModelPricingConfig.fromRaw(this.toJSON());
    }
}


class SgModel extends Model {
    table = "model";

    id!: number;

    name!: string | null;
    enable!: boolean;
    /** 归属租户（回填后应用层强制非空） */
    tenant_id!: number | null;
    /** 全局共享标记：1 = 对所有租户可见；0 = 租户私有。仅 main 租户下的模型可置 1 */
    cross_tenant!: boolean;
    prices!: ModelPricingConfig;
    routing_mode!: ModelRoutingMode;
    routing_config!: ModelRoutingConfig;

    casts = {
        prices: ModelPricingConfig,
        routing_config: ModelRoutingConfig,
    };

    created_at!: Date;
    updated_at!: Date;

    constructor(attributes: Record<string, unknown> = {}) {
        super();
        this.fill({
            enable: true,
            prices: {},
            ...attributes,
        });
    }


    getRoutingConfig(): ModelRoutingConfig {
        return this.routing_config ?? new ModelRoutingConfig();
    }


    getPricingConfig(): ModelPricingConfig {
        return this.prices ?? new ModelPricingConfig();
    }

    // 价格内容校验：flat 费率范围 / tidal 时段配置（结构归一见 ModelPricingConfig）
    validatePrices(): void {
        this.getPricingConfig().validate();
    }

    // 是否启用计费（时刻相关）：flat 任一维度 > 0（与时刻无关）；tidal 按时刻命中费率判定
    //（命中免费时段 / 未命中 → 免费）。at 为空取当前时间；senderService 预检不传参（取请求处理时刻）
    hasBilling(at?: Date | null): boolean {
        return this.getPricingConfig().hasBilling(at);
    }

    [inspect.custom](depth: number, options: InspectOptions) {
        return JSON.stringify(this.toData(), null, 2);
    }
}

export {
    SgModel,
    ModelRoutingConfig,
    ModelUpstreamConfig,
    ModelFailoverConfig,
    ModelPricingConfig,
    RateCard,
    TidalWindowCondition,
    TidalWindow,
    TidalPriceConfig,
};
