import * as assert from "assert";

import { ADAPTER_ARGS, DEBUG_TYPE, adapterArgs, resolveAttach } from "../lsp/debugConfig";
import {
	findEvaluatableExpression,
	formatBreakpointBindings,
	formatDebugJson,
	isLuceeSessionConfig,
} from "../lsp/debugHelpers";

describe("CFML debug configuration", function () {
	it("fills in an empty configuration as an attach, leaving host and port to clif", function () {
		const r = resolveAttach({}, "/work/app");
		assert.ok("config" in r);
		assert.strictEqual(r.config.type, DEBUG_TYPE);
		assert.strictEqual(r.config.request, "attach");
		assert.strictEqual(r.config.host, undefined);
		assert.strictEqual(r.config.port, undefined);
	});

	it("searches the workspace folder for templates when nothing is mapped", function () {
		const r = resolveAttach({}, "/work/app");
		assert.ok("config" in r);
		assert.deepStrictEqual(r.config.sourceRoots, ["/work/app"]);
	});

	it("leaves a mapped configuration alone", function () {
		const maps = [{ remoteRoot: "/app", localRoot: "/work/app" }];
		const r = resolveAttach({ pathMappings: maps, port: 9000, host: "cf.test" }, "/work/app");
		assert.ok("config" in r);
		assert.deepStrictEqual(r.config.pathMappings, maps);
		assert.strictEqual(r.config.sourceRoots, undefined);
		assert.strictEqual(r.config.port, 9000);
		assert.strictEqual(r.config.host, "cf.test");
	});

	it("keeps the engine override for the adapter to act on", function () {
		const r = resolveAttach({ cfmlEngine: "lucee" }, undefined);
		assert.ok("config" in r);
		assert.strictEqual(r.config.cfmlEngine, "lucee");
	});

	it("refuses launch: the server is already running", function () {
		const r = resolveAttach({ request: "launch" }, undefined);
		assert.ok("error" in r);
		assert.match(r.error, /attach/);
	});

	it("refuses a port that is not one", function () {
		for (const port of [0, 70000, 5005.5]) {
			assert.ok("error" in resolveAttach({ port }, undefined), String(port));
		}
	});

	it("starts the adapter as clif debug --dap", function () {
		assert.deepStrictEqual(ADAPTER_ARGS, ["debug", "--dap"]);
		assert.deepStrictEqual(adapterArgs({}), ["debug", "--dap"]);
	});

	it("refuses non-string host, hostName, or cfmlEngine values", function () {
		assert.ok("error" in resolveAttach({ host: 127001 as unknown as string }, undefined));
		assert.ok("error" in resolveAttach({ hostName: 127001 as unknown as string }, undefined));
		assert.ok("error" in resolveAttach({ cfmlEngine: true as unknown as string }, undefined));
		assert.deepStrictEqual(adapterArgs({ host: 127001 as unknown as string, cfmlEngine: true as unknown as string }), ["debug", "--dap"]);
		assert.deepStrictEqual(adapterArgs({ host: "   ", port: 10000 }), ["debug", "--dap", "--connect", ":10000"]);
		assert.deepStrictEqual(adapterArgs({ hostName: "lucee.local", port: 10000 }), ["debug", "--dap", "--connect", "lucee.local:10000"]);
	});

	it("hands the host and port to clif, which uses them to reach Lucee's debugger", function () {
		assert.deepStrictEqual(adapterArgs({ host: "cf.test", port: 10000 }), ["debug", "--dap", "--connect", "cf.test:10000"]);
		assert.deepStrictEqual(adapterArgs({ port: 4000 }), ["debug", "--dap", "--connect", ":4000"]);
		assert.deepStrictEqual(adapterArgs({ host: "cf.test" }), ["debug", "--dap", "--connect", "cf.test:"]);
		assert.deepStrictEqual(adapterArgs({ host: "::1", port: 10000 }), ["debug", "--dap", "--connect", "[::1]:10000"]);
		assert.deepStrictEqual(adapterArgs({ cfmlEngine: "lucee", host: "::1", port: 10000 }), ["debug", "--dap", "--engine", "lucee", "--connect", "[::1]:10000"]);
		assert.deepStrictEqual(adapterArgs({ cfmlEngine: "lucee" }), ["debug", "--dap", "--engine", "lucee"]);
	});
});

describe("CFML debug helpers", function () {
	it("extracts dotted expressions up to the hovered segment", function () {
		const line = "var x = local.user.firstName;";
		assert.deepStrictEqual(findEvaluatableExpression(line, line.indexOf("local") + 1), {
			start: 8,
			end: 13,
			expression: "local",
		});
		assert.deepStrictEqual(findEvaluatableExpression(line, line.indexOf("user") + 1), {
			start: 8,
			end: 18,
			expression: "local.user",
		});
		assert.deepStrictEqual(findEvaluatableExpression(line, line.indexOf("firstName") + 2), {
			start: 8,
			end: 28,
			expression: "local.user.firstName",
		});
	});

	it("extracts bracketed and quoted key lookups", function () {
		const line = "writeOutput(local['user'][\"first\"].name);";
		assert.strictEqual(findEvaluatableExpression(line, line.indexOf("user") + 1)?.expression, "local['user']");
		assert.strictEqual(findEvaluatableExpression(line, line.indexOf("first") + 1)?.expression, "local['user'][\"first\"]");
		assert.strictEqual(findEvaluatableExpression(line, line.indexOf("name") + 1)?.expression, "local['user'][\"first\"].name");
	});

	it("skips keywords, string literals, and direct calls", function () {
		const line = "return local.user.getName('hello');";
		assert.strictEqual(findEvaluatableExpression(line, 1), undefined);
		assert.strictEqual(findEvaluatableExpression(line, line.indexOf("getName") + 1), undefined);
		assert.strictEqual(findEvaluatableExpression(line, line.indexOf("hello") + 1), undefined);
		assert.strictEqual(findEvaluatableExpression(line, line.indexOf("user") + 1)?.expression, "local.user");
	});

	it("stops cleanly at CFML # delimiters", function () {
		const line = "<cfoutput>#rc.items[1].title#</cfoutput>";
		assert.strictEqual(findEvaluatableExpression(line, line.indexOf("title") + 1)?.expression, "rc.items[1].title");
	});

	it("formats valid and invalid JSON debug payloads", function () {
		const ok = formatDebugJson("{\"a\":1}");
		assert.strictEqual(ok.isJson, true);
		assert.strictEqual(ok.text, "{\n    \"a\": 1\n}");

		const bad = formatDebugJson("not json");
		assert.strictEqual(bad.isJson, false);
		assert.match(bad.text, /Failed to parse/);
	});

	it("formats Lucee breakpoint bindings deterministically", function () {
		const out = formatBreakpointBindings({
			breakpoints: [
				["/b.cfm", "/app/b.cfm"],
				["/a.cfm", "/app/a.cfm"],
			],
			pathTransforms: ["/local -> /app"],
			canonicalFilenames: ["/app/z.cfm", "/app/a.cfm"],
		});
		assert.ok(out.indexOf("/a.cfm") < out.indexOf("/b.cfm"));
		assert.ok(out.includes("/local -> /app"));
		assert.ok(out.indexOf("/app/a.cfm") < out.indexOf("/app/z.cfm"));

		const empty = formatBreakpointBindings({});
		assert.ok(empty.includes("<<none>>"));
	});

	it("identifies Lucee session configurations", function () {
		assert.strictEqual(isLuceeSessionConfig({ cfmlEngine: "lucee" }), true);
		assert.strictEqual(isLuceeSessionConfig({ cfmlEngine: "Lucee" }), true);
		assert.strictEqual(isLuceeSessionConfig({ cfmlEngine: "adobe" }), false);
		assert.strictEqual(isLuceeSessionConfig({}), false);
		assert.strictEqual(isLuceeSessionConfig(undefined), false);
	});
});
