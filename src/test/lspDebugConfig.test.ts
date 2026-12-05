import * as assert from "assert";

import { ADAPTER_ARGS, DEBUG_TYPE, resolveAttach } from "../lsp/debugConfig";

describe("CFML debug configuration", function () {
	it("fills in an empty configuration as an attach to localhost:5005", function () {
		const r = resolveAttach({}, "/work/app");
		assert.ok("config" in r);
		assert.strictEqual(r.config.type, DEBUG_TYPE);
		assert.strictEqual(r.config.request, "attach");
		assert.strictEqual(r.config.host, "localhost");
		assert.strictEqual(r.config.port, 5005);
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
	});
});
