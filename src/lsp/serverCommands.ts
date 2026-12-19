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
