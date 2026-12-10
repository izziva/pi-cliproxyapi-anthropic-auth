import { createHash } from "node:crypto";
import type { Api, Model } from "@earendil-works/pi-ai";
import { PI_DEFAULT_PROMPT_PREFIXES } from "./constants.ts";
import { shapeAnthropicOAuthSystemPrompt, shapeSystemUpdateText } from "./system-prompt-shaping.ts";

const CLAUDE_CODE_VERSION = "2.1.323";
export const DEFAULT_CLAUDE_CODE_ENTRYPOINT = "sdk-cli";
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

function billingHeader(userText: string, entrypoint: string): string | undefined {
	if (!userText) return undefined;
	const configuredVersion = process.env[CLAUDE_CODE_VERSION_ENV]?.trim();
	const version = configuredVersion || CLAUDE_CODE_VERSION;
	if (!/^\d+\.\d+\.\d+$/.test(version)) {
		throw new Error(`${CLAUDE_CODE_VERSION_ENV} must be a bare X.Y.Z version`);
	}
	const cch = createHash("sha256").update(userText).digest("hex").slice(0, 5);
	const sampled = USER_TEXT_POSITIONS.map((position) => userText[position] || "0").join("");
	const suffix = createHash("sha256").update(`${SALT}${sampled}${version}`).digest("hex").slice(0, 3);
	return `${BILLING_MARKER} cc_version=${version}.${suffix}; cc_entrypoint=${entrypoint}; cch=${cch};`;
}

/** Applies Claude subscription identity to CLIProxyAPI's Anthropic Messages request. */
type MessagesRequestPayload = Record<string, unknown>;

export function isClaudeModelId(id: string): boolean {
	return id.toLowerCase().includes("claude");
}

function shapePiPrompt(text: string): string | undefined {
	if (!text) return text;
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

/** Shapes text blocks and returns the same array when nothing changed. */
function shapeTextBlocks(blocks: unknown[]): unknown[] {
	let changed = false;
	const shaped: unknown[] = [];
	for (const block of blocks) {
		if (
			!isRecord(block) ||
			(block.type !== "input_text" && block.type !== "text") ||
			typeof block.text !== "string"
		) {
			shaped.push(block);
			continue;
		}
		const text = shapePiPrompt(block.text);
		if (text === undefined) {
			changed = true;
			continue;
		}
		shaped.push(text === block.text ? block : { ...block, text });
		changed ||= text !== block.text;
	}
	return changed ? shaped : blocks;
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
		const content = shapeTextBlocks(item.content);
		const contentChanged = content !== item.content;
		if (contentChanged && content.length === 0 && item.output_config === undefined && item.reasoning === undefined) {
			changed = true;
			continue;
		}
		shapedItems.push(contentChanged ? { ...item, content } : item);
		changed ||= contentChanged;
	}
	return changed ? shapedItems : input;
}

export function shapeCliProxyClaudePayload(
	payload: MessagesRequestPayload,
	model: Model<Api>,
	entrypoint = DEFAULT_CLAUDE_CODE_ENTRYPOINT,
): MessagesRequestPayload {
	if (model.provider.toLowerCase() !== "cliproxyapi" || !isClaudeModelId(model.id)) return payload;
	const original =
		typeof payload.system === "string"
			? [{ type: "text", text: payload.system }]
			: Array.isArray(payload.system)
				? payload.system
				: [];
	const shapedSystem = shapeTextBlocks(original);
	// Mid-conversation updates are collapsed into `system` unless the model keeps native system messages.
	const messages = Array.isArray(payload.messages) ? shapeInputSystemMessages(payload.messages) : payload.messages;
	const hasHeader = shapedSystem.some(
		(block) => isRecord(block) && typeof block.text === "string" && block.text.includes(BILLING_MARKER),
	);
	const header = hasHeader ? undefined : billingHeader(firstUserText(messages), entrypoint);
	if (shapedSystem === original && messages === payload.messages && !header) return payload;
	const system = header ? [{ type: "text", text: header }, ...shapedSystem] : shapedSystem;
	return { ...payload, system, messages };
}
