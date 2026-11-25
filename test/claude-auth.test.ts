import type { Api, Model } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { shapeCliProxyClaudePayload } from "../extensions/claude-auth.ts";

function model(provider: string, id: string): Model<Api> {
	return { provider, id } as Model<Api>;
}

describe("CLIProxyAPI Claude request shaping", () => {
	it("adds the billing identity only to CLIProxyAPI Claude models", () => {
		const request = { instructions: "system prompt", input: [{ role: "user", content: "hello world" }] };
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "vendor/Claude-Sonnet"));
		expect(shaped.instructions).toContain("x-anthropic-billing-header:");
		expect(shaped.instructions).toContain("cc_entrypoint=sdk-cli;");
		expect(shaped.instructions).toContain("system prompt");
		expect(shapeCliProxyClaudePayload(request, model("other", "claude-sonnet"))).toBe(request);
		expect(shapeCliProxyClaudePayload(request, model("cliproxyapi", "gpt-5"))).toBe(request);
	});

	it("supports Responses API text blocks and does not duplicate the header", () => {
		const request = {
			instructions: "",
			input: [{ role: "user", content: [{ type: "input_text", text: "hello world" }] }],
		};
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"));
		expect(shaped.instructions).toMatch(/^x-anthropic-billing-header:/);
		expect(shapeCliProxyClaudePayload(shaped, model("cliproxyapi", "claude"))).toBe(shaped);
	});

	it("matches pi-anthropic-auth prompt shaping for the default Pi prompt", () => {
		const prompt = [
			"You are a coding assistant running inside pi, a coding agent harness.",
			"Long default preamble.",
			"<tools>\nKeep actual tool descriptions.\n\nAdditional tools may be available.\n</tools>",
			"<rules>\nHere is some useful information about the environment you are running in:\nKeep project rules.\n</rules>",
			"<docs>\nPi documentation (read only when the user asks about the harness itself.\n</docs>",
			"<project_context>\nUser-provided context remains intact.\n</project_context>",
		].join("\n\n");
		const request = {
			instructions: "",
			input: [
				{ role: "developer", content: prompt },
				{ role: "user", content: "hello" },
			],
		};
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude-haiku-5-5"));
		const shapedInput = JSON.stringify(shaped.input);
		expect(shapedInput).toContain("You are an expert coding assistant.");
		expect(shapedInput).toContain("Keep actual tool descriptions.");
		expect(shapedInput).not.toContain("Additional tools may be available.");
		expect(shapedInput).not.toContain("Pi documentation (read only");
		expect(shapedInput).toContain("Environment context you are running in:");
		expect(shapedInput).toContain("User-provided context remains intact.");
	});

	it("still shapes updates when system instructions already contain a billing header", () => {
		const header = "x-anthropic-billing-header: cc_version=2.1.323.abc;";
		const request = {
			instructions: "",
			input: [
				{
					role: "developer",
					content: `${header}\n\nUpdated system prompt section "docs":\n\n<docs>\nPi documentation (read only when the user asks about the harness itself.\n</docs>`,
				},
			],
		};
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"));
		expect(shaped.input).toEqual([{ role: "developer", content: header }]);
	});

	it("shapes mid-conversation system updates and drops removed Pi docs", () => {
		const request = {
			instructions: "",
			input: [
				{
					role: "developer",
					content:
						'Updated system prompt section "docs":\n\n<docs>\nPi documentation (read only when the user asks about the harness itself.\n</docs>',
				},
				{
					role: "developer",
					content:
						'Updated system prompt section "tools":\n\n<tools>\nActual tools.\n\nAdditional tools may be available.\n</tools>',
				},
				{ role: "user", content: "hello" },
			],
		};
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude-haiku-5-5"));
		expect(shaped.input).toHaveLength(2);
		const shapedInput = JSON.stringify(shaped.input);
		expect(shapedInput).toContain("Actual tools.");
		expect(shapedInput).not.toContain("Additional tools may be available.");
		expect(shapedInput).not.toContain("Pi documentation (read only");
	});

	it("honors the Claude Code version override and rejects malformed values", () => {
		const name = "PI_ANTHROPIC_AUTH_CLAUDE_CODE_VERSION";
		const previous = process.env[name];
		const request = { instructions: "", input: [{ role: "user", content: "hello" }] };
		try {
			process.env[name] = "2.1.999";
			expect(shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude")).instructions).toContain(
				"cc_version=2.1.999.",
			);
			process.env[name] = "latest";
			expect(() => shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"))).toThrow(
				"must be a bare X.Y.Z version",
			);
		} finally {
			if (previous === undefined) delete process.env[name];
			else process.env[name] = previous;
		}
	});

	it("leaves requests without user text unchanged", () => {
		const request = { instructions: "system", input: [] };
		expect(shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"))).toBe(request);
	});
});
