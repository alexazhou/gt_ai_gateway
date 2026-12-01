# 定价策略（潮汐计价起步）- 技术文档

> 状态：已实施（2026-09-18）；配套产品文档 [`step1_product.md`](./step1_product.md)

## 现状

- **数据结构**：`model.prices` JSON 列（longtext），cast `"json"`，形状 `{ input?, output?, cache_read? }`（元/百万 tokens）。
- **计费计算**：`usageUtils.calculateCost(model, promptTokens, outputTokens, cacheReadTokens)`（`src/util/protocol/usageUtil.ts`），固定费率公式 + `quantizeAmount` 取整；仅两个调用点——`responseHandlerService.ts` 流式收尾与非流式分支。
- **校验 / 判定**：`SgModel.validatePrices()`（遍历 prices 全部键校验数值，`modelService` 创建 / 更新时调用）、`SgModel.hasBilling()`（任一价 > 0，`senderService` 余额预检）。
- **前端**：`ModelPrices` 类型（`frontend/src/types/model.ts`）+ `PriceConfig.vue`（三价格输入 / 展示）+ `DialogForm.vue` 表单绑定。
- **既有先例**：`routing_mode`（判别字段）+ `ModelRoutingConfig`（`CastsAttributes` 自定义 cast：`static get` 解析、`static set` 归一、`toJSON` 序列化、`getRoutingConfig()` 空值兜底）——本设计完全对齐该模式。

## 设计

### 1. 存储结构（prices JSON）

```jsonc
// ① 存量数据 —— 不迁移，读时归一（顶层三键收进 price_config，视为 flat）
{ "input": 1, "output": 2, "cache_read": 0.1 }

// ② flat —— price_config 直接就是费率卡
{ "strategy": "flat", "price_config": { "input": 1, "output": 2, "cache_read": 0.1 } }

// ③ tidal —— price_config 就是时段列表：按序匹配，命中即用该时段费率，未命中免费
{
  "strategy": "tidal",
  "price_config": {
    "windows": [
      { "name": "工作日峰时",
        "condition": { "days": [1,2,3,4,5], "start": "09:00", "end": "12:00" },
        "rates": { "input": 1.5, "output": 3, "cache_read": 0.15 } },
      { "name": "工作日夜谷",
        "condition": { "days": [1,2,3,4,5], "start": "22:00", "end": "24:00" },
        "rates": { "input": 0.5, "output": 1 } },
      { "name": "凌晨谷",
        "condition": { "days": [2,3,4,5,6], "start": "00:00", "end": "07:00" },
        "rates": { "input": 0.5, "output": 1 } },
      { "name": "其余时段", "rates": { "input": 1, "output": 2 } }
    ]
  }
}
```

> 示例最后一条「其余时段」**不设 `condition`**（恒命中、放末尾）即原「兜底价」的表达方式：既然后匹配，不影响前面的特定时段；不需要兜底时删掉它，未覆盖时间即免费。

TypeScript 类型（`PricingStrategy` 枚举放 `src/constants.ts`，与 `ModelRoutingMode` 同位置同写法；其余随 cast 类放 `src/model/sgModel.ts`）：

```ts
// constants.ts —— 专门的字符串枚举（对齐 ModelRoutingMode 等 constants 惯例）
export enum PricingStrategy {
    FLAT = "flat",
    TIDAL = "tidal",
}

// 所有策略复用的费率三元组（计价原子）
type RateCard = { input?: number; output?: number; cache_read?: number };

// 时段命中条件：三要素均可缺省，缺省 = 该维度不限
// （days 缺省 = 每天；start 缺省 = 00:00；end 缺省 = 24:00 当日结束）
type TidalWindowCondition = {
    days?: number[];
    start?: string;       // "HH:mm"
    end?: string;         // "HH:mm" 或 "24:00"；两端齐备时须 start < end，不允许跨午夜
};

// 潮汐时段：命中条件 + 命中费率
type TidalWindow = {
    name?: string;                      // 展示名 / 对账标识
    condition?: TidalWindowCondition;   // 生效条件，可缺省（恒命中）
    rates: RateCard;                    // 命中费率，独立完整，未设置的维度不计费
};

// tidal 的 price_config：时段列表
type TidalPriceConfig = {
    windows: TidalWindow[];  // 数组顺序即优先级，首个命中生效；未命中 = 免费
};

// 存储形状：严格二键（对齐 routing_mode + routing_config 先例），
// price_config 形状由 strategy 决定：flat → RateCard；tidal → TidalPriceConfig
type PricingStorage = {
    strategy: PricingStrategy;
    price_config: RateCard | TidalPriceConfig;
};
```

**结构原则**：

- **严格二键**：顶层只有 `strategy` 与 `price_config`，与既有 `routing_mode + routing_config`（判别 + 载体）先例完全同构；新策略 = 新的 `price_config` 形状 + 一个 switch case。
- **payload 自包含**：flat 的 `price_config` 直接是费率卡；tidal 的 `price_config` 只有 `windows`——命中即用该时段费率，未命中免费，兜底语义由「末尾不设 `condition` 的恒命中窗口」表达。
- **存量归一换兼容**：无 `strategy` 的旧形状读时收进 `price_config`（幂等、无回填脚本），写侧同规则接受老调用方；代价是**读侧字段路径变化**（`prices.input` → `prices.price_config.input`），随版本发布的前端同步适配，外部脚本读者按 `ManagementApi.md` 迁移说明调整。

### 2. 解析边界：`ModelPricingConfig`（对齐 `ModelRoutingConfig`）

新建于 `src/model/sgModel.ts`（与 `ModelRoutingConfig` 同文件同模式）：

```ts
class ModelPricingConfig extends CastsAttributes {
    strategy: PricingStrategy = PricingStrategy.FLAT;
    priceConfig: RateCard | TidalPriceConfig = {};   // 形状随 strategy

    // 写入边界（请求体 / 二次 fill）：形状归一 + 顶层形状拒绝
    static set(self, key, value) {
        // ① 无 strategy（null / {} / 仅顶层三键）→ 存量形状：顶层三键收进 price_config，strategy = PricingStrategy.FLAT
        // ② 有 strategy：非枚举成员 / price_config 缺失或非对象 / 与顶层价格键混写 → 抛 AppError(400)
        //    （发生在 controller 构造 SgModel 时，全局错误中间件转 400 响应）
        // 实例直接放行，raw 对象走上述归一
        return JSON.stringify(config.toJSON());
    }

    // 读取边界（DB）：存量形状同①归一（幂等）；JSON 损坏 / 未知 strategy → 抛错
    // （写边界严格性保证库内不出现；手工改库的脏数据显式报错优于静默降级为免费）
    static get(self, key, value) { ... }

    toJSON() {                            // 恒输出 { strategy, price_config } 二键，未知键丢弃
    }

    // 支点：所有策略收敛为「时刻 T 生效的费率卡」
    // 三个时刻参数均允许为空，为空时内部归一为当前时间（at ?? new Date()）；
    // 计费 / 对账调用点仍显式传 record.created_at，缺省仅供「当前时刻即正确」的场景（如预检）
    resolve(at?: Date | null): { rates: RateCard; window: TidalWindow | null };
    //   flat → price_config；tidal → 命中 window.rates，未命中 → 空费率（免费）
    resolveRates(at?: Date | null): RateCard;   // = resolve(at).rates
    hasBilling(at?: Date | null): boolean;
    //   flat：price_config 任一 > 0（与时刻无关）；tidal：resolveRates(at) 任一 > 0（时刻相关）
    validate(): void;                     // price_config 内容校验（费率范围 / HH:mm / days / windows 非空）
}
```

sutando 生命周期（与 `routing_config` 一致，已被先例验证）：

- `new SgModel(body)` → `fill` → `setAttribute` 应用 **set** cast（`has-attributes.js` L153）→ 归一为 JSON 字符串存入 attributes；
- `model.prices` 读取 → `getAttribute` 应用 **get** cast → 返回实例；
- API 响应 `toData()` → get cast 实例 → `toJSON()` 序列化（routing_config 即此链路）。

`SgModel` 侧改动：

```ts
prices!: ModelPricingConfig;                    // cast: "json" → ModelPricingConfig
casts = { prices: ModelPricingConfig, ... };

getPricingConfig(): ModelPricingConfig {        // 镜像 getRoutingConfig()
    return this.prices ?? new ModelPricingConfig();
}
validatePrices(): void { this.getPricingConfig().validate(); }   // 入口名不变，modelService 零改动
hasBilling(at?: Date | null): boolean { return this.getPricingConfig().hasBilling(at); }
```

> 注意：现 `validatePrices()` 遍历 prices **全部**键校验数值，`strategy: "flat"` 这类字符串值会被误判为非法价格。新实现只校验 `price_config` 内的费率键与策略字段，**不再遍历**；未知键经 `toJSON` 白名单丢弃（现状是数值键混入存储，属行为收敛）。

### 3. 时段匹配算法

纯函数，放 `ModelPricingConfig` 内（模型层自身计算逻辑）：

```
resolve(at):
    if strategy === "flat": return { rates: price_config, window: null }
    d = at.getDay(); m = at.getHours()*60 + at.getMinutes()   // 服务器本地时区

    for window in price_config.windows:                       // 数组顺序，首个命中返回
        c = window.condition ?? {}                            // condition 缺省 = 恒命中
        s = c.start ? parse(c.start) : 0                      // start 缺省 = 00:00
        e = c.end ? parse(c.end) : 1440                       // end 缺省 = 24:00（当日结束）
        if d ∈ days(c) and s ≤ m < e:                         // 当日区间，左闭右开
            return { rates: window.rates, window }
    return { rates: {}, window: null }                        // 未命中 → 免费
```

- **缺省即不限**：`condition` 三要素均可缺省——`days` 缺省 = `[0..6]`、`start` 缺省 = `00:00`、`end` 缺省 = `24:00`；`condition` 整体缺省（或 `{}`）= 恒命中。匹配用左闭右开区间（`end` 时刻本身不命中）。
- **无跨午夜分支**：时段均限当日（两端齐备时 `start < end`，`end` 至多 `24:00`），跨午夜形状在校验层拒绝；夜间定价由配置方拆为两条（当日 `XX:00–24:00` + 次日 `00:00–YY:00`）。
- **按服务器本地时区解释**：直接取 `at` 的本地分量（`getDay` / `getHours`）——Node 部署依赖 `TZ` 环境变量（Docker 默认 UTC），Workers 模式固定 UTC；部署方需保证时间口径与时段配置一致。将来需要显式时区时给 `price_config` 加 `timezone` 键即可，不破坏结构。

### 4. 计费链路

**`usageUtil.calculateCost` 加时刻参数**（`src/util/protocol/usageUtil.ts`）：

```ts
export function calculateCost(
    model: SgModel,
    promptTokens: number,
    outputTokens: number,
    cacheReadTokens: number = 0,
    at?: Date | null,               // 新增，可空；空时取当前时间（与 resolve 系列同一规则）；flat 忽略
): number {
    const rates = model.getPricingConfig().resolveRates(at);
    // 公式不变：三维度分别乘费率求和 → quantizeAmount
}
```

**两个调用点传请求发起时刻**（`responseHandlerService.ts` L194 流式收尾 / L328 非流式）：

```ts
const cost = normalizedUsage
    ? usageUtils.calculateCost(model, ..., normalizedUsage.cacheReadTokens, record.created_at)
    : 0;
```

**对账标识**（仅潮汐）：activity RESULT 追加命中时段名，复用现有 append，无 schema 变更：

```ts
const resolved = model.getPricingConfig().resolve(record.created_at);
await requestActivityService.append(record.id, RequestActivityStage.RESULT, "请求成功", {
    status, cost,
    ...(resolved.window ? { pricing_window: resolved.window.name ?? "" } : {}),
});
```

**计费判定（时刻相关）**：`hasBilling(at?: Date | null)`（空取当前时间）—— flat 为 `price_config 任一维度 > 0`（与时刻无关）；tidal 为 `resolveRates(at) 任一维度 > 0`（命中免费时段 / 未命中 → 免费，即该请求按免费模型处理）。`senderService` 两处预检调用不传参（取请求处理时刻），**调用点零改动**；预检时刻与计费时刻（`record.created_at`）为同一请求内毫秒级先后，时段按分钟粒度，边界错位可忽略。

### 5. 校验规则（set 层形状 + `validate()` 内容）

| 对象 | 规则 | 拒绝层 |
|------|------|------|
| 顶层形状 | `strategy` ∈ {`flat`, `tidal`}；有 `strategy` 时 `price_config` 必须为对象，且不得与顶层价格键混写（顶层三键仅存量形状允许） | set 层 400 |
| 存量形状 | 无 `strategy` → 顶层三键收进 `price_config`，归一为 flat（不报错） | — |
| flat `price_config` | 每维度 0 或 >= `MIN_MODEL_PRICE`（现状规则） | validate 400 |
| `price_config.windows` | 非空数组 | validate 400 |
| window `condition` | 可缺省（恒命中）；出现则必须为对象 | validate 400 |
| `condition.start` | 可缺省；出现则 `^([01]\d|2[0-3]):[0-5]\d$` | validate 400 |
| `condition.end` | 可缺省；出现则 `^([01]\d|2[0-3]):[0-5]\d$` 或 `24:00`；与 `start` 齐备时须 `start < end`（按分钟值比较，`24:00` = 1440，跨午夜形状拒绝） | validate 400 |
| `condition.days` | 缺省每天；否则非空且 ⊆ {0..6} | validate 400 |
| window `rates` | 同 flat 费率规则 | validate 400 |
| window `name` | 可缺省；字符串（长度上限沿用 name 列 255 量级即可） | validate 400 |

时段**允许重叠**（顺序即优先级），不做重叠拒绝校验。错误信息沿用英文 + `AppError(msg, 400)` 惯例（如 `Invalid time window "condition.start": expected HH:mm`）。

### 6. API（ManagementApi.md 同步）

`POST /model/create.json` / `PUT /model/:id` 的 `prices` 请求体与模型响应统一为二键结构：

```jsonc
// 请求（潮汐）
"prices": {
  "strategy": "tidal",
  "price_config": {
    "windows": [ { "name": "峰时",
      "condition": { "days": [1,2,3,4,5], "start": "09:00", "end": "12:00" },
      "rates": { "input": 1.5, "output": 3 } } ] }
}

// 响应（flat）
"prices": { "strategy": "flat", "price_config": { "input": 0.5, "output": 1.5 } }
```

兼容口径：**写**——不带 `strategy` 的存量形状（顶层三键）继续接受，归一为 flat 后落新形状；**读**——字段路径由 `prices.input` 变为 `prices.price_config.input`，随版本发布的前端同步适配，外部脚本按迁移说明调整。未知键静默丢弃（`toJSON` 白名单输出）。

### 7. 前端

| 文件 | 改动 |
|------|------|
| `frontend/src/types/model.ts` | `ModelPrices` 改为 `{ strategy?, price_config? }`（新增 `PricingStrategy` union type——前端惯例 `'flat' \| 'tidal'`，取值镜像后端枚举——及 `RateCard` / `TidalWindowCondition` / `TidalWindow` / `TidalPriceConfig` 类型） |
| `frontend/src/views/Model/PriceConfig.vue` | edit 态顶部加策略 `a-radio-group`（固定计价 / 潮汐计价）；flat = 现状三输入（绑 `price_config`）；tidal = 时段表格（`price_config.windows`，行 = 名称 / 条件（星期多选 + 起止 TimePicker，绑 `window.condition`）/ 三价格 / 删除，底部添加行，行序即优先级）。view 态：flat = 现状；tidal = `潮汐 · N 时段` 标签，悬浮列时段明细 |
| `frontend/src/views/Model/DialogForm.vue` | `formState.prices` 初始化 / 提交组装 `{ strategy, price_config }`；切 tidal 且无时段时初始化一条空行 |

前端校验轻量（必填项 / 时间格式），最终裁决在服务端 400。

### 8. 边界与兼容

| 场景 | 行为 |
|------|------|
| 存量行（无 strategy / `{}` / null） | get 归一为 flat + `price_config`（顶层三键收进）；幂等，无需回填 |
| 请求缺 `prices` | 与现状一致（构造默认 `{}` → 归一 flat 空费率） |
| 请求带未知 strategy / 顶层混写 | set 层 400（controller 构造 SgModel 时即拦截） |
| 未知键 | `toJSON` 白名单丢弃（顶层与 price_config 内一致） |
| 手工改库产生脏数据（JSON 损坏 / 未知 strategy） | get 抛错显式暴露——静默降级为免费比报错更危险 |
| 计费中途改价 | 每次请求在收尾计算时读取当前配置（现状缓存语义不变），改价只影响新请求 |
| 流式跨峰谷边界 | 按发起时刻整单计价（产品边界已定） |
| 跨午夜时段（`end <= start`） | 校验拒绝（400）；夜间定价拆为「当日 XX:00–24:00」+「次日 00:00–YY:00」两条 |
| 未命中任何时段 | 免费计费（0）；需要兜底价时在列表末尾放一条不设 `condition` 的恒命中窗口 |
| 免费时段 / 未命中时段的请求 | 按免费模型处理：免余额与租户额度预检（`hasBilling` 时刻相关）、不计费 |
| 服务器时区口径 | 时段按本地时间解释：Node 依赖 `TZ`（Docker 默认 UTC）、Workers 固定 UTC；部署方保证口径一致 |
| D1 / SQLite / MySQL | 无 DDL，`prices` 本为 longtext JSON，双模式无差异 |

### 9. 测试策略

- **单元**（新增 `tests/unit/model/sgModel.pricing.test.ts`）：cast 解析与归一（存量三键收进 `price_config` / flat / tidal / 混写 400 / 脏数据抛错）、`resolve` 时刻矩阵（峰内 / 峰外 / 未命中免费 / 边界左闭右开 / `24:00` 收尾 / days 限定 / 重叠顺序）、`validate` 全规则（含跨午夜拒绝）、时刻相关 `hasBilling(at)` 矩阵（峰时计费 / 免费时段免费 / 未命中免费）、`calculateCost(at)` flat 回归 + tidal 正确性。
- **API**（`tests/api/model/model.test.ts` / `model.negative.test.ts` 增补）：潮汐模型创建 / 更新 / 回显；非法配置 400 矩阵。
- **计费流**（`tests/api/balance/billing.test.ts` 增补）：用「恒命中时段」（00:00→23:59 全天）与「恒不命中时段」构造确定性用例，避免依赖真实时间；断言扣费金额按时段费率 / 未命中不计费。
- **回归**：现有 fixtures / 用例全部保持 flat 形状不改，验证兼容承诺；worker 模式留 CI（项目惯例）。

## 相关文档

- [产品文档](./step1_product.md)
- [开发任务表](./step3_tasks.md)
