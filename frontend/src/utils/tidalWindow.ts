import type { RateCard, TidalWindow, TidalWindowCondition } from '@/types/model';

// 星期标签（0 = 周日，与后端一致）
export const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function weekdayLabel(day: number): string {
    return WEEKDAY_LABELS[day] ?? String(day);
}

// 生效星期摘要：连续星期压缩为区间（周一至周五），缺省 = 每天
export function formatWindowDays(condition?: TidalWindowCondition): string {
    const days = condition?.days;
    if (!days?.length) {
        return '每天';
    }
    const sorted = [...days].sort((a, b) => a - b);
    const ranges: string[] = [];
    let start = sorted[0]!;
    let prev = start;
    for (const day of sorted.slice(1)) {
        if (day === prev + 1) {
            prev = day;
            continue;
        }
        ranges.push(start === prev ? weekdayLabel(start) : `${weekdayLabel(start)}至${weekdayLabel(prev)}`);
        start = prev = day;
    }
    ranges.push(start === prev ? weekdayLabel(start) : `${weekdayLabel(start)}至${weekdayLabel(prev)}`);
    return ranges.join('、');
}

// 时间区间摘要（缺省按 00:00–24:00 展示）
export function formatWindowRange(condition?: TidalWindowCondition): string {
    return `${condition?.start ?? '00:00'}–${condition?.end ?? '24:00'}`;
}

// 费率摘要：未设置的维度省略，全部未设置 = 免费
export function formatWindowRates(rates?: RateCard): string {
    const parts = [
        rates?.input != null ? `输入 ¥${rates.input}` : null,
        rates?.output != null ? `输出 ¥${rates.output}` : null,
        rates?.cache_read != null ? `缓存 ¥${rates.cache_read}` : null,
    ].filter(Boolean);
    return parts.length ? parts.join(' / ') : '免费';
}

// 时段单条摘要（悬浮提示用单行文本）
export function formatWindowSummary(window: TidalWindow): string {
    const name = window.name ? `「${window.name}」` : '';
    return `${name}${formatWindowDays(window.condition)} ${formatWindowRange(window.condition)} · ${formatWindowRates(window.rates)}`;
}

// 时段列表多行摘要，供悬浮提示展示
export function summarizeWindows(windows: TidalWindow[]): string {
    return windows.length
        ? windows.map(formatWindowSummary).join('\n')
        : '无时段（未命中 = 免费）';
}
