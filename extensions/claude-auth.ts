import { createHash } from "node:crypto";
import type { Api, Model } from "@earendil-works/pi-ai";
import { PI_DEFAULT_PROMPT_PREFIXES } from "./constants.ts";
import { shapeAnthropicOAuthSystemPrompt, shapeSystemUpdateText } from "./system-prompt-shaping.ts";

const CLAUDE_CODE_VERSION = "2.1.323";
const CLAUDE_CODE_VERSION_ENV = "PI_ANTHROPIC_AUTH_CLAUDE_CODE_VERSION";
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
	const configuredVersion = process.env[CLAUDE_CODE_VERSION_ENV]?.trim();
	const version = configuredVersion || CLAUDE_CODE_VERSION;
	if (!/^\d+\.\d+\.\d+$/.test(version)) {
		throw new Error(`${CLAUDE_CODE_VERSION_ENV} must be a bare X.Y.Z version`);
	}
	const cch = createHash("sha256").update(userText).digest("hex").slice(0, 5);
	const sampled = USER_TEXT_POSITIONS.map((position) => userText[position] || "0").join("");
	const suffix = createHash("sha256").update(`${SALT}${sampled}${version}`).digest("hex").slice(0, 3);
	return `${BILLING_MARKER} cc_version=${version}.${suffix}; cc_entrypoint=sdk-cli; cch=${cch};`;
}

/** Applies Claude subscription identity to CLIProxyAPI's Codex-shaped request. */
type CodexRequestPayload = Record<string, unknown>;

function shapePiPrompt(text: string): string | undefined {
	if (!text || text.startsWith(BILLING_MARKER)) return text;
	if (
		/(?:^|\n\n)(?:Updated system prompt section "[a-z][a-z0-9_-]*":\n\n|Removed system prompt section "[a-z][a-z0-9_-]*"\.)/m.test(
			text,
		)
	) {
		return shapeSystemUpdateText(text);
	}
	if (!PI_DEFAULT_PROMPT_PREFIXES.some((prefix) => text.includes(prefix))) return text;
	return shapeAnthropicOAuthSystemPrompt(text);
}

function shapeInputSystemMessages(input: unknown[]): unknown[] {
	let changed = false;
	const shapedItems: unknown[] = [];
	for (const item of input) {
		if (!isRecord(item) || (item.role !== "developer" && item.role !== "system")) {
			shapedItems.push(item);
			continue;
		}
		if (typeof item.content === "string") {
			const content = shapePiPrompt(item.content);
			if (content === undefined && item.output_config === undefined && item.reasoning === undefined) {
				changed = true;
				continue;
			}
			if (content !== item.content) {
				shapedItems.push({ ...item, content: content ?? "" });
				changed = true;
			} else shapedItems.push(item);
			continue;
		}
		if (!Array.isArray(item.content)) {
			shapedItems.push(item);
			continue;
		}
		let contentChanged = false;
		const content: unknown[] = [];
		for (const block of item.content) {
			if (
				!isRecord(block) ||
				(block.type !== "input_text" && block.type !== "text") ||
				typeof block.text !== "string"
			) {
				content.push(block);
				continue;
			}
			const text = shapePiPrompt(block.text);
			if (text === undefined) {
				contentChanged = true;
				continue;
			}
			content.push(text === block.text ? block : { ...block, text });
			contentChanged ||= text !== block.text;
		}
		if (contentChanged && content.length === 0 && item.output_config === undefined && item.reasoning === undefined) {
			changed = true;
			continue;
		}
		shapedItems.push(contentChanged ? { ...item, content } : item);
		changed ||= contentChanged;
	}
	return changed ? shapedItems : input;
}

export function shapeCliProxyClaudePayload(payload: CodexRequestPayload, model: Model<Api>): CodexRequestPayload {
	if (model.provider.toLowerCase() !== "cliproxyapi" || !model.id.toLowerCase().includes("claude")) {
		return payload;
	}
	const instructions = typeof payload.instructions === "string" ? payload.instructions : "";
	const shapedInstructions = shapePiPrompt(instructions);
	const input = Array.isArray(payload.input) ? shapeInputSystemMessages(payload.input) : payload.input;
	const shapedPayload =
		shapedInstructions === instructions && input === payload.input
			? payload
			: { ...payload, instructions: shapedInstructions, input };
	if (instructions.includes(BILLING_MARKER)) return shapedPayload;
	const header = billingHeader(firstUserText(input));
	if (!header) return shapedPayload;
	return { ...shapedPayload, instructions: `${header}\n\n${shapedInstructions}`.trimEnd() };
}
