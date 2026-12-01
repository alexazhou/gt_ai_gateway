export enum SgRecordStatus {
    INIT = "init",
    PROCESSING = "processing",
    SUCCESS = "success",
    FAILED = "failed",
}

export enum FailedCode {
    CLIENT_DISCONNECTED = "client_disconnected",
    UPSTREAM_DISCONNECTED = "upstream_disconnected",
    // 上游请求根本没发出去 / 没连上（连接被拒、DNS 失败、连接被重置等网络层失败）
    UPSTREAM_UNREACHABLE = "upstream_unreachable",
    STREAM_INCOMPLETE = "stream_incomplete",
    // 上游明确返回了错误（协议错误事件 / error 事件）
    UPSTREAM_ERROR = "upstream_error",
    // 网关解析上游 SSE 流失败（上游返回的内容不符合协议，无法解析）
    SSE_PARSE_ERROR = "sse_parse_error",
    // 协议转换失败（请求侧：客户端请求无法转成上游格式；响应侧：上游响应无法转成客户端格式）
    CONVERSION_ERROR = "conversion_error",
    NO_AVAILABLE_UPSTREAM = "no_available_upstream",
    INSUFFICIENT_BALANCE = "insufficient_balance",
    // 上游在响应头/响应体阶段僵死（长时间无数据），触发超时兜底
    UPSTREAM_TIMEOUT = "upstream_timeout",
    // 孤儿记录被手动回收时标记
    RECOVERED_ORPHAN = "recovered_orphan",
    // 限流拒绝（429，rate_limit 规则命中且超限）
    RATE_LIMIT_EXCEEDED = "rate_limit_exceeded",
    // 访问控制拒绝（403，forbid_access 规则命中）
    ACCESS_DENIED = "access_denied",
    // 无法归因的兜底失败原因
    UNKNOWN = "unknown_error",
}

export enum RuleType {
    RATE_LIMIT = "rate_limit",
    ACCESS_CONTROL = "forbid_access",
    // 请求插件规则：匹配后按 (priority, id) 顺序执行内置插件（config = { plugin, pluginConfig }）
    PLUGIN = "plugin",
}

export enum RequestActivityStage {
    ROUTING = "routing",
    UPSTREAM_ATTEMPT = "upstream_attempt",
    FAILOVER = "failover",
    PLUGIN = "plugin",
    CONVERSION = "conversion",
    RESULT = "result",
}

export enum ActivityLevel {
    INFO = "info",
    WARN = "warn",
    ERROR = "error",
}

export enum VendorAuthMode {
    API_KEY = "api_key",
    BEARER_TOKEN = "bearer_token",
}

export enum ApiFormat {
    OPENAI = "openai",
    ANTHROPIC = "anthropic",
    RESPONSES = "responses",
}

export enum ModelRoutingMode {
    SINGLE = "single",
    LOAD_BALANCE = "load_balance",
    FIRST_AVAILABLE = "first_available",
}

export enum PricingStrategy {
    // 固定价（默认）：price_config 直接是费率卡
    FLAT = "flat",
    // 潮汐计价：price_config 为时段列表，按序匹配，命中即用该时段费率，未命中免费
    TIDAL = "tidal",
}

export const UPSTREAM_FAILURE_COOLDOWN_MS = 30_000;

export const PRICE_UNIT_TOKENS = 1_000_000;
export const MIN_MODEL_PRICE = 0.0001;
// 计费/存储粒度：余额按 0.000001 元（微元）的整数倍取整与扣减
export const MIN_DEDUCTION_UNIT = 0.000001;
// 余额整数缩放倍数：1 元 = 1_000_000 微元（DB 存整数微元，避免浮点）
export const BALANCE_SCALE = 1_000_000;

// 规则执行优先级（migrate_0035 引入）：0 ~ 10000 整数，数值越小越先执行，同优先级按规则 id 升序。
// 默认 100 让用户规则排在三条系统规则（10 / 20 / 30）之后执行。
export const RULE_PRIORITY_MIN = 0;
export const RULE_PRIORITY_MAX = 10000;
export const RULE_PRIORITY_DEFAULT = 100;

// 规则备注（note，migrate_0036 引入）长度上限，前后端共用同一个数
export const RULE_NOTE_MAX_LENGTH = 500;

export enum ClientName {
    CLAUDE_CODE = "claude-code",
    CODEX = "codex",
}

export enum ConnectionMode {
    GATEWAY = "gateway",
    VENDOR = "vendor",
    OFFICIAL = "official",
}

export enum RunMode {
    WORKER = "worker",
    NODE = "node",
}

export enum RecordPayloadStorage {
    AUTO = "auto",
    DATABASE = "database",
    R2 = "r2",
}

export enum UserType {
    NORMAL = "normal",
    ADMIN = "admin",
    ROOT = "root",
}

export enum UserStatus {
    ACTIVE = "active",
    DISABLED = "disabled",
}

export const ROOT_USER_ID = -1;

// 可通过用户接口分配的类型：ROOT 仅由 ROOT_TOKEN 提供（见 userService.getUserByToken），
// 若允许接口写入 type=root，管理员即可自造越权账号（root 可跨租户、可管理租户）
export const ASSIGNABLE_USER_TYPES: string[] = [UserType.NORMAL, UserType.ADMIN];

// root token 的公开占位值：等于它就等同于「未配置」，一律不作为 root（见 userService.isRootToken）。
// 文档、docker-compose、wrangler 示例统一用这个值——它是「请改成你自己的」的标记，不是可用的 token：
// 照抄它只会得到 401，服务照常启动并在日志里提示。
export const PLACEHOLDER_ROOT_TOKEN = "your-root-token-here";

// 主租户名：自动生成、不可删除；多租户隔离关闭时所有请求固定落入该租户
export const DEFAULT_TENANT_NAME = "main";

export enum ConfigKey {
    CCH_REWRITE_ENABLED = "cch_rewrite_enabled",
    RESPONSES_PROMPT_CACHE_KEY_ENABLED = "responses_prompt_cache_key_enabled",
    CLAUDE_CODE_TRACKING_REWRITE_ENABLED = "claudecode_tracking_rewrite_enabled",
    // 自动生成 session header：开启后启用同名系统规则（addSessionHeader 插件）
    SESSION_HEADER_ENABLED = "session_header_enabled",
    HOST_KEY = "host_key",
    STREAM_LOG_ENABLED = "stream_log_enabled",
    AUTO_UPDATE_ENABLED = "auto_update_enabled",
    TELEMETRY_DISABLED = "telemetry_disabled",
    RECORD_PAYLOAD_ENABLED = "record_payload_enabled",
    RECORD_PAYLOAD_STORAGE = "record_payload_storage",
    MODULE_BILLING_ENABLED = "module_billing_enabled",
    MODULE_API_PLAYGROUND_ENABLED = "module_api_playground_enabled",
    MODULE_CLIENT_CONFIG_ENABLED = "module_client_config_enabled",
    // 上游请求「连接 + 响应头」超时（默认 900s = 15 分钟）
    UPSTREAM_HEADERS_TIMEOUT_MS = "upstream_headers_timeout_ms",
    // 非流式上游响应体总超时（默认 180s）
    UPSTREAM_NON_STREAM_TIMEOUT_MS = "upstream_non_stream_timeout_ms",
    // 流式相邻 chunk 空闲超时（默认 180s）
    UPSTREAM_STREAM_IDLE_TIMEOUT_MS = "upstream_stream_idle_timeout_ms",
    // 流式响应总时长上限（默认 30 分钟，0 = 不限）：兜底防止记录长期停在 processing
    STREAM_MAX_DURATION_MS = "stream_max_duration_ms",
    // 流式读缓冲上限（默认 8MB）：上游一直不吐空行时防止 isolate 内存被坏流吃爆
    SSE_MAX_BUFFER_BYTES = "sse_max_buffer_bytes",
    // 孤儿记录回收阈值，距 start_at 超过该值且未结束的记录视为孤儿（默认 10 分钟）
    ORPHAN_RECOVER_THRESHOLD_MS = "orphan_recover_threshold_ms",
    // 多租户隔离开关：false = 逻辑单租户（所有请求固定 main）；true = 完整多租户隔离
    MULTI_TENANT_ENABLED = "multi_tenant_enabled",
    // LLM 请求体上限（默认 32MB，0 = 不限）：防止超大 body 打满 isolate/进程内存
    LLM_MAX_BODY_BYTES = "llm_max_body_bytes",
}
