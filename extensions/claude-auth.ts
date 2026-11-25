import { createHash } from "node:crypto";
import type { Api, Model } from "@earendil-works/pi-ai";

const CLAUDE_CODE_VERSION = "2.1.323";
const BILLING_MARKER = "x-anthropic-billing-header:";
const SALT = "59cf53e54c78";
const USER_TEXT_POSITIONS = [4, 7, 20] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstUserText(input: unknown): string {
	if (!Array.isArray(input)) return "";
	const firstUser = input.find((item) => isRecord(item) && item.role === "user");
	if (!isRecord(firstUser)) return "";
	const content = firstUser.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const text = content.find(
		(block) =>
			isRecord(block) && (block.type === "input_text" || block.type === "text") && typeof block.text === "string",
	);
	return isRecord(text) && typeof text.text === "string" ? text.text : "";
}

function billingHeader(userText: string): string | undefined {
	if (!userText) return undefined;
	const cch = createHash("sha256").update(userText).digest("hex").slice(0, 5);
	const sampled = USER_TEXT_POSITIONS.map((position) => userText[position] || "0").join("");
	const suffix = createHash("sha256").update(`${SALT}${sampled}${CLAUDE_CODE_VERSION}`).digest("hex").slice(0, 3);
	return `${BILLING_MARKER} cc_version=${CLAUDE_CODE_VERSION}.${suffix}; cc_entrypoint=sdk-cli; cch=${cch};`;
}

/** Applies Claude subscription identity to CLIProxyAPI's Codex-shaped request. */
type CodexRequestPayload = Record<string, unknown>;

export function shapeCliProxyClaudePayload(payload: CodexRequestPayload, model: Model<Api>): CodexRequestPayload {
	if (model.provider.toLowerCase() !== "cliproxyapi" || !model.id.toLowerCase().includes("claude")) {
		return payload;
	}
	const instructions = typeof payload.instructions === "string" ? payload.instructions : "";
	if (instructions.includes(BILLING_MARKER)) return payload;
	const header = billingHeader(firstUserText(payload.input));
	if (!header) return payload;
	return { ...payload, instructions: `${header}\n\n${instructions}`.trimEnd() };
}
