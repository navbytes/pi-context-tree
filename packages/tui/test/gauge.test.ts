import { describe, expect, it } from "vitest";
import { renderGauge } from "../src/gauge.ts";
import { defaultTheme } from "../src/theme.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI stripping is the point
const ANSI = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x07]*\x07/g;
const strip = (s: string) => s.replace(ANSI, "");

describe("renderGauge", () => {
	it("shows 'estimating' only when tokens are truly unknown", () => {
		expect(strip(renderGauge({ tokens: null }, defaultTheme))).toContain("estimating… (awaiting next turn)");
	});

	it("shows the estimate when the window is unknown (standalone pitree) instead of a permanent 'estimating'", () => {
		const line = strip(renderGauge({ tokens: 123_400 }, defaultTheme));
		expect(line).toContain("~123.4k est");
		expect(line).toContain("window unknown");
		expect(line).not.toContain("estimating");
	});

	it("shows the exact percent when pi reports a real count", () => {
		const line = strip(renderGauge({ tokens: 50_000, window: 200_000, estimated: false }, defaultTheme));
		expect(line).toContain("50k / 200k");
		expect(line).toContain("25.0%");
	});

	it("uses custom bands for the label and ticks", () => {
		const bands = { healthy: 10_000, filling: 20_000, red: 30_000 };
		const line = strip(renderGauge({ tokens: 25_000, window: 200_000, estimated: false, bands }, defaultTheme));
		expect(line).toContain("filling"); // 25k is filling under custom bands, healthy under defaults

		const tickPositions = (custom?: { healthy: number; filling: number; red: number }) => {
			const rendered = strip(
				renderGauge({ tokens: 0, window: 100_000, estimated: false, barWidth: 20, bands: custom }, defaultTheme),
			);
			const bar = rendered.slice("CONTEXT ".length, "CONTEXT ".length + 20);
			return [...bar].flatMap((ch, idx) => (ch === "┊" ? [idx] : []));
		};
		expect(tickPositions()).toEqual([2, 6, 13]); // defaults: 8k/32k/64k of 100k
		expect(tickPositions({ healthy: 25_000, filling: 50_000, red: 75_000 })).toEqual([5, 10, 15]);
	});
});
