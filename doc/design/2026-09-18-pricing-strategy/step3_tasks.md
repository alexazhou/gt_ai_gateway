# 定价策略（潮汐计价起步）- 开发任务表

> 状态：已实施（2026-09-18）

## 任务概览

任务按依赖排序：先做模型层 `ModelPricingConfig`（解析 / 校验 / 时段匹配），再接计费链路（`calculateCost` 时刻参数 + 调用点 + activity 标识），然后补 API 文档与前端，最后测试回归。共 6 组任务（任务 1 - 2 为模型与计费后端，任务 3 为 API 与文档，任务 4 为前端，任务 5 为测试，任务 6 为文档收尾）。**无数据库迁移**（`prices` 本为 longtext JSON）。

> 状态标记：`[x]` 已完成，`[ ]` 待完成 / 待验证。

---

## 任务列表

### 任务 1: 模型层 `ModelPricingConfig`

**描述**: `src/model/sgModel.ts` 新增定价策略 cast 类（解析 / 序列化 / 校验 / 时段匹配），`SgModel.prices` cast 由 `"json"` 切换；`PricingStrategy` 枚举入 `src/constants.ts`。

**依赖**: 无

**核心文件**:
- `src/model/sgModel.ts`
- `src/constants.ts`

**子任务**:
- [x] `constants.ts`：新增 `PricingStrategy` 字符串枚举（`FLAT = "flat"`、`TIDAL = "tidal"`，对齐 `ModelRoutingMode` 写法）
- [x] `sgModel.ts`：`ModelPricingConfig extends CastsAttributes` —— `strategy` / `priceConfig`（形状随 strategy：flat → 费率卡，tidal → `{ windows }`）；`static set`（写边界：存量形状归一 + 顶层形状非法抛 400——未知 strategy / 缺 `price_config` / 与顶层价格键混写）、`static get`（读边界：存量归一，JSON 损坏 / 未知 strategy 抛错）、`toJSON`（恒输出 `{ strategy, price_config }` 二键，未知键丢弃）
- [x] `resolve(at?)` / `resolveRates(at?)`（`at?: Date | null`，空取当前时间）：时段匹配纯函数——按服务器本地时区取 `at` 的星期与分钟、按 `window.condition` 匹配当日区间 `s ≤ m < e`（缺省折算：`condition` 缺省恒命中、`start` 缺省 0、`end` 缺省 1440、`days` 缺省每天；无跨午夜分支）、数组顺序首个命中、未命中返回空费率（免费）
- [x] `validate()`：`price_config` 内容校验——费率 0 或 >= `MIN_MODEL_PRICE`、windows 非空、`condition` 可缺省（出现须为对象）且 `start` / `end` 可缺省（出现时 `HH:mm`，`end` 额外允许 `24:00`；两端齐备时 `start < end` 即跨午夜拒绝）、`condition.days` ⊆ {0..6} 非空、window.rates 同费率规则；switch 加 `never` 穷尽检查（顶层形状拒绝在 set 层）
- [x] `hasBilling(at?: Date | null)`（空取当前时间）：flat 费率卡任一维度 > 0（时刻无关）；tidal 按 `resolveRates(at)` 判定（时刻相关：命中免费时段 / 未命中 → 免费）。`SgModel.hasBilling(at)` 透传，`senderService` 调用点零改动
- [x] `SgModel`：`prices!: ModelPricingConfig`、`casts.prices` 换 cast 类、新增 `getPricingConfig()`（镜像 `getRoutingConfig()`）、`validatePrices()` / `hasBilling()` 改为委托（入口签名不变，`modelService` / `senderService` 调用点零改动）

**验收标准**:
- [x] 存量形状（无 strategy / `{}` / null）归一为 flat + `price_config`（顶层三键收进），`toJSON` 恒输出二键新形状
- [x] §5 校验规则矩阵全部生效（set 层形状拒绝 + validate 层内容校验，均抛 `AppError(..., 400)`）
- [x] `resolve` 时刻矩阵正确（含 `24:00` 收尾、重叠顺序、边界左闭右开、`condition` / `start` / `end` 缺省折算）；跨午夜形状（两端齐备且 `end <= start`）一律 400；未命中时段返回空费率
- [x] `hasBilling(at)` 时刻相关：tidal 峰时 true、免费时段 / 未命中 false；flat 与时刻无关

### 任务 2: 计费链路接入

**描述**: `calculateCost` 增加时刻参数，两个调用点传请求发起时间；潮汐请求的 activity RESULT 附带命中时段名。

**依赖**: 任务 1

**核心文件**:
- `src/util/protocol/usageUtil.ts`
- `src/service/responseHandlerService.ts`

**子任务**:
- [x] `calculateCost(model, promptTokens, outputTokens, cacheReadTokens, at?: Date | null)`（空取当前时间）：内部 `model.getPricingConfig().resolveRates(at)`，三维度求和 + `quantizeAmount` 公式不变
- [x] `responseHandlerService.ts` 流式收尾（L194）与非流式（L328）两处传 `record.created_at`
- [x] activity RESULT 载荷：潮汐命中时段时追加 `pricing_window`（窗口名），flat 不追加

**验收标准**:
- [x] flat 模型四参调用（不传 `at`）行为与升级前一致（既有单测回归）
- [x] 潮汐模型按时段费率正确计费、未命中时段不计费，流式与非流式一致
- [x] 免费时段 / 未命中时段：负余额用户请求不被预检拦截且 cost = 0；收费时段照常拦截与扣费
- [x] 潮汐请求 activity 明细可见命中时段名

### 任务 3: API 文档更新

**描述**: `ManagementApi.md` 的 `prices` 字段说明与示例改为二键结构；无 controller 代码改动（`new SgModel(body)` 经 fill 即走 cast，校验经 `modelService` 现有 `validatePrices()` 调用点）。

**依赖**: 任务 1（结构定型即可并行编写）

**核心文件**:
- `doc/usage/ManagementApi.md`

**子任务**:
- [x] 模型创建 / 更新接口的 `prices` 字段表格：`strategy` / `price_config` 二键结构（各策略形状、时段字段、匹配规则）
- [x] 请求 / 响应示例补潮汐样例
- [x] 兼容说明：写侧接受存量形状（顶层三键）、读侧字段路径迁移（`prices.input` → `prices.price_config.input`）、未知键静默丢弃、`strategy` 未知值 400

**验收标准**:
- [x] 按 `ManagementApi.md` 示例 curl 创建潮汐模型可直接成功

### 任务 4: 前端

**描述**: 模型表单策略切换与潮汐时段编辑、列表查看态潮汐标识。

**依赖**: 任务 1（类型结构定型）

**核心文件**:
- `frontend/src/types/model.ts`
- `frontend/src/views/Model/PriceConfig.vue`
- `frontend/src/views/Model/DialogForm.vue`

**子任务**:
- [x] `types/model.ts`：`ModelPrices` 改为 `{ strategy?, price_config? }`；新增 `PricingStrategy`（union type，前端惯例，取值镜像后端枚举）/ `RateCard` / `TidalWindowCondition` / `TidalWindow` / `TidalPriceConfig` 类型（与后端镜像）
- [x] `PriceConfig.vue` edit 态：策略 `a-radio-group`（固定 / 潮汐，默认固定）；flat = 现状三输入（绑 `price_config`）；tidal = 时段表格（`price_config.windows`，行 = 名称 / 条件（星期多选 + 起止 TimePicker，绑 `window.condition`）/ 三价格 / 删行，底部添加行，行序即优先级）
- [x] `PriceConfig.vue` view 态：flat 现状；tidal `潮汐 · N 时段` 标记，悬浮时段明细
- [x] `DialogForm.vue`：`formState.prices` 初始化 / 提交组装 `{ strategy, price_config }`；tidal 无时段时初始化一条空行

**验收标准**:
- [x] flat 模型表单交互与升级前一致；存量模型编辑回显正确
- [x] 潮汐模型：时段增删改、排序、提交、回显、列表标识正确
- [x] `npm run build`（前端构建）通过

### 任务 5: 测试

**描述**: 单元（cast / 匹配 / 校验 / 计算）+ API（模型 CRUD）+ 计费流（潮汐扣费）三层。

**依赖**: 任务 1 - 2（API / 计费用例依赖任务 4 前可先行后端部分）

**核心文件**:
- `tests/unit/model/sgModel.pricing.test.ts`（新增，参照 `tests/unit/model/sgVendor.test.ts`）
- `tests/api/model/model.test.ts`、`tests/api/model/model.negative.test.ts`（增补）
- `tests/api/balance/billing.test.ts`（增补）

**子任务**:
- [x] 单元：cast 解析与归一矩阵（存量三键收进 `price_config` / flat / tidal / 混写 400 / 脏数据抛错 / 未知键丢弃）
- [x] 单元：`resolve` 时刻矩阵（峰内外、未命中免费、边界、`24:00` 收尾、days 限定、重叠顺序、`condition` / `start` / `end` 缺省折算）
- [x] 单元：`validate` 规则矩阵（§5 全表）与时刻相关 `hasBilling(at)` 矩阵（峰时计费 / 免费时段免费 / 未命中免费）
- [x] 单元：`calculateCost` flat 回归 + tidal 计费正确性（固定 `Date` 构造）
- [x] API：潮汐模型创建 / 更新 / 回显；非法配置 400 矩阵
- [x] 计费流：恒命中时段（00:00→23:59）断言时段费率扣费、恒不命中时段断言不计费且免预检（避免依赖真实时间）
- [x] 回归：现有 fixtures / 用例保持 flat 存量形状不改全部通过（兼测写兼容：顶层三键归一为 flat）；node 模式全量 + `npm run backend:test:type`；worker 模式留 CI

**验收标准**:
- [x] 产品文档「验收标准」清单全部可勾选；既有测试零回归

### 任务 6: 文档收尾

**描述**: 设计文档状态更新与 ROADMAP 勾选。

**依赖**: 任务 1 - 5

**核心文件**:
- `doc/design/2026-09-18-pricing-strategy/`（本目录）
- `doc/design/ROADMAP.md`

**子任务**:
- [x] 本目录三份文档状态由「规划中」改为「已实施」
- [x] ROADMAP V1.9 条目状态与完成勾选同步

**验收标准**:
- [x] 文档状态与实际实施进度一致
