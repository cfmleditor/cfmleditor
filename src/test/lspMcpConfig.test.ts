import * as assert from "assert";

import { MCP_PROVIDER_ID, buildMcpArgs, formatMcpLabel } from "../lsp/mcpConfig";

describe("CFML MCP configuration", function () {
	it("uses the contributed provider id", function () {
		assert.strictEqual(MCP_PROVIDER_ID, "cfmleditor.clifMcp");
	});

	it("builds args with root and optional lint/debug flags", function () {
		assert.deepStrictEqual(
			buildMcpArgs("/work/app", { allowLint: true, allowDebug: false }),
			["mcp", "--root", "/work/app", "--allow-lint"],
		);
		assert.deepStrictEqual(
			buildMcpArgs("/work/app", { allowLint: true, allowDebug: true }),
			["mcp", "--root", "/work/app", "--allow-lint", "--allow-debug"],
		);
		assert.deepStrictEqual(
			buildMcpArgs(undefined, { allowLint: false, allowDebug: false }),
			["mcp"],
		);
	});

	it("includes folder name in label only for multi-root workspaces", function () {
		assert.strictEqual(formatMcpLabel(undefined, 0), "CFML (clif)");
		assert.strictEqual(formatMcpLabel("app", 1), "CFML (clif)");
		assert.strictEqual(formatMcpLabel("api", 2), "CFML (clif) - api");
	});
});
