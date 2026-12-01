import { describe, expect, it } from "vitest";
import { ModelPricingConfig, SgModel } from "../../../src/model/sgModel";
import customError from "../../../src/customError";
import usageUtils from "../../../src/util/protocolUtil/usageUtil";

/**
 * 定价策略（ModelPricingConfig）单元测试：
 * cast 解析与归一 / 时段匹配（resolve）/ 内容校验（validate）/ 时刻相关计费判定与计算
 */

// 固定测试日期（按本地时区构造）：2026-09-18/19/20 = 周五/周六/周日
const FRIDAY = new Date(2026, 8, 18, 10, 30, 0);
const SATURDAY = new Date(2026, 8, 19, 10, 30, 0);
const SUNDAY = new Date(2026, 8, 20, 10, 30, 0);

function buildModel(prices: unknown): SgModel {
    return new SgModel({ prices } as Record<string, unknown>);
}

// 断言抛出 AppError(400) 且错误信息包含指定片段
function expectAppError(fn: () => unknown, messagePart: string) {
    expect(fn).toThrow(customError.AppError);
    try {
        fn();
    } catch (e) {
        expect(e instanceof customError.AppError ? e.statusCode : 0).toBe(400);
        expect((e as Error).message).toContain(messagePart);
    }
}


describe("ModelPricingConfig cast parsing and normalization", () => {
    it("normalizes legacy top-level prices to flat + price_config", () => {
        const model = buildModel({ input: 1, output: 2, cache_read: 0.1 });

        expect(model.prices).toBeInstanceOf(ModelPricingConfig);
        expect(model.prices.toJSON()).toEqual({
            strategy: "flat",
            price_config: { input: 1, output: 2, cache_read: 0.1 },
        });
    });

    it("defaults to flat empty rate card for null / undefined / empty object", () => {
        for (const prices of [null, undefined, {}]) {
            const model = buildModel(prices);
            expect(model.prices.toJSON()).toEqual({ strategy: "flat", price_config: {} });
        }
    });

    it("drops unknown keys in legacy shape", () => {
        const model = buildModel({ input: 1, foo: "bar" });
        expect(model.prices.toJSON()).toEqual({ strategy: "flat", price_config: { input: 1 } });
    });

    it("accepts explicit flat strategy", () => {
        const model = buildModel({ strategy: "flat", price_config: { input: 1 } });
        expect(model.prices.toJSON()).toEqual({ strategy: "flat", price_config: { input: 1 } });
    });

    it("parses tidal windows through the storage round-trip", () => {
        const model = buildModel({
            strategy: "tidal",
            price_config: {
                windows: [{
                    name: "峰时",
                    condition: { days: [1, 2, 3, 4, 5], start: "09:00", end: "12:00" },
                    rates: { input: 1.5, output: 3 },
                }],
            },
        });

        expect(model.prices.strategy).toBe("tidal");
        expect(model.prices.toJSON()).toEqual({
            strategy: "tidal",
            price_config: {
                windows: [{
                    name: "峰时",
                    condition: { days: [1, 2, 3, 4, 5], start: "09:00", end: "12:00" },
                    rates: { input: 1.5, output: 3 },
                }],
            },
        });
    });

    it("drops unknown keys inside tidal windows", () => {
        const model = buildModel({
            strategy: "tidal",
            price_config: {
                windows: [{
                    name: "峰",
                    foo: 1,
                    condition: { days: [1], bar: 2 },
                    rates: { input: 1, baz: 3 },
                }],
            },
        });

        expect(model.prices.toJSON()).toEqual({
            strategy: "tidal",
            price_config: { windows: [{ name: "峰", condition: { days: [1] }, rates: { input: 1 } }] },
        });
    });

    it("serializes to the two-key structure via toData (API response path)", () => {
        const model = buildModel({ input: 1 });
        const serialized = JSON.parse(JSON.stringify(model.toData()));
        expect(serialized.prices).toEqual({ strategy: "flat", price_config: { input: 1 } });
    });

    it("passes ModelPricingConfig instances through re-fill unchanged (update path)", () => {
        const model = buildModel({ strategy: "tidal", price_config: { windows: [{ rates: { input: 1 } }] } });
        const refill = new SgModel();
        refill.fill({ prices: model.prices } as Record<string, unknown>);
        expect(refill.prices.toJSON()).toEqual(model.prices.toJSON());
    });

    it("rejects unknown strategy with 400", () => {
        expectAppError(() => buildModel({ strategy: "tiered", price_config: {} }), "Invalid prices.strategy");
    });

    it("rejects strategy without price_config with 400", () => {
        expectAppError(() => buildModel({ strategy: "flat" }), "price_config");
    });

    it("rejects non-object price_config with 400", () => {
        expectAppError(() => buildModel({ strategy: "tidal", price_config: "x" }), "price_config");
        expectAppError(() => buildModel({ strategy: "flat", price_config: [] }), "price_config");
    });

    it("rejects mixing strategy with top-level price keys with 400", () => {
        expectAppError(() => buildModel({ strategy: "flat", price_config: {}, input: 1 }), "top-level price keys");
        expectAppError(() => buildModel({ strategy: "tidal", price_config: { windows: [] }, output: 2 }), "top-level price keys");
    });

    it("rejects non-object prices with 400", () => {
        expectAppError(() => buildModel([1, 2]), "must be an object");
        expectAppError(() => buildModel("flat"), "must be an object");
    });
});


describe("ModelPricingConfig cast reading from database", () => {
    it("returns default flat config for empty database value", () => {
        const config = ModelPricingConfig.get(null as any, "prices", "");
        expect(config.toJSON()).toEqual({ strategy: "flat", price_config: {} });
    });

    it("normalizes legacy rows idempotently", () => {
        const config = ModelPricingConfig.get(null as any, "prices", JSON.stringify({ input: 1 }));
        expect(config.toJSON()).toEqual({ strategy: "flat", price_config: { input: 1 } });
    });

    it("throws on corrupted prices JSON", () => {
        expect(() => ModelPricingConfig.get(null as any, "prices", "{corrupt")).toThrow(customError.AppError);
        expect(() => ModelPricingConfig.get(null as any, "prices", "{corrupt")).toThrow(/Invalid prices JSON in database/);
    });

    it("throws on unknown strategy (dirty database data)", () => {
        const raw = JSON.stringify({ strategy: "tiered", price_config: {} });
        expect(() => ModelPricingConfig.get(null as any, "prices", raw)).toThrow(/Invalid prices in database/);
    });
});


describe("ModelPricingConfig.resolve", () => {
    it("uses expected weekdays for the fixed test dates", () => {
        expect(FRIDAY.getDay()).toBe(5);
        expect(SATURDAY.getDay()).toBe(6);
        expect(SUNDAY.getDay()).toBe(0);
    });

    it("returns flat rates regardless of time", () => {
        const config = buildModel({ input: 1, output: 2 }).getPricingConfig();

        expect(config.resolve(FRIDAY)).toEqual({ rates: { input: 1, output: 2 }, window: null });
        expect(config.resolveRates(SUNDAY)).toEqual({ input: 1, output: 2 });
    });

    it("matches window by weekday and time range (left-closed, right-open)", () => {
        const config = buildModel({
            strategy: "tidal",
            price_config: {
                windows: [{
                    name: "峰",
                    condition: { days: [1, 2, 3, 4, 5], start: "09:00", end: "12:00" },
                    rates: { input: 2 },
                }],
            },
        }).getPricingConfig();

        expect(config.resolve(new Date(2026, 8, 18, 10, 30)).rates).toEqual({ input: 2 });
        // 边界：start 时刻命中（左闭）
        expect(config.resolve(new Date(2026, 8, 18, 9, 0)).rates).toEqual({ input: 2 });
        // 边界：end 时刻不命中（右开）
        expect(config.resolve(new Date(2026, 8, 18, 12, 0)).rates).toEqual({});
        // days 限定工作日：周六同时段不命中
        expect(config.resolve(new Date(2026, 8, 19, 10, 30)).rates).toEqual({});
    });

    it("falls back to free (empty rates, no window) when nothing matches", () => {
        const config = buildModel({
            strategy: "tidal",
            price_config: { windows: [{ condition: { days: [1] }, rates: { input: 2 } }] },
        }).getPricingConfig();

        expect(config.resolve(SUNDAY)).toEqual({ rates: {}, window: null });
    });

    it("treats end 24:00 as end of day: 23:59 hits, next-day 00:00 does not", () => {
        const config = buildModel({
            strategy: "tidal",
            price_config: {
                windows: [{ name: "夜", condition: { start: "22:00", end: "24:00" }, rates: { input: 1 } }],
            },
        }).getPricingConfig();

        expect(config.resolve(new Date(2026, 8, 18, 23, 59)).window?.name).toBe("夜");
        // 无跨午夜分支：次日 00:00 不属于前一日的窗口
        expect(config.resolve(new Date(2026, 8, 19, 0, 0)).window).toBeNull();
    });

    it("matches the first window in array order when overlapping", () => {
        const config = buildModel({
            strategy: "tidal",
            price_config: {
                windows: [
                    { name: "周末", condition: { days: [0, 6] }, rates: { input: 5 } },
                    { name: "通用", rates: { input: 1 } },
                ],
            },
        }).getPricingConfig();

        expect(config.resolve(SATURDAY).window?.name).toBe("周末");
        expect(config.resolve(SATURDAY).rates).toEqual({ input: 5 });
        expect(config.resolve(FRIDAY).window?.name).toBe("通用");
    });

    it("applies defaults for missing condition parts", () => {
        // condition 缺省 = 恒命中
        const catchAll = buildModel({
            strategy: "tidal",
            price_config: { windows: [{ rates: { input: 1 } }] },
        }).getPricingConfig();
        expect(catchAll.resolve(SUNDAY).rates).toEqual({ input: 1 });

        // start 缺省 = 00:00（单边 end：[00:00, end)）
        const endOnly = buildModel({
            strategy: "tidal",
            price_config: { windows: [{ condition: { end: "09:00" }, rates: { input: 1 } }] },
        }).getPricingConfig();
        expect(endOnly.resolve(new Date(2026, 8, 18, 0, 0)).rates).toEqual({ input: 1 });
        expect(endOnly.resolve(new Date(2026, 8, 18, 9, 0)).rates).toEqual({});

        // end 缺省 = 24:00（单边 start：[start, 24:00)）
        const startOnly = buildModel({
            strategy: "tidal",
            price_config: { windows: [{ condition: { start: "22:00" }, rates: { input: 1 } }] },
        }).getPricingConfig();
        expect(startOnly.resolve(new Date(2026, 8, 18, 23, 30)).rates).toEqual({ input: 1 });
        expect(startOnly.resolve(new Date(2026, 8, 18, 21, 59)).rates).toEqual({});
    });

    it("resolves at the current time when at is omitted or null", () => {
        const config = buildModel({
            strategy: "tidal",
            price_config: { windows: [{ rates: { input: 1 } }] },
        }).getPricingConfig();

        // 恒命中窗口：at 缺省取当前时间也应命中
        expect(config.resolveRates(null)).toEqual({ input: 1 });
        expect(config.resolve().rates).toEqual({ input: 1 });
    });
});


describe("ModelPricingConfig.validate", () => {
    it("accepts flat rates that are 0, missing, or >= MIN_MODEL_PRICE", () => {
        expect(() => buildModel({ input: 0, output: 0.0001 }).validatePrices()).not.toThrow();
        expect(() => buildModel({}).validatePrices()).not.toThrow();
    });

    it("rejects invalid flat rates", () => {
        expectAppError(() => buildModel({ input: 0.00001 }).validatePrices(), "Price");
        expectAppError(() => buildModel({ input: -1 }).validatePrices(), "Price");
        expectAppError(() => buildModel({ input: "abc" }).validatePrices(), "Price");
    });

    it("rejects empty or non-array windows", () => {
        expectAppError(() => buildModel({ strategy: "tidal", price_config: { windows: [] } }).validatePrices(), "windows");
        expectAppError(() => buildModel({ strategy: "tidal", price_config: {} }).validatePrices(), "windows");
        expectAppError(() => buildModel({ strategy: "tidal", price_config: { windows: "x" } }).validatePrices(), "windows");
    });

    it("rejects non-object window entries and missing rates", () => {
        expectAppError(() => buildModel({ strategy: "tidal", price_config: { windows: [1] } }).validatePrices(), "must be an object");
        expectAppError(() => buildModel({ strategy: "tidal", price_config: { windows: [{ name: "x" }] } }).validatePrices(), "rates");
    });

    it("rejects invalid window name", () => {
        expectAppError(() => buildModel({ strategy: "tidal", price_config: { windows: [{ name: 123, rates: {} }] } }).validatePrices(), "name");
        expectAppError(
            () => buildModel({ strategy: "tidal", price_config: { windows: [{ name: "x".repeat(256), rates: {} }] } }).validatePrices(),
            "name",
        );
        expect(() => buildModel({ strategy: "tidal", price_config: { windows: [{ rates: {} }] } }).validatePrices()).not.toThrow();
    });

    it("rejects non-object condition", () => {
        expectAppError(
            () => buildModel({ strategy: "tidal", price_config: { windows: [{ condition: "x", rates: {} }] } }).validatePrices(),
            "condition",
        );
    });

    it("validates start / end time formats", () => {
        const withCondition = (condition: unknown) => buildModel({
            strategy: "tidal",
            price_config: { windows: [{ condition, rates: {} }] },
        });

        expectAppError(() => withCondition({ start: "9:00" }).validatePrices(), "condition.start");
        expectAppError(() => withCondition({ start: "09:60" }).validatePrices(), "condition.start");
        // start 不允许 24:00（仅 end 专用）
        expectAppError(() => withCondition({ start: "24:00" }).validatePrices(), "condition.start");
        expectAppError(() => withCondition({ end: "25:00" }).validatePrices(), "condition.end");
        expectAppError(() => withCondition({ end: "12:30:00" }).validatePrices(), "condition.end");
        // end 额外允许 24:00
        expect(() => withCondition({ end: "24:00" }).validatePrices()).not.toThrow();
        expect(() => withCondition({ start: "00:00", end: "23:59" }).validatePrices()).not.toThrow();
    });

    it("rejects cross-midnight windows (start >= end)", () => {
        const withRange = (start: string, end: string) => buildModel({
            strategy: "tidal",
            price_config: { windows: [{ condition: { start, end }, rates: {} }] },
        });

        expectAppError(() => withRange("22:00", "06:00").validatePrices(), "cross-midnight");
        expectAppError(() => withRange("09:00", "09:00").validatePrices(), "cross-midnight");
        expect(() => withRange("09:00", "12:00").validatePrices()).not.toThrow();
        expect(() => withRange("00:00", "24:00").validatePrices()).not.toThrow();
    });

    it("validates condition.days", () => {
        const withDays = (days: unknown) => buildModel({
            strategy: "tidal",
            price_config: { windows: [{ condition: { days }, rates: {} }] },
        });

        expectAppError(() => withDays([]).validatePrices(), "condition.days");
        expectAppError(() => withDays([0, 7]).validatePrices(), "condition.days");
        expectAppError(() => withDays("1,2").validatePrices(), "condition.days");
        expectAppError(() => withDays([1.5]).validatePrices(), "condition.days");
        expect(() => withDays([0, 1, 2, 3, 4, 5, 6]).validatePrices()).not.toThrow();
    });

    it("applies flat rate rules to window rates", () => {
        expectAppError(
            () => buildModel({ strategy: "tidal", price_config: { windows: [{ rates: { input: 0.00001 } }] } }).validatePrices(),
            "Price",
        );
        // 免费时段（费率全 0 / 空）合法
        expect(() => buildModel({ strategy: "tidal", price_config: { windows: [{ rates: { input: 0, output: 0 } }] } }).validatePrices()).not.toThrow();
        expect(() => buildModel({ strategy: "tidal", price_config: { windows: [{ rates: {} }] } }).validatePrices()).not.toThrow();
    });

    it("accepts a full valid tidal config", () => {
        const model = buildModel({
            strategy: "tidal",
            price_config: {
                windows: [
                    { name: "工作日峰时", condition: { days: [1, 2, 3, 4, 5], start: "09:00", end: "12:00" }, rates: { input: 1.5, output: 3, cache_read: 0.15 } },
                    { name: "其余时段", rates: { input: 1, output: 2 } },
                ],
            },
        });
        expect(() => model.validatePrices()).not.toThrow();
    });
});


describe("ModelPricingConfig.hasBilling (time-dependent)", () => {
    it("flat: time-independent, any positive rate bills", () => {
        expect(buildModel({ input: 1 }).hasBilling(FRIDAY)).toBe(true);
        expect(buildModel({ input: 0, output: 0 }).hasBilling(SUNDAY)).toBe(false);
        expect(buildModel({}).hasBilling(null)).toBe(false);
    });

    it("tidal: depends on the rates resolved at the given time", () => {
        const config = buildModel({
            strategy: "tidal",
            price_config: {
                windows: [
                    { name: "峰", condition: { start: "09:00", end: "12:00" }, rates: { input: 2 } },
                    { name: "免费段", condition: { start: "12:00", end: "13:00" }, rates: {} },
                ],
            },
        }).getPricingConfig();

        // 命中收费时段
        expect(config.hasBilling(new Date(2026, 8, 18, 10, 0))).toBe(true);
        // 命中免费时段（费率全空）
        expect(config.hasBilling(new Date(2026, 8, 18, 12, 30))).toBe(false);
        // 未命中任何时段
        expect(config.hasBilling(new Date(2026, 8, 18, 15, 0))).toBe(false);
    });

    it("SgModel.hasBilling delegates with an optional time argument", () => {
        expect(buildModel({ input: 1 }).hasBilling()).toBe(true);
        // 恒命中窗口 + at 缺省取当前时间
        const tidal = buildModel({ strategy: "tidal", price_config: { windows: [{ rates: { input: 1 } }] } });
        expect(tidal.hasBilling()).toBe(true);
    });
});


describe("usageUtils.calculateCost with pricing strategies", () => {
    it("flat: unchanged behavior without at (regression)", () => {
        const model = buildModel({ input: 0.002, cache_read: 0.0002, output: 0.01 });
        const cost = usageUtils.calculateCost(model, 53067, 262, 52864);
        // 成本按最小扣减单位（1e-6）取整：0.0000135948 → 14e-6
        expect(cost).toBeCloseTo(14e-6, 12);
    });

    it("flat: ignores at", () => {
        const model = buildModel({ input: 1, output: 2 });
        expect(usageUtils.calculateCost(model, 1_000_000, 1_000_000, 0, FRIDAY))
            .toBe(usageUtils.calculateCost(model, 1_000_000, 1_000_000, 0, SUNDAY));
    });

    it("tidal: bills by the window rates at the request time", () => {
        const model = buildModel({
            strategy: "tidal",
            price_config: {
                windows: [{ condition: { start: "09:00", end: "12:00" }, rates: { input: 2, output: 4 } }],
            },
        });

        // 峰内：1000 input + 500 output → (1000/1e6)*2 + (500/1e6)*4 = 0.004
        expect(usageUtils.calculateCost(model, 1000, 500, 0, new Date(2026, 8, 18, 10, 0))).toBeCloseTo(0.004, 12);
        // 峰外未命中 → 免费
        expect(usageUtils.calculateCost(model, 1000, 500, 0, new Date(2026, 8, 18, 15, 0))).toBe(0);
    });

    it("tidal: unset rate dimensions cost 0", () => {
        const model = buildModel({
            strategy: "tidal",
            price_config: { windows: [{ rates: { input: 2 } }] },
        });

        // 只设置 input：output / cache_read 维度不计费；
        // prompt 先扣除缓存命中（1000 - 300 = 700）→ (700/1e6)*2 = 0.0014
        expect(usageUtils.calculateCost(model, 1000, 500, 300, new Date(2026, 8, 18, 10, 0))).toBeCloseTo(0.0014, 12);
    });

    it("tidal: defaults to the current time when at is omitted", () => {
        const model = buildModel({
            strategy: "tidal",
            price_config: { windows: [{ rates: { input: 2 } }] },
        });

        // 恒命中窗口：at 缺省取当前时间，按 2 计
        expect(usageUtils.calculateCost(model, 1000, 0, 0)).toBeCloseTo(0.002, 12);
    });
});
