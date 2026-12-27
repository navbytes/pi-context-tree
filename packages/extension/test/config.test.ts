import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getBandThresholds, getGaugeMode, setConfigPath, setGaugeMode } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "ctree-config-"));
const cfg = join(dir, "pi-context-tree.json");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("gauge mode config", () => {
	beforeEach(() => {
		rmSync(cfg, { force: true });
		setConfigPath(cfg); // also drops the cache
	});

	it("defaults to bar when the file is missing", () => {
		expect(getGaugeMode()).toBe("bar");
	});

	it("defaults to bar on invalid JSON or an unknown value", () => {
		writeFileSync(cfg, "{ not json");
		setConfigPath(cfg);
		expect(getGaugeMode()).toBe("bar");
		writeFileSync(cfg, JSON.stringify({ gauge: "sideways" }));
		setConfigPath(cfg);
		expect(getGaugeMode()).toBe("bar");
	});

	it("round-trips set + get", () => {
		setGaugeMode("border");
		expect(getGaugeMode()).toBe("border");
		setGaugeMode("bar");
		expect(getGaugeMode()).toBe("bar");
	});

	it("preserves other keys in the file (read-modify-write)", () => {
		writeFileSync(cfg, JSON.stringify({ other: 1, nested: { keep: true } }));
		setConfigPath(cfg);
		setGaugeMode("border");
		expect(JSON.parse(readFileSync(cfg, "utf8"))).toEqual({ other: 1, nested: { keep: true }, gauge: "border" });
	});

	it("starts fresh on invalid JSON instead of throwing", () => {
		writeFileSync(cfg, "{ not json");
		setConfigPath(cfg);
		setGaugeMode("border");
		expect(getGaugeMode()).toBe("border");
	});

	it("caches the seam path — refreshAmbient runs this every turn", () => {
		setGaugeMode("border");
		expect(getGaugeMode()).toBe("border");
		// an edit behind the cache is not observed until something invalidates it
		writeFileSync(cfg, JSON.stringify({ gauge: "bar" }));
		expect(getGaugeMode()).toBe("border");
		setConfigPath(cfg);
		expect(getGaugeMode()).toBe("bar");
	});

	it("writes through the cache so /gauge takes effect immediately", () => {
		expect(getGaugeMode()).toBe("bar"); // prime it
		setGaugeMode("border");
		expect(getGaugeMode()).toBe("border");
	});

	it("an explicit path bypasses both the seam and the cache", () => {
		const other = join(dir, "other.json");
		setGaugeMode("border", other);
		expect(getGaugeMode(other)).toBe("border");
		expect(getGaugeMode()).toBe("bar"); // seam path untouched
	});
});

describe("band thresholds config", () => {
	beforeEach(() => {
		rmSync(cfg, { force: true });
		setConfigPath(cfg);
	});

	it("defaults to 8k/32k/64k when the file is missing", () => {
		expect(getBandThresholds()).toEqual({ healthy: 8_000, filling: 32_000, red: 64_000 });
	});

	it("returns valid custom bands", () => {
		writeFileSync(cfg, JSON.stringify({ bands: { healthy: 1_000, filling: 2_000, red: 3_000 } }));
		setConfigPath(cfg);
		expect(getBandThresholds()).toEqual({ healthy: 1_000, filling: 2_000, red: 3_000 });
	});

	it.each([
		["missing key", { bands: { healthy: 1, filling: 2 } }],
		["equal values", { bands: { healthy: 1, filling: 2, red: 2 } }],
		["descending", { bands: { healthy: 3, filling: 2, red: 1 } }],
		["zero", { bands: { healthy: 0, filling: 2, red: 3 } }],
		["negative", { bands: { healthy: -1, filling: 2, red: 3 } }],
		["non-numeric", { bands: { healthy: "1", filling: 2, red: 3 } }],
		["null value", { bands: { healthy: 1, filling: null, red: 3 } }],
		["non-object", { bands: [1, 2, 3] }],
	])("falls back to defaults on %s", (_label, value) => {
		writeFileSync(cfg, JSON.stringify(value));
		setConfigPath(cfg);
		expect(getBandThresholds()).toEqual({ healthy: 8_000, filling: 32_000, red: 64_000 });
	});

	it("falls back to defaults on invalid JSON", () => {
		writeFileSync(cfg, "{ not json");
		setConfigPath(cfg);
		expect(getBandThresholds()).toEqual({ healthy: 8_000, filling: 32_000, red: 64_000 });
	});

	it("an explicit path bypasses the seam and the cache", () => {
		const other = join(dir, "bands-other.json");
		writeFileSync(other, JSON.stringify({ bands: { healthy: 5_000, filling: 10_000, red: 20_000 } }));
		expect(getBandThresholds(other)).toEqual({ healthy: 5_000, filling: 10_000, red: 20_000 });
		expect(getBandThresholds()).toEqual({ healthy: 8_000, filling: 32_000, red: 64_000 }); // seam path (missing) untouched
	});

	it("caches until setConfigPath invalidates it", () => {
		writeFileSync(cfg, JSON.stringify({ bands: { healthy: 1_000, filling: 2_000, red: 3_000 } }));
		setConfigPath(cfg);
		expect(getBandThresholds()).toEqual({ healthy: 1_000, filling: 2_000, red: 3_000 });
		writeFileSync(cfg, JSON.stringify({ bands: { healthy: 4_000, filling: 5_000, red: 6_000 } }));
		expect(getBandThresholds()).toEqual({ healthy: 1_000, filling: 2_000, red: 3_000 }); // stale until invalidation
		setConfigPath(cfg);
		expect(getBandThresholds()).toEqual({ healthy: 4_000, filling: 5_000, red: 6_000 });
	});
});
