<template>
    <div class="tidal-window-config">
        <div class="settings-row tidal-hint">
            <label class="settings-label">
                时段列表
                <a-tooltip title="按顺序匹配请求发起时刻，首个命中的时段费率生效（顺序即优先级）；未命中任何时段 = 免费；时段内未设置的费率维度不计费；需要兜底价时在末尾添加一条不设条件的时段">
                    <InfoCircleOutlined class="field-help-icon" />
                </a-tooltip>
            </label>
            <span class="tidal-hint-text">时段按服务器本地时间解释，不允许跨午夜（跨夜定价拆为两条）</span>
        </div>

        <template v-for="(window, index) in windows" :key="index">
            <!-- 查看态：单行摘要，点击进入编辑 -->
            <div v-if="editingIndex !== index" class="window-card window-view-card">
                <div class="window-view-summary" @click="startEdit(index)">
                    <span class="window-view-name" :class="{ 'is-unnamed': !window.name }">
                        {{ window.name || '未命名' }}
                    </span>
                    <span class="window-view-sep">·</span>
                    <span class="window-view-text">
                        {{ formatWindowDays(window.condition) }} {{ formatWindowRange(window.condition) }}
                    </span>
                    <span class="window-view-sep">·</span>
                    <span class="window-view-text">{{ formatWindowRates(window.rates) }}</span>
                </div>
                <div class="window-actions">
                    <a-tooltip title="编辑">
                        <a-button
                            type="text"
                            size="small"
                            aria-label="编辑"
                            @click="startEdit(index)"
                        >
                            <EditOutlined />
                        </a-button>
                    </a-tooltip>
                    <a-tooltip title="上移">
                        <a-button
                            type="text"
                            size="small"
                            :disabled="index === 0"
                            aria-label="上移"
                            @click="moveWindow(index, -1)"
                        >
                            <ArrowUpOutlined />
                        </a-button>
                    </a-tooltip>
                    <a-tooltip title="下移">
                        <a-button
                            type="text"
                            size="small"
                            :disabled="index === windows.length - 1"
                            aria-label="下移"
                            @click="moveWindow(index, 1)"
                        >
                            <ArrowDownOutlined />
                        </a-button>
                    </a-tooltip>
                    <a-tooltip title="删除">
                        <a-button
                            type="text"
                            danger
                            size="small"
                            aria-label="删除"
                            @click="removeWindow(index)"
                        >
                            <DeleteOutlined />
                        </a-button>
                    </a-tooltip>
                </div>
            </div>

            <!-- 编辑态：完整表单 -->
            <div v-else class="window-card window-edit-card">
                <div class="window-row window-header">
                    <a-input
                        :value="window.name"
                        placeholder="时段名称（如：工作日峰时）"
                        :maxlength="255"
                        :status="nameError ? 'error' : undefined"
                        class="window-name"
                        @update:value="updateWindowName(index, $event)"
                    />
                    <div class="window-edit-actions">
                        <a-button size="small" aria-label="取消" @click="cancelEdit(index)">
                            取消
                        </a-button>
                        <a-button type="primary" size="small" aria-label="保存" @click="saveEdit(index)">
                            保存
                        </a-button>
                    </div>
                </div>
                <div v-if="nameError" class="window-name-error">请填写时段名称</div>
                <div class="window-row">
                    <a-select
                        :value="window.condition?.days"
                        mode="multiple"
                        placeholder="每天"
                        :max-tag-count="2"
                        class="window-days"
                        @change="updateWindowDays(index, $event)"
                    >
                        <a-select-option
                            v-for="(label, day) in WEEKDAY_LABELS"
                            :key="day"
                            :value="Number(day)"
                        >
                            {{ label }}
                        </a-select-option>
                    </a-select>
                    <a-time-picker
                        :value="window.condition?.start"
                        value-format="HH:mm"
                        format="HH:mm"
                        :allow-clear="true"
                        placeholder="00:00"
                        :minute-step="5"
                        class="window-time"
                        @change="updateWindowTime(index, 'start', $event)"
                    />
                    <span class="window-time-sep">–</span>
                    <a-time-picker
                        :value="window.condition?.end === '24:00' ? undefined : window.condition?.end"
                        value-format="HH:mm"
                        format="HH:mm"
                        :allow-clear="true"
                        placeholder="24:00"
                        :minute-step="5"
                        class="window-time"
                        @change="updateWindowTime(index, 'end', $event)"
                    />
                </div>
                <div class="window-row window-rates">
                    <div class="window-rate">
                        <ArrowUpOutlined class="rate-icon input" />
                        <a-input-number
                            :value="window.rates?.input"
                            placeholder="输入价格"
                            :min="0"
                            :precision="6"
                            :controls="false"
                            class="window-rate-input"
                            @update:value="updateWindowRate(index, 'input', $event)"
                        />
                    </div>
                    <div class="window-rate">
                        <ArrowDownOutlined class="rate-icon output" />
                        <a-input-number
                            :value="window.rates?.output"
                            placeholder="输出价格"
                            :min="0"
                            :precision="6"
                            :controls="false"
                            class="window-rate-input"
                            @update:value="updateWindowRate(index, 'output', $event)"
                        />
                    </div>
                    <div class="window-rate">
                        <ArrowUpOutlined class="rate-icon cache-read" />
                        <a-input-number
                            :value="window.rates?.cache_read"
                            placeholder="缓存读取价格"
                            :min="0"
                            :precision="6"
                            :controls="false"
                            class="window-rate-input"
                            @update:value="updateWindowRate(index, 'cache_read', $event)"
                        />
                    </div>
                </div>
            </div>
        </template>

        <a-button block type="dashed" @click="addWindow">
            <PlusOutlined />
            添加时段
        </a-button>
    </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import {
    ArrowDownOutlined,
    ArrowUpOutlined,
    DeleteOutlined,
    EditOutlined,
    InfoCircleOutlined,
    PlusOutlined,
} from '@ant-design/icons-vue';
import type { RateCard, TidalWindow } from '@/types/model';
import {
    WEEKDAY_LABELS,
    formatWindowDays,
    formatWindowRange,
    formatWindowRates,
} from '@/utils/tidalWindow';

const props = defineProps<{
    windows: TidalWindow[];
}>();

const emit = defineEmits<{
    'update:windows': [windows: TidalWindow[]];
}>();

// 完全空白的时段（无名称、无条件）：仅出现在「刚切换到潮汐计价」的初始行
function isBlankWindow(window: TidalWindow): boolean {
    return !window.name?.trim() && !window.condition;
}

// 当前处于编辑态的时段索引（一次只编辑一个，其余保持简洁的查看态）。
// 打开已有配置的编辑框一律查看态；只有唯一的空白初始行直接进入编辑
const editingIndex = ref<number | null>(
    props.windows.length === 1 && isBlankWindow(props.windows[0]!) ? 0 : null,
);
// 编辑态切换查看态的名称校验失败标记（跟随编辑中的卡片展示）
const nameError = ref(false);
// 进入编辑前的快照：null = 本次会话新增的行（取消即移除）；非空 = 取消时还原
const editSnapshot = ref<TidalWindow | null>(null);

function cloneWindow(window: TidalWindow): TidalWindow {
    return JSON.parse(JSON.stringify(window));
}

function updateWindow(index: number, value: Partial<TidalWindow>) {
    emit('update:windows', props.windows.map((window, currentIndex) => (
        currentIndex === index ? { ...window, ...value } : window
    )));
}

// 保存：名称必填（trim 后非空），通过后去除首尾空白落库并回到查看态
function saveEdit(index: number): boolean {
    const rawName = props.windows[index]?.name;
    const name = rawName?.trim();
    if (!name) {
        nameError.value = true;
        return false;
    }
    if (rawName !== name) {
        updateWindow(index, { name });
    }
    editingIndex.value = null;
    editSnapshot.value = null;
    nameError.value = false;
    return true;
}

// 取消：不校验名称，还原进入编辑前的数据（新增行则移除）
function cancelEdit(index: number) {
    const snapshot = editSnapshot.value;
    if (snapshot) {
        emit('update:windows', props.windows.map((window, currentIndex) => (
            currentIndex === index ? snapshot : window
        )));
    } else {
        emit('update:windows', props.windows.filter((_, currentIndex) => currentIndex !== index));
    }
    editingIndex.value = null;
    editSnapshot.value = null;
    nameError.value = false;
}

// 离开编辑区（收起价格设置等）前尝试保存编辑中的时段；false = 名称未填，不能离开
function trySaveEditing(): boolean {
    if (editingIndex.value === null) {
        return true;
    }
    return saveEdit(editingIndex.value);
}

defineExpose({ trySaveEditing });

// 进入编辑态；已有编辑中的时段先尝试保存收起（名称未填则留在原地提示）
function startEdit(index: number) {
    if (editingIndex.value !== null && editingIndex.value !== index) {
        if (!saveEdit(editingIndex.value)) {
            return;
        }
    }
    editingIndex.value = index;
    editSnapshot.value = cloneWindow(props.windows[index]!);
    nameError.value = false;
}

function updateWindowName(index: number, value: string) {
    updateWindow(index, { name: value || undefined });
    if (nameError.value && value.trim()) {
        nameError.value = false;
    }
}

function updateWindowDays(index: number, days: number[]) {
    // 空选择 = 不限（每天），不落 days 键
    updateWindow(index, {
        condition: { ...props.windows[index]?.condition, days: days.length ? days : undefined },
    });
}

function updateWindowTime(index: number, key: 'start' | 'end', value: string | null | undefined) {
    updateWindow(index, {
        condition: { ...props.windows[index]?.condition, [key]: value ?? undefined },
    });
}

function updateWindowRate(index: number, key: keyof RateCard, value: number | null) {
    const window = props.windows[index];
    if (!window) {
        return;
    }
    updateWindow(index, { rates: { ...window.rates, [key]: value ?? undefined } });
}

function addWindow() {
    if (editingIndex.value !== null && !saveEdit(editingIndex.value)) {
        return;
    }
    emit('update:windows', [...props.windows, { rates: {} }]);
    // 新时段（原数组长度即其索引）直接进入编辑态；取消即移除
    editingIndex.value = props.windows.length;
    editSnapshot.value = null;
    nameError.value = false;
}

function removeWindow(index: number) {
    emit('update:windows', props.windows.filter((_, currentIndex) => currentIndex !== index));
    if (editingIndex.value === index) {
        editingIndex.value = null;
        editSnapshot.value = null;
        nameError.value = false;
    } else if (editingIndex.value !== null && editingIndex.value > index) {
        editingIndex.value -= 1;
    }
}

function moveWindow(index: number, offset: number) {
    const targetIndex = index + offset;
    if (targetIndex < 0 || targetIndex >= props.windows.length) {
        return;
    }

    const next = [...props.windows];
    const [window] = next.splice(index, 1);
    if (!window) {
        return;
    }
    next.splice(targetIndex, 0, window);
    emit('update:windows', next);

    // 编辑中的卡片跟随移动，保持编辑态不中断
    if (editingIndex.value === index) {
        editingIndex.value = targetIndex;
    } else if (editingIndex.value === targetIndex) {
        editingIndex.value = index;
    }
}
</script>

<style scoped>
.tidal-window-config {
    width: 100%;
}

.settings-row {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
}

.settings-label {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    width: 100px;
    font-size: 14px;
    color: var(--text-primary);
}

.field-help-icon {
    margin-left: 4px;
    color: var(--text-secondary);
    font-size: 13px;
}

.tidal-hint-text {
    font-size: 12px;
    color: var(--text-secondary);
}

.window-card {
    margin-bottom: 10px;
    border: 1px solid var(--border-color, #d9d9d9);
    border-radius: 6px;
}

.window-card:last-of-type {
    margin-bottom: 10px;
}

.window-view-card {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px 6px 12px;
}

.window-view-card:hover {
    border-color: var(--accent-primary, #1677ff);
}

.window-view-summary {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 8px;
    min-width: 0;
    cursor: pointer;
}

.window-view-name {
    flex-shrink: 1;
    min-width: 0;
    overflow: hidden;
    font-weight: 500;
    color: var(--text-primary);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.window-view-name.is-unnamed {
    font-weight: normal;
    color: var(--text-secondary);
}

.window-view-text {
    flex-shrink: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 12px;
    color: var(--text-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.window-view-sep {
    flex-shrink: 0;
    color: var(--text-secondary);
}

.window-edit-card {
    padding: 10px 12px;
}

.window-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.window-row + .window-row {
    margin-top: 8px;
}

.window-header {
    gap: 8px;
}

.window-edit-actions {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: 8px;
}

.window-name {
    flex: 1;
    min-width: 0;
}

.window-name-error {
    margin-top: 4px;
    font-size: 12px;
    color: var(--error-color, #ff4d4f);
}

.window-days {
    flex: 1;
    min-width: 140px;
}

.window-time {
    width: 92px;
    flex-shrink: 0;
}

.window-time-sep {
    color: var(--text-secondary);
}

.window-actions {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 0;
}

.window-actions :deep(.ant-btn) {
    width: 28px;
    padding-inline: 0;
}

.window-rates {
    gap: 12px;
}

.window-rate {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 4px;
    min-width: 0;
}

.window-rate-input {
    flex: 1;
    min-width: 0;
}

.rate-icon {
    flex-shrink: 0;
    font-size: 13px;
}

.rate-icon.input {
    color: var(--accent-primary);
}

.rate-icon.output {
    color: #52c41a;
}

.rate-icon.cache-read {
    color: #722ed1;
}
</style>
