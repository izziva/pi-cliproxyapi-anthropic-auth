// Ported from gotgenes/pi-anthropic-auth: checks that the strings in extensions/constants.ts
// still match the prompt built by the installed pi.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	PI_DEFAULT_PROMPT_PREFIXES,
	PI_DOCS_SECTION_ANCHORS,
	PI_OWNED_SECTIONS,
	PI_TOOLS_FILLER_ANCHORS,
} from "../extensions/constants.ts";
import { parseSystemPromptChunks, renderSystemPromptChunks } from "../extensions/system-prompt-sections.ts";
import { _resetShapingWarnings, shapeSystemBlocks } from "../extensions/system-prompt-shaping.ts";
// buildSystemPrompt is not in pi's exports map; a filesystem path bypasses it. If pi moves the
// file this test must fail, because the anchors can no longer be verified.
import { buildSystemPrompt } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js";

const built = buildSystemPrompt({
	cwd: "/tmp/project",
	selectedTools: ["read", "bash"],
	toolSnippets: { read: "Read file contents", bash: "Execute bash commands" },
	promptGuidelines: ["Extension guideline."],
	appendSystemPrompt: "Appended note.",
	contextFiles: [{ path: "/tmp/project/AGENTS.md", content: "Project instruction." }],
});
const chunks = parseSystemPromptChunks(built);
const sectionBody = (name: string): string => chunks.find((chunk) => chunk.name === name)?.body ?? "";

describe("installed pi prompt drift", () => {
	beforeEach(() => _resetShapingWarnings());
	afterEach(() => {
		vi.restoreAllMocks();
		_resetShapingWarnings();
	});

	it("still matches the known preamble, sections and anchors", () => {
		expect(PI_DEFAULT_PROMPT_PREFIXES.some((prefix) => built.startsWith(prefix))).toBe(true);
		expect(chunks[0].name).toBeNull();
		expect(chunks.map((chunk) => chunk.name)).toEqual(expect.arrayContaining([...PI_OWNED_SECTIONS]));
		expect(PI_DOCS_SECTION_ANCHORS.some((anchor) => sectionBody("docs").includes(anchor))).toBe(true);
		expect(PI_TOOLS_FILLER_ANCHORS.some((anchor) => sectionBody("tools").includes(anchor))).toBe(true);
	});

	it("parses and renders without changing a byte", () => {
		expect(renderSystemPromptChunks(chunks)).toBe(built);
	});

	it("shapes the prompt without warnings and keeps everything that is not pi's", () => {
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const shaped = shapeSystemBlocks([{ type: "text", text: built }])[0].text;

		expect(stderr).not.toHaveBeenCalled();
		expect(shaped).toMatch(/^You are an expert coding assistant\.\n/);
		for (const removed of [...PI_DEFAULT_PROMPT_PREFIXES, ...PI_TOOLS_FILLER_ANCHORS, "Pi documentation", "docs>"]) {
			expect(shaped).not.toContain(removed);
		}
		for (const kept of [
			"- read: Read file contents",
			"- bash: Execute bash commands",
			"- Extension guideline.",
			"Appended note.",
			"Project instruction.",
		]) {
			expect(shaped).toContain(kept);
		}
		expect(shaped.endsWith("<cwd>\n/tmp/project\n</cwd>")).toBe(true);
		// An orphaned section tag would show up as a second untagged chunk.
		expect(parseSystemPromptChunks(shaped).filter((chunk) => chunk.name === null)).toHaveLength(1);
	});
});
