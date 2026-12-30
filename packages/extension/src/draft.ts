/**
 * Decision-record drafting via the branch's own model (F2.2), through pi's
 * public model registry — pi owns auth (API keys, OAuth, provider config), so
 * this no longer fetches credentials and calls pi-ai's complete() itself.
 */

import type { DraftFn, ModelLike } from "./adapter.ts";
import { resolveModel } from "./adapter.ts";

export const DRAFT_SYSTEM_PROMPT = [
	"You write terse engineering decision records for a coding-agent session.",
	"Output ONLY the markdown record, no preamble. Target 1,000–2,000 tokens.",
	"Be specific: real file paths, real failure modes, real numbers from the transcript.",
].join("\n");

// Matches pi's PI_ATTRIBUTION so providers like opencode-go receive x-opencode-client
// without adding a runtime dependency on @earendil-works/pi-ai.
const DRAFT_IDENTITY = {
	attribution: { name: "pi", url: "https://pi.dev", categories: ["cli-agent"] },
};

export const realDraft: DraftFn = async (ctx, modelRef, system, user) => {
	const model: ModelLike | undefined = (modelRef ? resolveModel(ctx, modelRef) : undefined) ?? ctx.model;
	if (!model) throw new Error("no model available for drafting");
	const sessionId = ctx.sessionManager.getSessionId?.() || undefined;
	const response = await ctx.modelRegistry.complete(
		model,
		{
			systemPrompt: system,
			messages: [{ role: "user", content: [{ type: "text", text: user }], timestamp: Date.now() }],
		},
		{ ...(sessionId ? { sessionId } : {}), identity: DRAFT_IDENTITY },
	);
	if (response.stopReason === "error" || response.stopReason === "aborted") {
		throw new Error(response.errorMessage?.trim() || `model returned ${response.stopReason}`);
	}
	const text = (response.content as { type: string; text?: string }[])
		.filter((b) => b.type === "text")
		.map((b) => b.text ?? "")
		.join("\n")
		.trim();
	if (!text) throw new Error("model returned an empty draft");
	return text;
};

export function draftUserPrompt(branchName: string, template: string, serialized: string, extra?: string): string {
	return [
		`Squash-merge the branch "${branchName}" into a decision record using EXACTLY this template:`,
		"",
		template,
		extra ? `Additional instructions from the user: ${extra}` : "",
		"",
		"Branch transcript (tool outputs truncated):",
		"---",
		serialized,
		"---",
	]
		.filter(Boolean)
		.join("\n");
}
