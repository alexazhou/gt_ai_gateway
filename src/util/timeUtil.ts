/**
 * 时间工具："HH:mm" 当日时段的解析与匹配（潮汐计价时段等场景）。
 * 纯时间逻辑，不抛业务错误——非法输入返回 null / false，业务校验由调用方负责。
 */

// "HH:mm" 校验（00:00 - 23:59）
const HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
// 当日结束专用："HH:mm" 或 "24:00"
const HHMM_END_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;

// 当日结束（24:00）的分钟值
const END_OF_DAY_MINUTES = 24 * 60;


// "HH:mm" → 当日分钟数；额外接受 "24:00" = 1440；无法解析返回 null
function parseHHmm(value: unknown): number | null {
    if (typeof value !== "string") return null;
    if (value === "24:00") return END_OF_DAY_MINUTES;
    const match = HHMM_PATTERN.exec(value);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
}


// 是否合法 "HH:mm" 时间串（allowEndOfDay 时额外接受 "24:00"）
function isValidHHmm(value: unknown, allowEndOfDay: boolean = false): boolean {
    if (typeof value !== "string") return false;
    return (allowEndOfDay ? HHMM_END_PATTERN : HHMM_PATTERN).test(value);
}


// 按服务器本地时区取星期（0-6，周日 = 0）与当日分钟数
function getLocalDayAndMinutes(date: Date): { day: number; minutes: number } {
    return {
        day: date.getDay(),
        minutes: date.getHours() * 60 + date.getMinutes(),
    };
}


// 时刻（当日分钟数）是否命中当日时段 [start, end)：左闭右开；
// start 缺省 = 00:00，end 缺省 = 24:00（当日结束）
function isWithinDayWindow(minutes: number, start?: string | null, end?: string | null): boolean {
    const startMinutes = parseHHmm(start) ?? 0;
    const endMinutes = parseHHmm(end) ?? END_OF_DAY_MINUTES;
    return startMinutes <= minutes && minutes < endMinutes;
}


export default {
    parseHHmm,
    isValidHHmm,
    getLocalDayAndMinutes,
    isWithinDayWindow,
};
