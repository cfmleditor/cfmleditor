import * as assert from "assert";

import { ADAPTER_ARGS, DEBUG_TYPE, adapterArgs, resolveAttach } from "../lsp/debugConfig";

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
