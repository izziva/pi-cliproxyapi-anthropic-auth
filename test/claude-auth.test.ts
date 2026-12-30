import type { Api, Model } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { shapeCliProxyClaudePayload } from "../extensions/claude-auth.ts";
import { _resetShapingWarnings } from "../extensions/system-prompt-shaping.ts";

function model(provider: string, id: string): Model<Api> {
	return { provider, id } as Model<Api>;
}

const PI_DOCS_UPDATE =
	'Updated system prompt section "docs":\n\n<docs>\nPi documentation (read only when the user asks about the harness itself.\n</docs>';

describe("CLIProxyAPI Claude Messages request shaping", () => {
	it("adds the billing identity as the first system block only for Claude models, whatever the provider id", () => {
		const request = { system: "system prompt", messages: [{ role: "user", content: "hello world" }] };
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "vendor/Claude-Sonnet"));
		const system = shaped.system as Array<{ type: string; text: string }>;
		expect(system).toHaveLength(2);
		expect(system[0].type).toBe("text");
		expect(system[0].text).toMatch(/^x-anthropic-billing-header: cc_version=2\.1\.323\.[0-9a-f]{3}; /);
		expect(system[0].text).toContain("cc_entrypoint=sdk-cli;");
		expect(system[1]).toEqual({ type: "text", text: "system prompt" });
		expect(shaped.messages).toBe(request.messages);
		expect(shapeCliProxyClaudePayload(request, model("cpa-responses", "claude-sonnet")).system).toEqual(system);
		expect(shapeCliProxyClaudePayload(request, model("cliproxyapi", "gpt-5"))).toBe(request);
	});

	it("supports text-block system arrays, keeps cache_control, and does not duplicate the header", () => {
		const request = {
			system: [{ type: "text", text: "system prompt", cache_control: { type: "ephemeral" } }],
			messages: [{ role: "user", content: [{ type: "text", text: "hello world" }] }],
		};
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"));
		const system = shaped.system as Array<{ text: string }>;
		expect(system[0].text).toMatch(/^x-anthropic-billing-header:/);
		expect(system[1]).toEqual(request.system[0]);
		expect(shapeCliProxyClaudePayload(shaped, model("cliproxyapi", "claude"))).toBe(shaped);
	});

	it("creates the system array when the request has none", () => {
		const request = { messages: [{ role: "user", content: "hello" }] };
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"));
		expect(shaped.system).toEqual([{ type: "text", text: expect.stringMatching(/^x-anthropic-billing-header:/) }]);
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
		const request = { system: [{ type: "text", text: prompt }], messages: [{ role: "user", content: "hello" }] };
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude-haiku-5-5"));
		const shapedSystem = JSON.stringify(shaped.system);
		expect(shapedSystem).toContain("You are an expert coding assistant.");
		expect(shapedSystem).toContain("Keep actual tool descriptions.");
		expect(shapedSystem).not.toContain("Additional tools may be available.");
		expect(shapedSystem).not.toContain("Pi documentation (read only");
		expect(shapedSystem).toContain("Environment context you are running in:");
		expect(shapedSystem).toContain("User-provided context remains intact.");
	});

	it("warns once when Pi's own prompt opens with an unknown preamble", () => {
		const prompt =
			"A reworded preamble.\n\n<tools>\n- read: Read\n</tools>\n\n<rules>\n- Be concise\n</rules>\n\n<docs>\nDocs\n</docs>";
		const request = { system: prompt, messages: [{ role: "user", content: "hello" }] };
		_resetShapingWarnings();
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		try {
			const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"));
			shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"));
			expect((shaped.system as unknown[])[1]).toEqual({ type: "text", text: prompt });
			expect(stderr).toHaveBeenCalledTimes(1);
			expect(stderr).toHaveBeenCalledWith(expect.stringContaining("PI_DEFAULT_PROMPT_PREFIXES"));
		} finally {
			stderr.mockRestore();
			_resetShapingWarnings();
		}
	});

	it("still shapes updates when the system already contains a billing header", () => {
		const header = "x-anthropic-billing-header: cc_version=2.1.323.abc;";
		const request = {
			system: [{ type: "text", text: `${header}\n\n${PI_DOCS_UPDATE}` }],
			messages: [{ role: "user", content: "hello" }],
		};
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"));
		expect(shaped.system).toEqual([{ type: "text", text: header }]);
	});

	it("shapes native mid-conversation system messages and drops removed Pi docs", () => {
		const request = {
			system: "x-anthropic-billing-header: cc_version=2.1.323.abc;",
			messages: [
				{ role: "system", content: [{ type: "text", text: PI_DOCS_UPDATE }] },
				{
					role: "system",
					content: [
						{
							type: "text",
							text: 'Updated system prompt section "tools":\n\n<tools>\nActual tools.\n\nAdditional tools may be available.\n</tools>',
						},
					],
				},
				{ role: "user", content: "hello" },
			],
		};
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude-haiku-5-5"));
		expect(shaped.messages).toHaveLength(2);
		const shapedMessages = JSON.stringify(shaped.messages);
		expect(shapedMessages).toContain("Actual tools.");
		expect(shapedMessages).not.toContain("Additional tools may be available.");
		expect(shapedMessages).not.toContain("Pi documentation (read only");
	});

	it("honors the Claude Code version override and rejects malformed values", () => {
		const name = "PI_ANTHROPIC_AUTH_CLAUDE_CODE_VERSION";
		const previous = process.env[name];
		const request = { system: "", messages: [{ role: "user", content: "hello" }] };
		try {
			process.env[name] = "2.1.999";
			expect(JSON.stringify(shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude")).system)).toContain(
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

	it("uses the configured billing entrypoint label", () => {
		const request = { system: "", messages: [{ role: "user", content: "hello" }] };
		const shaped = shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"), "cli");
		expect(JSON.stringify(shaped.system)).toContain("cc_entrypoint=cli;");
	});

	it("leaves requests without user text unchanged", () => {
		const request = { system: "system", messages: [] };
		expect(shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"))).toBe(request);
	});
});
