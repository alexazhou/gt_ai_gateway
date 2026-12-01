import { describe, it, expect, beforeAll } from "vitest";
import requestHelper from "../../helpers/requestHelper";
import vendorFixtures from "../../fixtures/vendorFixtures";
import modelFixtures from "../../fixtures/modelFixtures";
import dbHelper from "../../helpers/dbHelper"
import { setupAdminUser } from "../../globalSetup";
import userFixtures from "../../fixtures/userFixtures";

/**
 * Model Endpoint Positive Tests
 */

const adminToken = userFixtures.ADMIN_TOKEN;
let openaiVendorId: number;
let anthropicVendorId: number;
let createdModelId: number;


function toModelRequest(model: any) {
    return {
        name: model.name,
        enable: Boolean(model.enable),
        prices: model.prices ?? {},
        routing_mode: model.routing_mode,
        routing_config: model.routing_config,
    };
}


function withSingleUpstream(model: any, vendorId: number, vendorModelId?: number) {
    return {
        ...toModelRequest(model),
        routing_mode: "single",
        routing_config: {
            upstreams: [{
                vendor_id: vendorId,
                ...(vendorModelId ? { vendor_model_id: vendorModelId } : {}),
                enabled: true,
            }],
        },
    };
}


describe("Model API (Positive)", () => {
    beforeAll(async () => {
        await dbHelper.truncate();
        await setupAdminUser();

        // Create vendors for model tests (admin user already created)
        const openaiVendor = await requestHelper.post(
            "/vendor/create.json",
            vendorFixtures.VENDOR_FIXTURES.openai(),
            adminToken,
        );
        openaiVendorId = openaiVendor.body.id;

        const anthropicVendor = await requestHelper.post(
            "/vendor/create.json",
            vendorFixtures.VENDOR_FIXTURES.anthropic(),
            adminToken,
        );
        anthropicVendorId = anthropicVendor.body.id;
    });

    describe("POST /model/create.json", () => {
        it("should create a model linked to OpenAI vendor", async () => {
            const modelData = modelFixtures.createRandomModel(
                openaiVendorId,
                "gpt-3.5-turbo",
            );
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty("id");
            expect(response.body.name).toBe("gpt-3.5-turbo");
            expect(response.body.routing_config.upstreams[0].vendor_id).toBe(openaiVendorId);
            expect(response.body).not.toHaveProperty("vendor_id");
            expect(response.body).not.toHaveProperty("vendor_model_id");
            expect(response.body).toHaveProperty("created_at");
            expect(response.body).toHaveProperty("updated_at");
            expect(response.body).toHaveProperty("enable");
            expect(response.body.enable).toBeTruthy();

            createdModelId = response.body.id;
        });

        it("should create a model linked to Anthropic vendor", async () => {
            const modelData = modelFixtures.createRandomModel(
                anthropicVendorId,
                "claude-3-haiku-20240307",
            );
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.name).toBe("claude-3-haiku-20240307");
            expect(response.body.routing_config.upstreams[0].vendor_id).toBe(anthropicVendorId);
        });

        it("should create a random model", async () => {
            const modelData = modelFixtures.createRandomModel(openaiVendorId);
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.routing_config.upstreams[0].vendor_id).toBe(openaiVendorId);
            expect(response.body.name).toBeTruthy();
        });
    });

    describe("GET /model/list.json", () => {
        it("should return a list of models", async () => {
            const response = await requestHelper.get(
                "/model/list.json",
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body.list)).toBe(true);
            expect(response.body.total).toBeGreaterThan(0);
        });

        it("should return models with correct structure", async () => {
            const response = await requestHelper.get(
                "/model/list.json",
                adminToken,
            );
            const model = response.body.list[0];

            expect(model).toHaveProperty("id");
            expect(model).toHaveProperty("name");
            expect(model).not.toHaveProperty("vendor_id");
            expect(model).not.toHaveProperty("vendor_model_id");
            expect(model).toHaveProperty("routing_config");
            expect(model).toHaveProperty("created_at");
            expect(model).toHaveProperty("updated_at");
            expect(model).toHaveProperty("enable");
        });

        it("should include models from different vendors", async () => {
            const response = await requestHelper.get(
                "/model/list.json",
                adminToken,
            );

            const vendorIds = response.body.list.flatMap((model: any) => (
                model.routing_config.upstreams.map((upstream: any) => upstream.vendor_id)
            ));
            expect(vendorIds).toContain(openaiVendorId);
            expect(vendorIds).toContain(anthropicVendorId);
        });

        it("should filter models by routing upstream vendor", async () => {
            const response = await requestHelper.get(
                `/model/list.json?vendor_id=${anthropicVendorId}`,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.list.length).toBeGreaterThan(0);
            expect(response.body.list.every((model: any) => (
                model.routing_config.upstreams.some((upstream: any) => (
                    upstream.vendor_id === anthropicVendorId
                ))
            ))).toBe(true);
        });
    });

    describe("Model Enable/Disable", () => {
        let disabledModelId: number;
        let enabledModelId: number;

        it("should create a disabled model", async () => {
            const modelData = modelFixtures.createRandomModel(openaiVendorId);
            modelData.enable = false;
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.enable).toBeFalsy();
            disabledModelId = response.body.id;
        });

        it("should find disabled model in list", async () => {
            const response = await requestHelper.get(
                "/model/list.json",
                adminToken,
            );
            const disabledModel = response.body.list.find((m: any) => m.id === disabledModelId);
            expect(disabledModel).toBeDefined();
            expect(disabledModel.enable).toBeFalsy();
        });

        it("should create an enabled model by default", async () => {
            const modelData = modelFixtures.createRandomModel(openaiVendorId);
            // 不传 enable 字段
            const { enable: _, ...dataWithoutEnable } = modelData;
            const response = await requestHelper.post(
                "/model/create.json",
                dataWithoutEnable,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.enable).toBeTruthy();
            enabledModelId = response.body.id;
        });

        it("should create an explicitly enabled model", async () => {
            const modelData = modelFixtures.createRandomModel(openaiVendorId);
            modelData.enable = true;
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.enable).toBeTruthy();
        });
    });

    describe("PUT /model/:id", () => {
        let modelToUpdate: any;

        beforeAll(async () => {
            const modelData = modelFixtures.createRandomModel(openaiVendorId, "model-to-update");
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );
            modelToUpdate = response.body;
        });

        it("should update model name", async () => {
            const response = await requestHelper.put(
                `/model/${modelToUpdate.id}`,
                {
                    ...toModelRequest(modelToUpdate),
                    name: "updated-gpt-3.5",
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.name).toBe("updated-gpt-3.5");
            expect(response.body.routing_config).toEqual(modelToUpdate.routing_config);
            modelToUpdate = response.body;
        });

        it("should update model upstream vendor", async () => {
            const response = await requestHelper.put(
                `/model/${modelToUpdate.id}`,
                withSingleUpstream(modelToUpdate, anthropicVendorId),
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.routing_config.upstreams[0].vendor_id).toBe(anthropicVendorId);
            modelToUpdate = response.body;
        });

        it("should update model enable to false", async () => {
            const response = await requestHelper.put(
                `/model/${modelToUpdate.id}`,
                {
                    ...toModelRequest(modelToUpdate),
                    enable: false,
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.enable).toBeFalsy();
            modelToUpdate = response.body;
        });

        it("should update model enable to true", async () => {
            const response = await requestHelper.put(
                `/model/${modelToUpdate.id}`,
                {
                    ...toModelRequest(modelToUpdate),
                    enable: true,
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.enable).toBeTruthy();
            modelToUpdate = response.body;
        });

        it("should update multiple fields at once", async () => {
            const modelData = modelFixtures.createRandomModel(openaiVendorId, "multi-field-model");
            const createResponse = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );
            const modelId = createResponse.body.id;

            const response = await requestHelper.put(
                `/model/${modelId}`,
                {
                    ...withSingleUpstream(createResponse.body, anthropicVendorId),
                    name: "multi-field-updated",
                    enable: false,
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.name).toBe("multi-field-updated");
            expect(response.body.routing_config.upstreams[0].vendor_id).toBe(anthropicVendorId);
            expect(response.body.enable).toBeFalsy();
        });

        it("should preserve fields included in the full update", async () => {
            const modelData = modelFixtures.createRandomModel(openaiVendorId, "preserve-fields-model");
            const createResponse = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );
            const modelId = createResponse.body.id;
            const originalName = createResponse.body.name;

            const response = await requestHelper.put(
                `/model/${modelId}`,
                withSingleUpstream(createResponse.body, anthropicVendorId),
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.name).toBe(originalName);
            expect(response.body.routing_config.upstreams[0].vendor_id).toBe(anthropicVendorId);
        });
    });

    describe("Duplicate Model Name Detection", () => {
        let enabledModel1: any;
        let disabledModel1: any;

        beforeAll(async () => {
            const enabled1 = await requestHelper.post(
                "/model/create.json",
                modelFixtures.createRandomModel(openaiVendorId, "duplicate-test-1"),
                adminToken,
            );
            enabledModel1 = enabled1.body;

            const disabled1 = await requestHelper.post(
                "/model/create.json",
                {
                    ...modelFixtures.createRandomModel(openaiVendorId, "duplicate-test-2"),
                    enable: false,
                },
                adminToken,
            );
            disabledModel1 = disabled1.body;
        });

        it("should return error when editing model to an existing name (regardless of enable)", async () => {
            const response = await requestHelper.put(
                `/model/${disabledModel1.id}`,
                {
                    ...toModelRequest(disabledModel1),
                    name: enabledModel1.name,
                    enable: false,
                },
                adminToken,
            );

            expect(response.status).toBe(409);
            expect(response.body.error).toContain("already exists");
        });

        it("should return error when creating a model with an existing name (regardless of enable)", async () => {
            const response = await requestHelper.post(
                "/model/create.json",
                {
                    ...modelFixtures.createRandomModel(openaiVendorId, enabledModel1.name),
                    enable: false,
                },
                adminToken,
            );

            expect(response.status).toBe(409);
            expect(response.body.error).toContain("already exists");
        });

        it("should succeed when creating a model with a unique name while disabled", async () => {
            const response = await requestHelper.post(
                "/model/create.json",
                {
                    ...modelFixtures.createRandomModel(openaiVendorId, "unique-disabled-name"),
                    enable: false,
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.name).toBe("unique-disabled-name");
            expect(response.body.enable).toBeFalsy();
        });
    });

    describe("routing config vendor_model_id", () => {
        let vendorModelId: number;

        beforeAll(async () => {
            // Add a vendor model to use as upstream reference
            const res = await requestHelper.post(
                `/vendor/${openaiVendorId}/model/add.json`,
                { model_id: "actual-upstream-model" },
                adminToken,
            );
            vendorModelId = res.body.id;
        });

        it("should omit vendor_model_id when not provided", async () => {
            const response = await requestHelper.post(
                "/model/create.json",
                modelFixtures.createRandomModel(openaiVendorId, "no-vendor-model"),
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.routing_config.upstreams[0]).not.toHaveProperty("vendor_model_id");
        });

        it("should create a model with vendor_model_id set", async () => {
            const response = await requestHelper.post(
                "/model/create.json",
                withSingleUpstream(
                    modelFixtures.createRandomModel(openaiVendorId, "model-with-vendor-model"),
                    openaiVendorId,
                    vendorModelId,
                ),
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.routing_config.upstreams[0].vendor_model_id).toBe(vendorModelId);
        });

        it("should update model to set vendor_model_id", async () => {
            const createRes = await requestHelper.post(
                "/model/create.json",
                modelFixtures.createRandomModel(openaiVendorId, "update-vendor-model-test"),
                adminToken,
            );
            const modelId = createRes.body.id;
            expect(createRes.body.routing_config.upstreams[0]).not.toHaveProperty("vendor_model_id");

            const response = await requestHelper.put(
                `/model/${modelId}`,
                withSingleUpstream(createRes.body, openaiVendorId, vendorModelId),
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.routing_config.upstreams[0].vendor_model_id).toBe(vendorModelId);
        });

        it("should update model to clear vendor_model_id", async () => {
            const createRes = await requestHelper.post(
                "/model/create.json",
                withSingleUpstream(
                    modelFixtures.createRandomModel(openaiVendorId, "clear-vendor-model-test"),
                    openaiVendorId,
                    vendorModelId,
                ),
                adminToken,
            );
            const modelId = createRes.body.id;

            const response = await requestHelper.put(
                `/model/${modelId}`,
                withSingleUpstream(createRes.body, openaiVendorId),
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.routing_config.upstreams[0]).not.toHaveProperty("vendor_model_id");
        });
    });

    describe("Tidal Pricing", () => {
        const tidalPrices = {
            strategy: "tidal",
            price_config: {
                windows: [
                    { name: "工作日峰时", condition: { days: [1, 2, 3, 4, 5], start: "09:00", end: "12:00" }, rates: { input: 1.5, output: 3, cache_read: 0.15 } },
                    { name: "夜谷", condition: { days: [1, 2, 3, 4, 5], start: "22:00", end: "24:00" }, rates: { input: 0.5, output: 1 } },
                    { name: "其余时段", rates: { input: 1, output: 2 } },
                ],
            },
        };

        it("should create a tidal model and echo the two-key structure", async () => {
            const modelData = {
                ...modelFixtures.createRandomModel(openaiVendorId, "tidal-pricing-model"),
                prices: tidalPrices,
            };
            const response = await requestHelper.post(
                "/model/create.json",
                modelData,
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.prices).toEqual(tidalPrices);
        });

        it("should read and list tidal models with windows preserved", async () => {
            const createResponse = await requestHelper.post(
                "/model/create.json",
                {
                    ...modelFixtures.createRandomModel(openaiVendorId, "tidal-read-model"),
                    prices: tidalPrices,
                },
                adminToken,
            );
            const modelId = createResponse.body.id;

            const detail = await requestHelper.get(`/model/${modelId}`, adminToken);
            expect(detail.status).toBe(200);
            expect(detail.body.prices).toEqual(tidalPrices);

            const list = await requestHelper.get("/model/list.json", adminToken);
            const listed = list.body.list.find((m: any) => m.id === modelId);
            expect(listed.prices).toEqual(tidalPrices);
        });

        it("should update a tidal model back to flat", async () => {
            const createResponse = await requestHelper.post(
                "/model/create.json",
                {
                    ...modelFixtures.createRandomModel(openaiVendorId, "tidal-to-flat"),
                    prices: tidalPrices,
                },
                adminToken,
            );
            const modelId = createResponse.body.id;

            const response = await requestHelper.put(
                `/model/${modelId}`,
                {
                    ...toModelRequest(createResponse.body),
                    prices: { strategy: "flat", price_config: { input: 1, output: 2 } },
                },
                adminToken,
            );

            expect(response.status).toBe(200);
            expect(response.body.prices).toEqual({ strategy: "flat", price_config: { input: 1, output: 2 } });
        });
    });

    describe("DELETE /model/:id", () => {
        it("should delete a model and allow its vendor to be deleted", async () => {
            const vendorResponse = await requestHelper.post(
                "/vendor/create.json",
                vendorFixtures.createRandomVendor({ name: "Model Deletion Vendor" }),
                adminToken,
            );
            const vendorId = vendorResponse.body.id;
            const modelResponse = await requestHelper.post(
                "/model/create.json",
                modelFixtures.createRandomModel(vendorId, "model-to-delete"),
                adminToken,
            );
            const modelId = modelResponse.body.id;

            const blockedVendorDelete = await requestHelper.del(`/vendor/${vendorId}`, adminToken);
            expect(blockedVendorDelete.status).toBe(400);

            const deleteResponse = await requestHelper.del(`/model/${modelId}`, adminToken);
            expect(deleteResponse.status).toBe(200);
            expect(deleteResponse.body).toEqual({ success: true });

            const getResponse = await requestHelper.get(`/model/${modelId}`, adminToken);
            expect(getResponse.status).toBe(404);

            const vendorDeleteResponse = await requestHelper.del(`/vendor/${vendorId}`, adminToken);
            expect(vendorDeleteResponse.status).toBe(200);
            expect(vendorDeleteResponse.body).toEqual({ success: true });
        });
    });
});
