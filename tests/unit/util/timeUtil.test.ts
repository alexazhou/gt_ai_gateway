import { describe, it, expect } from "vitest";
import timeUtil from "../../../src/util/timeUtil";

describe("timeUtil.parseHHmm", () => {
    it("converts HH:mm to minutes of day", () => {
        expect(timeUtil.parseHHmm("00:00")).toBe(0);
        expect(timeUtil.parseHHmm("09:30")).toBe(9 * 60 + 30);
        expect(timeUtil.parseHHmm("23:59")).toBe(23 * 60 + 59);
    });

    it("accepts 24:00 as end of day (1440)", () => {
        expect(timeUtil.parseHHmm("24:00")).toBe(24 * 60);
    });

    it("returns null for non-strings and invalid formats", () => {
        expect(timeUtil.parseHHmm(undefined)).toBeNull();
        expect(timeUtil.parseHHmm(930)).toBeNull();
        expect(timeUtil.parseHHmm("9:00")).toBeNull();
        expect(timeUtil.parseHHmm("09:60")).toBeNull();
        expect(timeUtil.parseHHmm("25:00")).toBeNull();
        expect(timeUtil.parseHHmm("24:01")).toBeNull();
    });
});

describe("timeUtil.isValidHHmm", () => {
    it("validates HH:mm strings", () => {
        expect(timeUtil.isValidHHmm("00:00")).toBe(true);
        expect(timeUtil.isValidHHmm("23:59")).toBe(true);
        expect(timeUtil.isValidHHmm("9:00")).toBe(false);
        expect(timeUtil.isValidHHmm("24:00")).toBe(false);
        expect(timeUtil.isValidHHmm(123)).toBe(false);
    });

    it("additionally allows 24:00 when allowEndOfDay is set", () => {
        expect(timeUtil.isValidHHmm("24:00", true)).toBe(true);
        expect(timeUtil.isValidHHmm("23:59", true)).toBe(true);
        expect(timeUtil.isValidHHmm("25:00", true)).toBe(false);
    });
});

describe("timeUtil.getLocalDayAndMinutes", () => {
    it("extracts weekday and minutes of day in server local time", () => {
        // 2026-09-18 是周五（5）
        const { day, minutes } = timeUtil.getLocalDayAndMinutes(new Date(2026, 8, 18, 10, 30));
        expect(day).toBe(5);
        expect(minutes).toBe(10 * 60 + 30);
    });
});

describe("timeUtil.isWithinDayWindow", () => {
    it("matches left-closed, right-open ranges", () => {
        expect(timeUtil.isWithinDayWindow(9 * 60, "09:00", "12:00")).toBe(true);
        expect(timeUtil.isWithinDayWindow(12 * 60, "09:00", "12:00")).toBe(false);
        expect(timeUtil.isWithinDayWindow(8 * 60 + 59, "09:00", "12:00")).toBe(false);
    });

    it("defaults start to 00:00 and end to 24:00 when omitted", () => {
        expect(timeUtil.isWithinDayWindow(0, undefined, "09:00")).toBe(true);
        expect(timeUtil.isWithinDayWindow(9 * 60, undefined, "09:00")).toBe(false);
        expect(timeUtil.isWithinDayWindow(23 * 60 + 59, "22:00", undefined)).toBe(true);
        expect(timeUtil.isWithinDayWindow(0, undefined, undefined)).toBe(true);
        expect(timeUtil.isWithinDayWindow(23 * 60 + 59, undefined, undefined)).toBe(true);
    });

    it("supports the 24:00 end-of-day boundary", () => {
        expect(timeUtil.isWithinDayWindow(23 * 60 + 59, "22:00", "24:00")).toBe(true);
        expect(timeUtil.isWithinDayWindow(24 * 60, "22:00", "24:00")).toBe(false);
    });
});
