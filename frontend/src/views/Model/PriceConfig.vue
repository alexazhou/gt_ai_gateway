<template>
    <a-collapse
        v-if="mode === 'edit'"
        :active-key="activeKey"
        :bordered="false"
        class="price-settings"
        @change="handleCollapseChange"
    >
        <a-collapse-panel key="billing">
            <template #header>
                <span v-if="isExpanded">价格设置</span>
                <div v-else class="price-display">
                    <template v-if="strategy === 'tidal'">
                        <a-tag color="geekblue">潮汐计价 · {{ windows.length }} 时段</a-tag>
                    </template>
                    <template v-else>
                        <a-tag>固定计价</a-tag>
                        <span class="price-item" title="输入价格">
                            <ArrowUpOutlined class="price-icon input" />
                            <template v-if="flatRates.input != null">¥{{ flatRates.input.toFixed(6) }}</template>
                            <span v-else class="unset-price">-</span>
                        </span>
                        <span class="price-divider">/</span>
                        <span class="price-item" title="输出价格">
                            <ArrowDownOutlined class="price-icon output" />
                            <template v-if="flatRates.output != null">¥{{ flatRates.output.toFixed(6) }}</template>
                            <span v-else class="unset-price">-</span>
                        </span>
                        <span class="price-divider">/</span>
                        <span class="price-item" title="缓存读取价格">
                            <ArrowUpOutlined class="price-icon cache-read" />
                            <template v-if="flatRates.cache_read != null">¥{{ flatRates.cache_read.toFixed(6) }}</template>
                            <span v-else class="unset-price">-</span>
                        </span>
                    </template>
                </div>
            </template>
            <div class="settings-row">
                <label class="settings-label">
                    计价策略
                    <a-tooltip title="固定计价：任意时刻同一费率；潮汐计价：按时段差异化收费（按请求发起时刻整单计价，未命中时段免费）">
                        <InfoCircleOutlined class="field-help-icon" />
                    </a-tooltip>
                </label>
                <a-radio-group
                    :value="strategy"
                    button-style="solid"
                    @change="handleStrategyChange($event.target.value)"
                >
                    <a-radio-button value="flat">固定计价</a-radio-button>
                    <a-radio-button value="tidal">潮汐计价</a-radio-button>
                </a-radio-group>
            </div>
            <template v-if="strategy === 'flat'">
                <div class="settings-row">
                    <label class="settings-label">
                        输入价格
                        <a-tooltip title="输入 token 的计费价格（元/百万 tokens），清除或留空表示不收费">
                            <InfoCircleOutlined class="field-help-icon" />
                        </a-tooltip>
                    </label>
                    <div class="price-input-wrap">
                        <a-input-number
                            :value="flatRates.input"
                            placeholder="请输入输入价格"
                            :min="0"
                            :precision="6"
                            :controls="false"
                            style="width: 100%"
                            @update:value="updateFlatRate('input', $event)"
                        />
                        <button
                            v-if="flatRates.input != null"
                            class="clear-price-inner-btn"
                            type="button"
                            title="清除价格"
                            @click="clearFlatRate('input')"
                        >
                            <CloseOutlined />
                        </button>
                    </div>
                </div>
                <div class="settings-row">
                    <label class="settings-label">
                        输出价格
                        <a-tooltip title="输出 token 的计费价格（元/百万 tokens），清除或留空表示不收费">
                            <InfoCircleOutlined class="field-help-icon" />
                        </a-tooltip>
                    </label>
                    <div class="price-input-wrap">
                        <a-input-number
                            :value="flatRates.output"
                            placeholder="请输入输出价格"
                            :min="0"
                            :precision="6"
                            :controls="false"
                            style="width: 100%"
                            @update:value="updateFlatRate('output', $event)"
                        />
                        <button
                            v-if="flatRates.output != null"
                            class="clear-price-inner-btn"
                            type="button"
                            title="清除价格"
                            @click="clearFlatRate('output')"
                        >
                            <CloseOutlined />
                        </button>
                    </div>
                </div>
                <div class="settings-row">
                    <label class="settings-label">
                        缓存读取价格
                        <a-tooltip title="缓存命中时读取 token 的计费价格（元/百万 tokens），清除或留空表示不收费">
                            <InfoCircleOutlined class="field-help-icon" />
                        </a-tooltip>
                    </label>
                    <div class="price-input-wrap">
                        <a-input-number
                            :value="flatRates.cache_read"
                            placeholder="请输入缓存读取价格"
                            :min="0"
                            :precision="6"
                            :controls="false"
                            style="width: 100%"
                            @update:value="updateFlatRate('cache_read', $event)"
                        />
                        <button
                            v-if="flatRates.cache_read != null"
                            class="clear-price-inner-btn"
                            type="button"
                            title="清除价格"
                            @click="clearFlatRate('cache_read')"
                        >
                            <CloseOutlined />
                        </button>
                    </div>
                </div>
            </template>
            <TidalWindowConfig
                v-else
                ref="tidalWindowRef"
                :windows="windows"
                @update:windows="emitWindows"
            />
        </a-collapse-panel>
    </a-collapse>

    <div v-else class="price-display">
        <template v-if="strategy === 'tidal'">
            <a-tooltip :title="windowsTooltip">
                <a-tag color="geekblue" class="tidal-tag">潮汐计价 · {{ windows.length }} 时段</a-tag>
            </a-tooltip>
        </template>
        <template v-else>
            <a-tag>固定计价</a-tag>
            <span class="price-item" title="输入价格">
                <ArrowUpOutlined class="price-icon input" />
                {{ formatPrice(flatRates.input) }}
            </span>
            <span class="price-divider">/</span>
            <span class="price-item" title="输出价格">
                <ArrowDownOutlined class="price-icon output" />
                {{ formatPrice(flatRates.output) }}
            </span>
            <span class="price-divider">/</span>
            <span class="price-item" title="缓存读取价格">
                <ArrowUpOutlined class="price-icon cache-read" />
                {{ formatPrice(flatRates.cache_read) }}
            </span>
        </template>
    </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import {
    ArrowDownOutlined,
    ArrowUpOutlined,
    CloseOutlined,
    InfoCircleOutlined,
} from '@ant-design/icons-vue';
import type {
    ModelPrices,
    PricingStrategy,
    RateCard,
    TidalWindow,
} from '@/types/model';
import { summarizeWindows } from '@/utils/tidalWindow';
import TidalWindowConfig from './TidalWindowConfig.vue';

const props = defineProps<{
    mode: 'edit' | 'view';
    prices: ModelPrices;
}>();

const emit = defineEmits<{
    'update:prices': [prices: ModelPrices];
}>();

const activeKey = ref<string[]>([]);

const isExpanded = computed(() => activeKey.value.includes('billing'));

const tidalWindowRef = ref<InstanceType<typeof TidalWindowConfig>>();

// 收起价格设置前：编辑中的潮汐时段须先保存（名称必填），未通过则保持展开并提示
function handleCollapseChange(keys: string | string[]) {
    const next = Array.isArray(keys) ? keys : [keys];
    if (isExpanded.value && !next.includes('billing')) {
        if (tidalWindowRef.value && !tidalWindowRef.value.trySaveEditing()) {
            return;
        }
    }
    activeKey.value = next;
}

const strategy = computed<PricingStrategy>(() => props.prices.strategy ?? 'flat');

const flatRates = computed<RateCard>(() => (
    strategy.value === 'flat' && props.prices.price_config && !('windows' in props.prices.price_config)
        ? props.prices.price_config
        : {}
));

const windows = computed<TidalWindow[]>(() => (
    strategy.value === 'tidal' && props.prices.price_config && 'windows' in props.prices.price_config
        ? props.prices.price_config.windows ?? []
        : []
));

function emitFlat(priceConfig: RateCard) {
    emit('update:prices', { strategy: 'flat', price_config: priceConfig });
}

function emitWindows(nextWindows: TidalWindow[]) {
    emit('update:prices', { strategy: 'tidal', price_config: { windows: nextWindows } });
}

function handleStrategyChange(next: PricingStrategy) {
    if (next === strategy.value) {
        return;
    }
    // 切换时保留同形状的已有配置；无配置则初始化（潮汐给一条空时段）
    if (next === 'tidal') {
        const current = props.prices.price_config;
        const nextWindows = current && 'windows' in current && current.windows?.length
            ? current.windows
            : [{ rates: {} }];
        emitWindows(nextWindows);
        return;
    }
    emitFlat(flatRates.value);
}

function updateFlatRate(key: keyof RateCard, value: number | null) {
    emitFlat({ ...flatRates.value, [key]: value ?? undefined });
}


function clearFlatRate(key: keyof RateCard) {
    emitFlat({ ...flatRates.value, [key]: undefined });
}

function formatPrice(value?: number): string {
    if (value === undefined || value === null) {
        return '-';
    }
    return `¥${value.toFixed(6)}`;
}

const windowsTooltip = computed(() => summarizeWindows(windows.value));
</script>

<style scoped>
.price-settings {
    margin-top: 0;
    background: transparent;
    border: none;
}

.price-settings :deep(.ant-collapse-item) {
    border: 1px solid var(--border-color, #d9d9d9) !important;
    border-radius: 6px !important;
}

.price-settings :deep(.ant-collapse-header) {
    padding: 8px 16px;
    font-size: 13px;
}

.price-settings :deep(.ant-collapse-content-box) {
    padding: 0 16px 12px;
}

.settings-row {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
}

.settings-row:last-child {
    margin-bottom: 0;
}

.settings-label {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    width: 100px;
    font-size: 14px;
    color: var(--text-primary);
}

.price-input-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
}

.price-input-wrap :deep(.ant-input-number-input) {
    padding-right: 28px;
}

.clear-price-inner-btn {
    position: absolute;
    right: 2px;
    top: 50%;
    transform: translateY(-50%);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: none;
    font-size: 10px;
    color: rgba(0, 0, 0, 0.25);
    background: transparent;
    cursor: pointer;
}

.clear-price-inner-btn:hover {
    color: var(--error-color, #ff4d4f);
}

.clear-price-inner-btn:focus {
    outline: none;
}

.field-help-icon {
    margin-left: 4px;
    color: var(--text-secondary);
    font-size: 13px;
}

.price-display {
    display: flex;
    align-items: center;
}

.price-item {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.unset-price {
    color: var(--text-secondary, #999);
}

.price-icon {
    font-size: 14px;
}

.price-icon.input {
    color: var(--accent-primary);
}

.price-icon.output {
    color: #52c41a;
}

.price-icon.cache-read {
    color: #722ed1;
}

.price-divider {
    margin: 0 8px;
    color: var(--token-divider);
}

.tidal-tag {
    cursor: default;
}

.tidal-tag :deep(.ant-tooltip) {
    white-space: pre-line;
}
</style>
