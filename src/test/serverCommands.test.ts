import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { SERVER_COMMANDS, docPage, dottedNameAt, serverCommandArguments } from "../lsp/serverCommands";

interface Pkg {
	contributes: {
		commands: { command: string; title: string; category?: string }[];
		menus: { commandPalette: { command: string; when?: string }[] };
	};
}

/**
 * Reads the extension's package.json.
 * @returns the parsed manifest
 */
function manifest(): Pkg {
	const pkgPath = path.resolve(__dirname, "..", "..", "package.json");
	return JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Pkg;
}

describe("Language server commands in the Command Palette", function () {
	// A command registered but not declared is invisible: the palette lists only
	// what package.json declares. That is how the server's own commands came to
	// be unreachable, so each table entry is held to its declaration.
	it("declares every command, under the CFML category, with the table's title", function () {
		const declared = new Map(manifest().contributes.commands.map(c => [c.command, c]));
		for (const command of SERVER_COMMANDS) {
			const d = declared.get(command.id);
			assert.ok(d, `${command.id} is not declared in contributes.commands`);
			assert.strictEqual(d.category, "CFML", command.id);
			assert.strictEqual(d.title, command.title, command.id);
		}
	});

	it("lists a command only while the language server is enabled, and one that needs a file only in one", function () {
		const when = new Map(manifest().contributes.menus.commandPalette.map(m => [m.command, m.when ?? ""]));
		for (const command of SERVER_COMMANDS) {
			const w = when.get(command.id);
			assert.ok(w !== undefined, `${command.id} has no commandPalette entry`);
			assert.match(w, /config\.cfml\.lsp\.enabled/, command.id);
			assert.strictEqual(/editorLangId/.test(w), command.args !== "none", `${command.id}: ${w}`);
		}
	});

	it("sends each command under its cfmleditor. name, which every server version runs", function () {
		for (const command of SERVER_COMMANDS) {
			assert.match(command.server, /^cfmleditor\.[A-Za-z]+$/, command.id);
		}
	});

	it("has one entry per command id", function () {
		const ids = SERVER_COMMANDS.map(c => c.id);
		assert.strictEqual(new Set(ids).size, ids.length);
	});

	it("builds each command's arguments from the active document", function () {
		const active = { uri: "file:///w/a.cfc", line: 7 };
		const byArgs = (a: string) => SERVER_COMMANDS.find(c => c.args === a)!;

		assert.deepStrictEqual(serverCommandArguments(byArgs("none"), active), []);
		assert.deepStrictEqual(serverCommandArguments(byArgs("none"), undefined), []);
		assert.deepStrictEqual(serverCommandArguments(byArgs("document"), active), ["file:///w/a.cfc"]);
		assert.deepStrictEqual(serverCommandArguments(byArgs("line"), active), ["file:///w/a.cfc", 7]);
		assert.strictEqual(serverCommandArguments(byArgs("document"), undefined), undefined);
		assert.strictEqual(serverCommandArguments(byArgs("line"), undefined), undefined);
	});

	// The two commands that prompt for their input are written out rather than
	// tabled, so they are held to their declarations here.
	it("declares the prompting commands, listed only while the server is enabled", function () {
		const pkg = manifest();
		const when = new Map(pkg.contributes.menus.commandPalette.map(m => [m.command, m.when ?? ""]));
		for (const id of ["cfml.resolveComponentPath", "cfml.searchDocs"]) {
			const d = pkg.contributes.commands.find(c => c.command === id);
			assert.ok(d, `${id} is not declared`);
			assert.strictEqual(d.category, "CFML", id);
			assert.match(when.get(id) ?? "", /config\.cfml\.lsp\.enabled/, id);
		}
	});
});

describe("The dotted name under the cursor", function () {
	const line = "obj = new models.user.User(id);";

	it("takes the whole dot-path wherever the cursor is in it", function () {
		for (const col of [10, 16, 17, 22, 26]) {
			assert.strictEqual(dottedNameAt(line, col), "models.user.User", `column ${col}`);
		}
	});

	it("drops a trailing dot, as when the cursor follows one", function () {
		assert.strictEqual(dottedNameAt("x = obj.", 8), "obj");
	});

	it("is empty off a name, and at either end of the line", function () {
		assert.strictEqual(dottedNameAt(line, 5), "");
		assert.strictEqual(dottedNameAt("", 0), "");
		assert.strictEqual(dottedNameAt("a.b", 99), "a.b");
		assert.strictEqual(dottedNameAt("a.b", -3), "a.b");
	});
});

describe("A documentation page", function () {
	it("heads the hover text with the entry's name and syntax", function () {
		const page = docPage({ name: "arrayAppend", type: "function", description: "", syntax: "arrayAppend(array, value)", markdown: "Appends." });
		assert.strictEqual(page, "# arrayAppend()\n\n```cfml\narrayAppend(array, value)\n```\n\nAppends.");
	});

	it("writes a tag's angle brackets so Markdown shows them", function () {
		const page = docPage({ name: "cfquery", type: "tag", description: "", markdown: "Runs SQL." });
		assert.strictEqual(page, "# &lt;cfquery&gt;\n\nRuns SQL.");
	});
});
