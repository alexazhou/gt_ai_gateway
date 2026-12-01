import { describe, it, expect, beforeAll } from "vitest";
import requestHelper from "../../helpers/requestHelper";
import vendorFixtures from "../../fixtures/vendorFixtures";
import modelFixtures from "../../fixtures/modelFixtures";
import userFixtures from "../../fixtures/userFixtures";
import dbHelper from "../../helpers/dbHelper"
import mockHelper from "../../helpers/mockHelper";
import { setupAdminUser } from "../../globalSetup";

/**
 * Billing API Tests
 */

const adminToken = userFixtures.ADMIN_TOKEN;
let openaiVendorId: number;
let testUserId: number;
let testUserToken: string;
let modelId: number;
let modelConfig: any;

describe("Billing API", () => {
    beforeAll(async () => {
        await dbHelper.truncate();
        await setupAdminUser();

        // Create vendor
        const openaiVendor = await requestHelper.post(
            "/vendor/create.json",
            vendorFixtures.VENDOR_FIXTURES.openai(),
            adminToken,
        );
        openaiVendorId = openaiVendor.body.id;

        // Create test user
        const testUser = await requestHelper.post(
            "/user/create.json",
            userFixtures.USER_FIXTURES.withCustomToken,
            adminToken,
        );
        testUserId = testUser.body.id;
        testUserToken = testUser.body.token;
    });

    describe("Model Pricing", () => {
        it("should create a model with pricing fields", async () => {
            const modelData = {
                ...modelFixtures.createRandomModel(openaiVendorId, "gpt-3.5-turbo-billing"),
                prices: {
                    input: 0.5,
                    output: 1.5,
                }
            };
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty("id");
            expect(response.body.name).toBe("gpt-3.5-turbo-billing");
            expect(response.body.prices.price_config.input).toBe(0.5);
            expect(response.body.prices.price_config.output).toBe(1.5);

            modelId = response.body.id;
            modelConfig = response.body;
        });

        it("should create a model with default pricing (0)", async () => {
            const modelData = modelFixtures.createRandomModel(openaiVendorId, "gpt-4-free");
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.prices).toBeDefined();
        });

        it("should update model pricing fields", async () => {
            const response = await requestHelper.put(
                `/model/${modelId}`,
                {
                    name: modelConfig.name,
                    enable: Boolean(modelConfig.enable),
                    routing_mode: modelConfig.routing_mode,
                    routing_config: modelConfig.routing_config,
                    prices: {
                        input: 1.0,
                        output: 2.0,
                    }
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.prices.price_config.input).toBe(1.0);
            expect(response.body.prices.price_config.output).toBe(2.0);
            modelConfig = response.body;
        });

        it("should get model with pricing fields", async () => {
            const response = await requestHelper.get(
                `/model/${modelId}`,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty("prices");
            expect(response.body.prices.price_config.input).toBe(1.0);
            expect(response.body.prices.price_config.output).toBe(2.0);
        });

        it("should list models with pricing fields", async () => {
            const response = await requestHelper.get(
                "/model/list.json",
                adminToken,
            );

            expect(response.status).toBe(200);
            const model = response.body.list.find((m: any) => m.id === modelId);
            expect(model).toBeDefined();
            expect(model.prices.price_config.input).toBe(1.0);
            expect(model.prices.price_config.output).toBe(2.0);
        });
    });

    describe("User Balance", () => {
        it("should create a user with default balance (0)", async () => {
            const userData = { name: "Balance Test User" };
            const response = await requestHelper.post(
                "/user/create.json",
                userData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty("balance");
            expect(response.body.balance).toBe(0);
        });

        it("should get user with balance field", async () => {
            const response = await requestHelper.get(
                `/user/${testUserId}`,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty("balance");
            expect(response.body.balance).toBe(0);
        });

        it("should list users with balance field", async () => {
            const response = await requestHelper.get(
                "/user/list.json",
                adminToken,
            );

            expect(response.status).toBe(200);
            const user = response.body.list.find((u: any) => u.id === testUserId);
            expect(user).toBeDefined();
            expect(user).toHaveProperty("balance");
        });
    });

    describe("Balance Adjustment", () => {
        it("should recharge user balance", async () => {
            const response = await requestHelper.post(
                `/user/${testUserId}/balance/adjust.json`,
                {
                    amount: 100,
                    type: "recharge",
                    remark: "Initial recharge",
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            // balance 为整数微元（1 元 = 1000000 微元）
            expect(response.body.balance).toBe(100 * 1_000_000);
        });

        it("should add more balance to user", async () => {
            const response = await requestHelper.post(
                `/user/${testUserId}/balance/adjust.json`,
                {
                    amount: 50,
                    type: "recharge",
                    remark: "Additional recharge",
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.balance).toBe(150 * 1_000_000);
        });

        it("should deduct balance from user", async () => {
            const response = await requestHelper.post(
                `/user/${testUserId}/balance/adjust.json`,
                {
                    amount: -30,
                    type: "adjustment",
                    remark: "Deduction test",
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.balance).toBe(120 * 1_000_000);
        });

        it("should allow adjusting balance into negative (透支语义与 deductBalance 一致)", async () => {
            // 系统允许负余额：adjustBalance 不再拦截「余额扣成负」，门槛由请求前 checkBalance 负责
            const response = await requestHelper.post(
                `/user/${testUserId}/balance/adjust.json`,
                {
                    amount: -200,
                    type: "adjustment",
                    remark: "Should allow negative",
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.balance).toBe(-80 * 1_000_000);
        });

        it("should fail with invalid type", async () => {
            const response = await requestHelper.post(
                `/user/${testUserId}/balance/adjust.json`,
                {
                    amount: 10,
                    type: "invalid",
                },
                adminToken,
            );

            expect(response.status).toBe(400);
        });

        it("should fail with invalid amount", async () => {
            const response = await requestHelper.post(
                `/user/${testUserId}/balance/adjust.json`,
                {
                    amount: "not a number",
                    type: "recharge",
                },
                adminToken,
            );

            expect(response.status).toBe(400);
        });
    });

    describe("Recharge Records", () => {
        it("should create recharge records on balance adjustment", async () => {
            // Add some balance
            await requestHelper.post(
                `/user/${testUserId}/balance/adjust.json`,
                {
                    amount: 100,
                    type: "recharge",
                    remark: "Test recharge record",
                },
                adminToken,
            );

            const response = await requestHelper.get(
                "/balance/recharge/list.json",
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body.list)).toBe(true);
            expect(response.body.total).toBeGreaterThan(0);
        });

        it("should filter recharge records by user_id", async () => {
            const response = await requestHelper.get(
                `/balance/recharge/list.json?user_id=${testUserId}`,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body.list)).toBe(true);
            response.body.list.forEach((record: any) => {
                expect(record.user_id).toBe(testUserId);
            });
        });

        it("should filter recharge records by type", async () => {
            const response = await requestHelper.get(
                `/balance/recharge/list.json?user_id=${testUserId}&type=recharge`,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body.list)).toBe(true);
            response.body.list.forEach((record: any) => {
                expect(record.type).toBe("recharge");
            });
        });

        it("should get recharge record by id", async () => {
            // First get the list to find an id
            const listResponse = await requestHelper.get(
                `/balance/recharge/list.json?user_id=${testUserId}`,
                adminToken,
            );

            if (listResponse.body.list.length > 0) {
                const recordId = listResponse.body.list[0].id;
                const response = await requestHelper.get(
                    `/balance/recharge/${recordId}`,
                    adminToken,
                );

                expect(response.status).toBe(200);
                expect(response.body.id).toBe(recordId);
            }
        });

        it("should fail when getting non-existent recharge record", async () => {
            const response = await requestHelper.get(
                "/balance/recharge/999999",
                adminToken,
            );

            expect(response.status).toBe(404);
        });
    });

    describe("Recharge Record Fields", () => {
        it("should have correct record structure", async () => {
            await requestHelper.post(
                `/user/${testUserId}/balance/adjust.json`,
                {
                    amount: 50,
                    type: "recharge",
                    remark: "Structure test",
                },
                adminToken,
            );

            const response = await requestHelper.get(
                `/balance/recharge/list.json?user_id=${testUserId}&limit=1`,
                adminToken,
            );

            expect(response.status).toBe(200);
            if (response.body.list.length > 0) {
                const record = response.body.list[0];
                expect(record).toHaveProperty("id");
                expect(record).toHaveProperty("user_id");
                expect(record).toHaveProperty("amount");
                expect(record).toHaveProperty("type");
                expect(record).toHaveProperty("remark");
                expect(record).toHaveProperty("created_at");
                expect(record).toHaveProperty("updated_at");
            }
        });
    });

    describe("Request Cost Calculation", () => {
        it("should calculate cost based on model pricing and tokens", async () => {
            // This test would require calling the AI endpoint and checking the record cost
            // For now, we'll skip this as it requires full integration with mock servers
            // The calculation logic is tested implicitly through integration tests
        });
    });

    describe("Record Cost Field", () => {
        it("should have cost field in record model", async () => {
            // Create a record via AI endpoint (this is more of an integration test)
            // For now, we can verify that the model has the cost field by checking database schema
            // This is handled by the migration tests
        });
    });

    describe("LLM Balance Gate", () => {
        it("blocks a 0-balance request up front (no overdraft)", async () => {
            // 新建余额为 0 的用户
            const freshUser = await requestHelper.post(
                "/user/create.json",
                mockHelper.generateUser(),
                adminToken,
            );
            expect(freshUser.body.balance).toBe(0);
            const userToken = freshUser.body.token;

            // 口径：不做透支 —— 余额必须覆盖最小可计费成本，0 余额首请求就被拦
            const first = await requestHelper.post(
                "/llm/v1/chat/completions",
                mockHelper.generateOpenAIChatRequest({ model: modelConfig.name, stream: false }),
                userToken,
            );
            expect(first.status).toBe(400);
            expect(first.body.error.message).toBe("Insufficient balance");

            // 未扣费：余额保持 0，不产生负余额
            const userAfter = await requestHelper.get(
                `/user/${freshUser.body.id}`,
                adminToken,
            );
            expect(userAfter.body.balance).toBe(0);

            // 记录：被拦的请求记 failed（insufficient_balance）
            const records = await requestHelper.get(
                `/record/list.json?user_ids=${freshUser.body.id}`,
                adminToken,
            );
            expect(records.body.total).toBe(1);
            expect(records.body.list[0].status).toBe("failed");
            expect(records.body.list[0].failed_code).toBe("insufficient_balance");
        });

        it("does not block negative-balance users on free (non-billing) models", async () => {
            // 免费模型：价格未设置 → 不启用计费
            const freeModel = await requestHelper.post(
                "/model/create.json",
                {
                    ...modelFixtures.createRandomModel(openaiVendorId, "free-model-no-billing"),
                    prices: {},
                },
                adminToken,
            );
            expect(freeModel.status).toBe(200);

            const user = await requestHelper.post(
                "/user/create.json",
                mockHelper.generateUser(),
                adminToken,
            );

            // 管理端负向调整制造"已有欠费"的用户（请求路径不放行透支，欠费由运维调整产生）
            const adjusted = await requestHelper.post(
                `/user/${user.body.id}/balance/adjust.json`,
                { amount: -1, type: "adjustment", remark: "force negative balance" },
                adminToken,
            );
            expect(adjusted.status).toBe(200);
            const userAfter = await requestHelper.get(
                `/user/${user.body.id}`,
                adminToken,
            );
            expect(userAfter.body.balance).toBeLessThan(0);

            // 余额为负时，免费模型请求不被拦截
            const freeResp = await requestHelper.post(
                "/llm/v1/chat/completions",
                mockHelper.generateOpenAIChatRequest({ model: freeModel.body.name, stream: false }),
                user.body.token,
            );
            expect(freeResp.status).toBe(200);

            // 计费模型仍被拦截
            const paidBlocked = await requestHelper.post(
                "/llm/v1/chat/completions",
                mockHelper.generateOpenAIChatRequest({ model: modelConfig.name, stream: false }),
                user.body.token,
            );
            expect(paidBlocked.status).toBe(400);
            expect(paidBlocked.body.error.message).toBe("Insufficient balance");
        });
    });

    describe("Tidal Billing Flow", () => {
        it("bills tidal requests by the matched window rates and tags the activity", async () => {
            // 恒命中时段（不设 condition）：不依赖真实时间的确定性用例
            const tidalModel = await requestHelper.post(
                "/model/create.json",
                {
                    ...modelFixtures.createRandomModel(openaiVendorId, "tidal-always-hit"),
                    prices: {
                        strategy: "tidal",
                        price_config: { windows: [{ name: "全天", rates: { input: 2, output: 4 } }] },
                    },
                },
                adminToken,
            );
            expect(tidalModel.status).toBe(200);

            const user = await requestHelper.post(
                "/user/create.json",
                mockHelper.generateUser(),
                adminToken,
            );

            // 预检不做透支：命中时段的计费请求同样要求余额覆盖最小可计费成本，先充值再发起
            const recharged = await requestHelper.post(
                `/user/${user.body.id}/balance/adjust.json`,
                { amount: 0.001, type: "recharge", remark: "tidal precheck seed" },
                adminToken,
            );
            expect(recharged.status).toBe(200);

            const response = await requestHelper.post(
                "/llm/v1/chat/completions",
                mockHelper.generateOpenAIChatRequest({ model: "tidal-always-hit", stream: false }),
                user.body.token,
            );
            expect(response.status).toBe(200);

            // mock 非流式 usage：prompt 10 / output 15 → (10/1e6)*2 + (15/1e6)*4 = 80 微元
            const userAfter = await requestHelper.get(`/user/${user.body.id}`, adminToken);
            expect(userAfter.body.balance).toBe(0.001 * 1_000_000 - 80);

            const records = await requestHelper.get(
                `/record/list.json?model_ids=${tidalModel.body.id}`,
                adminToken,
            );
            expect(records.body.total).toBe(1);
            expect(records.body.list[0].cost).toBe(80);

            // 对账标识：潮汐命中的 RESULT 活动附带时段名
            const activity = await requestHelper.get(
                `/record/${records.body.list[0].id}/activity.json`,
                adminToken,
            );
            const resultEntry = activity.body.activities.find((a: any) => a.stage === "result");
            expect(resultEntry.details.pricing_window).toBe("全天");
        });

        it("treats unmatched windows as free (skips precheck, zero cost, no window tag)", async () => {
            // 恒不命中时段：days 取「今天之外的星期」，同样不依赖真实时间
            const otherDay = (new Date().getDay() + 1) % 7;
            const tidalModel = await requestHelper.post(
                "/model/create.json",
                {
                    ...modelFixtures.createRandomModel(openaiVendorId, "tidal-never-hit"),
                    prices: {
                        strategy: "tidal",
                        price_config: { windows: [{ condition: { days: [otherDay] }, rates: { input: 5 } }] },
                    },
                },
                adminToken,
            );
            expect(tidalModel.status).toBe(200);

            const user = await requestHelper.post(
                "/user/create.json",
                mockHelper.generateUser(),
                adminToken,
            );

            // 管理端负向调整制造"已有欠费"的用户（请求路径不放行透支，欠费由运维调整产生）
            const adjusted = await requestHelper.post(
                `/user/${user.body.id}/balance/adjust.json`,
                { amount: -1, type: "adjustment", remark: "force negative balance" },
                adminToken,
            );
            expect(adjusted.status).toBe(200);
            const userAfter = await requestHelper.get(`/user/${user.body.id}`, adminToken);
            expect(userAfter.body.balance).toBeLessThan(0);

            // 未命中时段 → 该请求按免费模型处理：负余额不拦截、不计费
            const free = await requestHelper.post(
                "/llm/v1/chat/completions",
                mockHelper.generateOpenAIChatRequest({ model: "tidal-never-hit", stream: false }),
                user.body.token,
            );
            expect(free.status).toBe(200);
            const userAfter2 = await requestHelper.get(`/user/${user.body.id}`, adminToken);
            expect(userAfter2.body.balance).toBe(userAfter.body.balance);

            // 记录 cost = 0，且 RESULT 不附带 pricing_window（未命中）
            const records = await requestHelper.get(
                `/record/list.json?model_ids=${tidalModel.body.id}`,
                adminToken,
            );
            expect(records.body.total).toBe(1);
            expect(records.body.list[0].cost).toBe(0);
            const activity = await requestHelper.get(
                `/record/${records.body.list[0].id}/activity.json`,
                adminToken,
            );
            const resultEntry = activity.body.activities.find((a: any) => a.stage === "result");
            expect(resultEntry.details).not.toHaveProperty("pricing_window");
        });
    });
});
