import { getIdentityHeaders, getOpenCodeSessionHeaders } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { CmdCtxLike, ModelLike } from "../src/adapter.ts";
import { branchHandler } from "../src/branch.ts";
import { realDraft } from "../src/draft.ts";
import { mergeHandler } from "../src/merge.ts";
import { makeFake } from "./fake-pi.ts";

interface CompleteCall {
	model: ModelLike;
	context: { systemPrompt?: string; messages: unknown[] };
	options?: { sessionId?: string; identity?: { attribution?: { name: string; url: string; categories?: string[] } } };
}

function withCompleteSpy(
	response: Record<string, unknown>,
	opts?: { sessionId?: string; omitGetSessionId?: boolean; model?: ModelLike | undefined },
): { ctx: CmdCtxLike; calls: CompleteCall[] } {
	const w = makeFake();
	const calls: CompleteCall[] = [];
	const baseCtx = w.ctx;
	const sessionManager = opts?.omitGetSessionId
		? { getEntries: baseCtx.sessionManager.getEntries, getLeafId: baseCtx.sessionManager.getLeafId }
		: {
				getEntries: baseCtx.sessionManager.getEntries,
				getLeafId: baseCtx.sessionManager.getLeafId,
				getSessionId: () => opts?.sessionId ?? "sess-opencode-123",
			};
	const ctx: CmdCtxLike = {
		...baseCtx,
		model: opts && "model" in opts ? opts.model : baseCtx.model,
		sessionManager,
		modelRegistry: {
			...baseCtx.modelRegistry,
			complete: async (model, context, options) => {
				calls.push({ model, context, options: options as CompleteCall["options"] });
				return response as never;
			},
		},
	};
	return { ctx, calls };
}

describe("realDraft", () => {
	it("passes sessionId and pi attribution identity so pi-ai emits OpenCode headers", async () => {
		const { ctx, calls } = withCompleteSpy(
			{ stopReason: "stop", content: [{ type: "text", text: "  ## Decision: ok  " }] },
			{ sessionId: "0195c0de-session" },
		);

		const result = await realDraft(ctx, undefined, "sys prompt", "user prompt");

		expect(result).toBe("## Decision: ok");
		expect(calls).toHaveLength(1);
		const passed = calls[0]?.options;
		expect(passed).toEqual({
			sessionId: "0195c0de-session",
			identity: {
				attribution: {
					name: "pi",
					url: "https://pi.dev",
					categories: ["cli-agent"],
				},
			},
		});
		const opencodeTarget = { provider: "opencode-go", baseUrl: "https://opencode.ai/inference/go/anthropic" };
		expect(getOpenCodeSessionHeaders(opencodeTarget, passed?.sessionId)).toEqual({
			"x-opencode-session": "0195c0de-session",
		});
		expect(getIdentityHeaders(opencodeTarget, passed?.identity)).toMatchObject({
			"x-opencode-client": "pi",
		});
	});

	it("omits sessionId when getSessionId is unavailable or returns an empty string", async () => {
		const absent = withCompleteSpy(
			{ stopReason: "stop", content: [{ type: "text", text: "draft-1" }] },
			{ omitGetSessionId: true },
		);
		expect(await realDraft(absent.ctx, undefined, "sys", "user")).toBe("draft-1");
		expect(absent.calls[0]?.options?.sessionId).toBeUndefined();
		expect(absent.calls[0]?.options?.identity?.attribution?.name).toBe("pi");

		const empty = withCompleteSpy(
			{ stopReason: "stop", content: [{ type: "text", text: "draft-2" }] },
			{ sessionId: "" },
		);
		expect(await realDraft(empty.ctx, undefined, "sys", "user")).toBe("draft-2");
		expect(empty.calls[0]?.options?.sessionId).toBeUndefined();
	});

	it("surfaces response.errorMessage when stopReason is error instead of reporting an empty draft", async () => {
		const { ctx } = withCompleteSpy({
			stopReason: "error",
			errorMessage: "400 MissingSessionID: x-opencode-session header is required",
			content: [],
		});

		await expect(realDraft(ctx, undefined, "sys", "user")).rejects.toThrow(
			"400 MissingSessionID: x-opencode-session header is required",
		);
	});

	it("surfaces stopReason even if partial text exists or errorMessage is missing", async () => {
		const aborted = withCompleteSpy({
			stopReason: "aborted",
			content: [{ type: "text", text: "partial output" }],
		});
		await expect(realDraft(aborted.ctx, undefined, "sys", "user")).rejects.toThrow("model returned aborted");

		const blankError = withCompleteSpy({
			stopReason: "error",
			errorMessage: "   ",
			content: [],
		});
		await expect(realDraft(blankError.ctx, undefined, "sys", "user")).rejects.toThrow("model returned error");
	});

	it("throws empty draft error when stopReason is stop and no text content is returned", async () => {
		const { ctx } = withCompleteSpy({
			stopReason: "stop",
			content: [{ type: "thinking", thinking: "hmm" }],
		});

		await expect(realDraft(ctx, undefined, "sys", "user")).rejects.toThrow("model returned an empty draft");
	});

	it("resolves modelRef over ctx.model, joins text blocks, and errors when no model is available", async () => {
		const { ctx, calls } = withCompleteSpy({
			stopReason: "stop",
			content: [
				{ type: "thinking", thinking: "ignored" },
				{ type: "text", text: "line 1" },
				{ type: "text", text: "line 2" },
			],
		});

		const text = await realDraft(ctx, "anthropic/haiku-4.5", "sys", "user");
		expect(text).toBe("line 1\nline 2");
		expect(calls[0]?.model.id).toBe("haiku-4.5");

		const noModel = withCompleteSpy({ stopReason: "stop", content: [] }, { model: undefined });
		await expect(realDraft(noModel.ctx, undefined, "sys", "user")).rejects.toThrow("no model available for drafting");
	});

	it("surfaces provider errorMessage through /merge fallback notification", async () => {
		const w = makeFake();
		w.session.user("kickoff");
		await branchHandler(w.pi, w.ctx, "opencode-check");
		w.session.assistant("done");
		w.ui.editorQueue.push(undefined);
		w.ctx.modelRegistry.complete = async () =>
			({
				stopReason: "error",
				errorMessage: "400 MissingSessionID",
				content: [],
			}) as never;

		await mergeHandler(w.pi, w.ctx, "--squash", { draft: realDraft });

		expect(w.ui.notesOf("warning").some((n) => n.includes("400 MissingSessionID"))).toBe(true);
	});
});
