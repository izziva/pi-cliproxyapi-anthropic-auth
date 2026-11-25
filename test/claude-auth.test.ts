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

	it("leaves requests without user text unchanged", () => {
		const request = { instructions: "system", input: [] };
		expect(shapeCliProxyClaudePayload(request, model("cliproxyapi", "claude"))).toBe(request);
	});
});
