/**
 * The language server's own commands, as Command Palette entries.
 *
 * The server advertises its commands through `workspace/executeCommand`, and the
 * language client registers each one with VS Code, but a registered command is
 * not listed in the Command Palette unless the extension declares it. Before
 * these entries, explaining a call's resolution, the export reports and the
 * index views could only be reached through a code action or not at all.
 *
 * This module holds no VS Code import, so the table and the arguments it builds
 * can be tested on their own.
 */

/** What a command sends the server, besides its name. */
export type ServerCommandArgs =
	/** nothing */
	| "none"
	/** the active document's URI */
	| "document"
	/** the active document's URI and the cursor's 0-based line */
	| "line";

export interface ServerCommand {
	/** The extension's command id, as package.json declares it. */
	readonly id: string;
	/** The palette title, after the "CFML" category. */
	readonly title: string;
	/**
	 * The server's command. Sent under its cfmleditor. name, which every server
	 * runs: clif maps it to the clif. name, and a server from before the rename
	 * knows only that one.
	 */
	readonly server: string;
	readonly args: ServerCommandArgs;
	/**
	 * Whether the server's answer is text worth keeping. The server shows it as
	 * a notification too, which VS Code folds to a line or two, so the whole of
	 * it also goes to the CFML LSP output channel.
	 */
	readonly showsText: boolean;
	/** What to say once the server accepts a command that reports nothing itself. */
	readonly started?: string;
}

export const SERVER_COMMANDS: readonly ServerCommand[] = [
	{
		id: "cfml.explainCall",
		title: "Explain Call Resolution on This Line",
		server: "cfmleditor.explainCall",
		args: "line",
		showsText: true,
	},
	{
		id: "cfml.showFileIndex",
		title: "Show What the Server Indexed for This File",
		server: "cfmleditor.showFileIndex",
		args: "document",
		showsText: true,
	},
	{
		id: "cfml.showResolvers",
		title: "Show Mappings and Component Resolvers",
		server: "cfmleditor.showResolvers",
		args: "none",
		showsText: true,
	},
	{
		id: "cfml.showServerStatus",
		title: "Show Language Server Status",
		server: "cfmleditor.showConnections",
		args: "none",
		showsText: true,
	},
	{
		id: "cfml.reindexWorkspace",
		title: "Reindex Workspace",
		server: "cfmleditor.reindex",
		args: "none",
		showsText: false,
		started: "CFML: reindexing the workspace.",
	},
	{
		id: "cfml.scanWorkspace",
		title: "Scan Workspace for Parse Errors",
		server: "cfmleditor.scanWorkspace",
		args: "none",
		showsText: false,
	},
	{
		id: "cfml.exportUnresolved",
		title: "Write Unresolved Calls Report",
		server: "cfmleditor.exportUnresolved",
		args: "none",
		showsText: false,
	},
	{
		id: "cfml.exportLint",
		title: "Write Lint Report",
		server: "cfmleditor.exportLint",
		args: "none",
		showsText: false,
	},
	{
		id: "cfml.exportDependencies",
		title: "Export Dependency Graph of This File",
		server: "cfmleditor.exportDeps",
		args: "document",
		showsText: false,
	},
];

/** Where the cursor is, as much of it as a command needs. */
export interface ActiveDocument {
	/** The document's URI, as VS Code writes it. */
	readonly uri: string;
	/** The cursor's 0-based line. */
	readonly line: number;
}

/**
 * The arguments a command sends the server.
 * @param command the command
 * @param active the active document, if there is one
 * @returns the arguments, or undefined when the command needs a document and none is open
 */
export function serverCommandArguments(command: ServerCommand, active: ActiveDocument | undefined): unknown[] | undefined {
	switch (command.args) {
		case "none":
			return [];
		case "document":
			return active ? [active.uri] : undefined;
		case "line":
			return active ? [active.uri, active.line] : undefined;
	}
}

/**
 * The dotted name around a column, such as `models.user.User` in
 * `new models.user.User()`: a default for a prompt that asks for a component's
 * dot-path. Dots at either end are dropped, so a cursor after `obj.` gives `obj`.
 * @param line the line's text
 * @param character the cursor's 0-based column
 * @returns the name, or "" when the cursor is not on one
 */
export function dottedNameAt(line: string, character: number): string {
	const part = /[\w$.]/;
	let start = Math.min(Math.max(character, 0), line.length);
	let end = start;

	while (start > 0 && part.test(line[start - 1])) {
		start--;
	}
	while (end < line.length && part.test(line[end])) {
		end++;
	}

	return line.slice(start, end).replace(/^\.+|\.+$/g, "");
}

/** One entry of the server's clif.searchDocs answer. */
export interface DocSummary {
	readonly name: string;
	/** "tag" or "function" */
	readonly type: string;
	readonly description: string;
	readonly syntax?: string;
}

/** The server's clif.docEntry answer, as far as the extension reads it. */
export interface DocDetail extends DocSummary {
	/** The entry as the server's hover documents it. */
	readonly markdown: string;
}

/**
 * A doc entry as a page of its own. The server's Markdown is written for hover,
 * where the name and syntax are already on screen, so the page puts them first.
 * @param detail the server's clif.docEntry answer
 * @returns the page's Markdown
 */
export function docPage(detail: DocDetail): string {
	const title = detail.type === "tag" ? `<${detail.name}>` : `${detail.name}()`;
	const parts = [`# ${title.replace(/[<>]/g, c => (c === "<" ? "&lt;" : "&gt;"))}`];

	if (detail.syntax) {
		parts.push("```cfml\n" + detail.syntax + "\n```");
	}

	parts.push(detail.markdown);

	return parts.join("\n\n");
}
