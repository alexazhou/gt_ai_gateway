import { describe, expect, it } from 'vitest';
import {
    formatWindowDays,
    formatWindowRange,
    formatWindowRates,
    summarizeWindows,
} from './tidalWindow';

describe('formatWindowDays', () => {
    it('defaults to 每天 when days is missing or empty', () => {
        expect(formatWindowDays()).toBe('每天');
        expect(formatWindowDays({})).toBe('每天');
        expect(formatWindowDays({ days: [] })).toBe('每天');
    });

    it('compresses consecutive weekdays into ranges', () => {
        expect(formatWindowDays({ days: [1, 2, 3, 4, 5] })).toBe('周一至周五');
        expect(formatWindowDays({ days: [2, 3, 4] })).toBe('周二至周四');
        expect(formatWindowDays({ days: [3] })).toBe('周三');
        // 非连续星期逐段列出
        expect(formatWindowDays({ days: [0, 6] })).toBe('周日、周六');
        expect(formatWindowDays({ days: [5, 6, 0] })).toBe('周日、周五至周六');
    });
});

describe('formatWindowRange', () => {
    it('defaults to the full day', () => {
        expect(formatWindowRange()).toBe('00:00–24:00');
        expect(formatWindowRange({})).toBe('00:00–24:00');
    });

    it('fills in the missing side with its default', () => {
        expect(formatWindowRange({ start: '09:00' })).toBe('09:00–24:00');
        expect(formatWindowRange({ end: '24:00' })).toBe('00:00–24:00');
        expect(formatWindowRange({ start: '22:00', end: '24:00' })).toBe('22:00–24:00');
    });
});

describe('formatWindowRates', () => {
    it('marks windows without rates as free', () => {
        expect(formatWindowRates()).toBe('免费');
        expect(formatWindowRates({})).toBe('免费');
    });

    it('omits unset dimensions', () => {
        expect(formatWindowRates({ input: 1.5 })).toBe('输入 ¥1.5');
        expect(formatWindowRates({ input: 1.5, output: 3, cache_read: 0.15 }))
            .toBe('输入 ¥1.5 / 输出 ¥3 / 缓存 ¥0.15');
    });
});

describe('summarizeWindows', () => {
    it('joins window summaries with newlines', () => {
        const text = summarizeWindows([
            { name: '峰时', condition: { days: [1, 2, 3, 4, 5], start: '09:00', end: '12:00' }, rates: { input: 1.5 } },
            { rates: {} },
        ]);

        expect(text).toBe('「峰时」周一至周五 09:00–12:00 · 输入 ¥1.5\n每天 00:00–24:00 · 免费');
    });

    it('describes an empty window list as free', () => {
        expect(summarizeWindows([])).toBe('无时段（未命中 = 免费）');
    });
});
