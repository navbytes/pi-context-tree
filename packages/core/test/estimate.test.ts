import { describe, expect, it } from "vitest";
import { aggregateConsumers } from "../src/consumers.ts";
import {
	band,
	bandStartPercents,
	compactionImminent,
	contextTokens,
	entryChars,
	estimateContextTokens,
	estimateEntryTokens,
	fmtTokens,
	IMAGE_CHARS,
	validateBandThresholds,
} from "../src/estimate.ts";
import { filler, SessionBuilder } from "../src/testkit.ts";
import { contextSlice, SessionTree } from "../src/tree.ts";
import type { SessionEntry } from "../src/types.ts";

function entryOf(build: (b: SessionBuilder) => void): SessionEntry {
	const b = new SessionBuilder();
	build(b);
	const { entries } = b.build();
	const last = entries[entries.length - 1];
	if (!last) throw new Error("no entry built");
	return last;
}

describe("entryChars / estimateEntryTokens", () => {
	it("counts user string content", () => {
		const e = entryOf((b) => b.user("abcd"));
		expect(entryChars(e)).toBe(4);
		expect(estimateEntryTokens(e)).toBe(1);
	});

	it("counts assistant text + thinking + toolCall argument JSON", () => {
		const e = entryOf((b) =>
			b.message({
				role: "assistant",
				content: [
					{ type: "text", text: "12345678" },
					{ type: "thinking", thinking: "1234" },
					{ type: "toolCall", id: "c1", name: "read_file", arguments: { path: "a.ts" } },
				],
			}),
		);
		expect(entryChars(e)).toBe(8 + 4 + JSON.stringify({ path: "a.ts" }).length);
	});

	it("counts images at pi parity (4800 chars)", () => {
		const e = entryOf((b) =>
			b.message({
				role: "toolResult",
				toolCallId: "c",
				toolName: "screenshot",
				content: [{ type: "image", data: "xxxx", mimeType: "image/png" }],
				isError: false,
			}),
		);
		expect(entryChars(e)).toBe(IMAGE_CHARS);
	});

	it("counts bash command + output, custom_message content, summaries", () => {
		expect(entryChars(entryOf((b) => b.bash("ls", "abc")))).toBe(2 + 3);
		expect(entryChars(entryOf((b) => b.customMessage("ctree/decision", "12345")))).toBe(5);
		expect(entryChars(entryOf((b) => b.compaction("sum", "x", 1)))).toBe(3);
		expect(entryChars(entryOf((b) => b.branchSummary("x", "abcd")))).toBe(4);
	});

	it("counts zero for non-context entries", () => {
		expect(entryChars(entryOf((b) => b.custom("ctree/fork", { v: 1 })))).toBe(0);
		expect(entryChars(entryOf((b) => b.modelChange("anthropic", "haiku-4.5")))).toBe(0);
		expect(entryChars(entryOf((b) => b.label("x", "name")))).toBe(0);
	});

	it("rounds tokens up", () => {
		const e = entryOf((b) => b.user("abcde")); // 5 chars → 2 tokens
		expect(estimateEntryTokens(e)).toBe(2);
	});
});

describe("estimateContextTokens", () => {
	it("sums the slice", () => {
		const b = new SessionBuilder();
		b.user(filler(400));
		b.assistant(filler(400));
		const leaf = b.toolResult("read_file", filler(800));
		const tree = SessionTree.fromEntries(b.build().entries);
		const slice = contextSlice(tree, leaf);
		expect(estimateContextTokens(slice)).toBe(100 + 100 + 200);
	});
});

describe("band", () => {
	it("maps absolute tokens to the spec bands (8k/32k/64k)", () => {
		expect(band(0)).toBe("low");
		expect(band(7_999)).toBe("low");
		expect(band(8_000)).toBe("healthy"); // LOCA-bench: every model at its peak here
		expect(band(31_999)).toBe("healthy");
		expect(band(32_000)).toBe("filling"); // the spread between models opens
		expect(band(63_999)).toBe("filling");
		expect(band(64_000)).toBe("red"); // last point before the 64K–96K cliff
		expect(band(500_000)).toBe("red");
	});

	it("does not care how big the window is", () => {
		// the whole point: 100k tokens is 50% of a 200k window and 10% of a 1M one,
		// and the model is equally degraded either way
		expect(band(100_000)).toBe("red");
	});

	it("reports where each band starts as a share of the window", () => {
		expect(bandStartPercents(200_000)).toEqual({ healthy: 4, filling: 16, red: 32 });
		const big = bandStartPercents(1_000_000);
		expect(big.red).toBeCloseTo(6.4);
		expect(big.healthy).toBeLessThan(big.filling);
		expect(big.filling).toBeLessThan(big.red);
	});

	it("returns zeroes rather than Infinity when the window is unknown", () => {
		expect(bandStartPercents(0)).toEqual({ healthy: 0, filling: 0, red: 0 });
	});

	it("honours custom thresholds", () => {
		const custom = { healthy: 1_000, filling: 2_000, red: 3_000 };
		expect(band(999, custom)).toBe("low");
		expect(band(1_000, custom)).toBe("healthy");
		expect(band(2_500, custom)).toBe("filling");
		expect(band(3_000, custom)).toBe("red");
		expect(bandStartPercents(10_000, custom)).toEqual({ healthy: 10, filling: 20, red: 30 });
	});

	it("validateBandThresholds rejects whole objects, not per key", () => {
		expect(validateBandThresholds({ healthy: 1, filling: 2, red: 3 })).toEqual({ healthy: 1, filling: 2, red: 3 });
		expect(validateBandThresholds({ healthy: 1, filling: 2 })).toBeUndefined();
		expect(validateBandThresholds({ healthy: 1, filling: 2, red: 2 })).toBeUndefined();
		expect(validateBandThresholds({ healthy: 0, filling: 2, red: 3 })).toBeUndefined();
		expect(validateBandThresholds({ healthy: "1", filling: 2, red: 3 })).toBeUndefined();
		expect(validateBandThresholds(null)).toBeUndefined();
		expect(validateBandThresholds([1, 2, 3])).toBeUndefined();
		expect(validateBandThresholds({ healthy: Number.NaN, filling: 2, red: 3 })).toBeUndefined();
		expect(validateBandThresholds({ healthy: 1, filling: Number.POSITIVE_INFINITY, red: 3 })).toBeUndefined();
		expect(validateBandThresholds({ healthy: -1, filling: 2, red: 3 })).toBeUndefined();
		expect(validateBandThresholds(undefined)).toBeUndefined();
		// extra keys are ignored — only the three thresholds come back
		expect(validateBandThresholds({ healthy: 1, filling: 2, red: 3, other: 9 })).toEqual({
			healthy: 1,
			filling: 2,
			red: 3,
		});
	});
});

describe("compactionImminent", () => {
	it("fires inside pi's reserve, not before", () => {
		expect(compactionImminent(183_616, 200_000)).toBe(false); // exactly window - reserve
		expect(compactionImminent(183_617, 200_000)).toBe(true);
	});

	it("is independent of the quality band — a small window hits it while still green", () => {
		// 20k tokens on a 32k window: still "healthy" for quality, but pi is already
		// past its 16k reserve and about to summarize the session away
		expect(band(20_000)).toBe("healthy");
		expect(compactionImminent(20_000, 32_000)).toBe(true);
	});

	it("widens by whole reserves so a warning re-arms only on real headroom", () => {
		expect(compactionImminent(170_000, 200_000)).toBe(false);
		expect(compactionImminent(170_000, 200_000, 2)).toBe(true); // still not clear of it
		expect(compactionImminent(160_000, 200_000, 2)).toBe(false);
	});

	it("says no when the window is unknown", () => {
		expect(compactionImminent(999_999, undefined)).toBe(false);
		expect(compactionImminent(999_999, 0)).toBe(false);
	});
});

describe("fmtTokens", () => {
	it("formats with one decimal, stripping .0", () => {
		expect(fmtTokens(950)).toBe("950");
		expect(fmtTokens(19_400)).toBe("19.4k");
		expect(fmtTokens(200_000)).toBe("200k");
		expect(fmtTokens(6_400)).toBe("6.4k");
	});
});

describe("aggregateConsumers", () => {
	it("groups by tool and role, sorted by tokens desc, with shares", () => {
		const b = new SessionBuilder();
		b.user(filler(100));
		b.toolUse("chrome.snapshot", { url: "tabs" }, filler(8000));
		b.toolUse("chrome.snapshot", { url: "tabs2" }, filler(4000));
		b.toolUse("run_tests", {}, filler(2000));
		const leaf = b.assistant(filler(400));
		const tree = SessionTree.fromEntries(b.build().entries);
		const rows = aggregateConsumers(contextSlice(tree, leaf));

		expect(rows[0]?.key).toBe("chrome.snapshot");
		expect(rows[0]?.entries).toBe(2);
		expect(rows[0]?.tokens).toBe(3000);
		const total = rows.reduce((s, r) => s + r.tokens, 0);
		expect(Math.abs(rows.reduce((s, r) => s + r.share, 0) - 1)).toBeLessThan(1e-9);
		expect(total).toBe(estimateContextTokens(contextSlice(tree, leaf)));
	});

	it("labels decision records and crop stubs distinctly", () => {
		const b = new SessionBuilder();
		b.user("q");
		b.customMessage("ctree/decision", filler(400));
		b.customMessage("ctree/crop-tail", filler(200));
		const leaf = b.assistant("a");
		const tree = SessionTree.fromEntries(b.build().entries);
		const keys = aggregateConsumers(contextSlice(tree, leaf)).map((r) => r.key);
		expect(keys).toContain("decision records");
		expect(keys).toContain("crop stubs");
	});
});

describe("contextTokens", () => {
	it("falls back to the pure sum when no turn carries usage", () => {
		const b = new SessionBuilder();
		b.user(filler(400));
		const leaf = b.assistant(filler(400));
		const tree = SessionTree.fromEntries(b.build().entries);
		expect(contextTokens(tree, leaf)).toBe(100 + 100);
	});

	it("anchors on the last real usage and estimates only what follows", () => {
		const b = new SessionBuilder();
		b.user(filler(400)); // 100 est — before the anchor, so absorbed by it
		b.assistant(filler(400), { usage: { totalTokens: 9_000 } });
		const leaf = b.user(filler(800)); // 200 est — after the anchor, so added
		const tree = SessionTree.fromEntries(b.build().entries);
		// the anchor covers the system prompt + tool schemas, which no entry holds
		expect(contextTokens(tree, leaf)).toBe(9_000 + 200);
	});

	it("ignores usage pi would not trust (errored/aborted turns, all-zero)", () => {
		const b = new SessionBuilder();
		b.user(filler(400));
		const leaf = b.assistant(filler(400), { usage: { totalTokens: 9_000 } });
		const entries = b.build().entries;
		const last = entries.at(-1) as { message: { stopReason: string } };
		last.message.stopReason = "error";
		const tree = SessionTree.fromEntries(entries);
		expect(contextTokens(tree, leaf)).toBe(200);
	});

	it("keeps estimateContextTokens a pure sum — branch weight must exclude the baseline", () => {
		const b = new SessionBuilder();
		b.user(filler(400));
		const leaf = b.assistant(filler(400), { usage: { totalTokens: 9_000 } });
		const tree = SessionTree.fromEntries(b.build().entries);
		expect(estimateContextTokens(contextSlice(tree, leaf))).toBe(200);
	});
});

describe("contextTokens after compaction", () => {
	// Compaction keeps a tail of older messages, so a kept assistant turn can
	// carry usage describing the context compaction just discarded. Anchoring on
	// it draws a fat red gauge over a context that was in fact just emptied.
	it("refuses usage recorded before the latest compaction", () => {
		const b = new SessionBuilder();
		b.user(filler(400));
		const keep = b.user(filler(400));
		b.assistant(filler(400), { usage: { totalTokens: 150_000 } });
		b.compaction("summary", keep, 150_000);
		const leaf = b.user(filler(400));
		const tree = SessionTree.fromEntries(b.build().entries);
		expect(contextTokens(tree, leaf)).toBeLessThan(1_000);
	});

	it("anchors again once a turn answers after the compaction", () => {
		const b = new SessionBuilder();
		const keep = b.user(filler(400));
		b.assistant(filler(400), { usage: { totalTokens: 150_000 } });
		b.compaction("summary", keep, 150_000);
		const leaf = b.assistant(filler(400), { usage: { totalTokens: 12_000 } });
		const tree = SessionTree.fromEntries(b.build().entries);
		expect(contextTokens(tree, leaf)).toBe(12_000);
	});
});
