import type { BaseEntity, TableQuery } from './index';

export type ModelRoutingMode = 'single' | 'load_balance' | 'first_available';

export type LoadBalanceStrategy = 'user' | 'request';

// 定价策略（与后端 PricingStrategy 枚举对齐）
export type PricingStrategy = 'flat' | 'tidal';

export interface ModelUpstreamConfig {
    vendor_id: number;
    vendor_model_id?: number;
    enabled: boolean;
}

export interface ModelUpstreamFormValue {
    vendor_id?: number;
    vendor_model_id?: number;
    enabled: boolean;
}

export interface ModelFailoverConfig {
    enabled: boolean;
}

export interface ModelRoutingConfig {
    upstreams: ModelUpstreamConfig[];
    failover: ModelFailoverConfig;
    load_balance_strategy?: LoadBalanceStrategy;
}

// 费率三元组（计价原子）：元/百万 tokens，留空 / 0 = 该维度不计费
export interface RateCard {
    input?: number;
    output?: number;
    cache_read?: number;
}

// 潮汐时段命中条件：三要素均可缺省（缺省 = 该维度不限）
export interface TidalWindowCondition {
    days?: number[];    // 生效星期（0-6，周日 = 0），缺省 = 每天
    start?: string;     // "HH:mm"，缺省 = "00:00"
    end?: string;       // "HH:mm" 或 "24:00"，缺省 = "24:00"；两端齐备时须 start < end（不跨午夜）
}

// 潮汐时段：命中条件 + 命中费率
export interface TidalWindow {
    name?: string;
    condition?: TidalWindowCondition;
    rates: RateCard;
}

// tidal 的 price_config：时段列表（顺序即优先级，首个命中生效；未命中 = 免费）
export interface TidalPriceConfig {
    windows: TidalWindow[];
}

// 定价二键结构（对齐 routing_mode + routing_config）
export interface ModelPrices {
    strategy?: PricingStrategy;
    price_config?: RateCard | TidalPriceConfig;
}

export interface Model extends BaseEntity {
    name: string;
    routing_mode: ModelRoutingMode;
    routing_config: ModelRoutingConfig;
    enable: boolean;
    prices?: ModelPrices | null;
    /** 归属租户 id（非 main 视角列表可见 main 共享模型时，用于识别只读） */
    tenant_id?: number | null;
    /** 跨租户共享标记：1 = 跨租户共享（仅 main 租户模型可置 1） */
    cross_tenant?: boolean;
}

export type CreateModelRequest = Pick<
    Model,
    'name' | 'enable' | 'prices' | 'routing_mode' | 'routing_config' | 'cross_tenant'
>;

export type UpdateModelRequest = CreateModelRequest;

export interface ModelQuery extends TableQuery {
    vendor_id?: number;
}
