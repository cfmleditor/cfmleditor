import {
	commands, ConfigurationChangeEvent, Disposable, DocumentSelector, Extension, ExtensionContext, extensions,
	FileSystemWatcher, IndentAction, LanguageConfiguration, languages, TextDocument, Uri, window, workspace,
} from "vscode";
import { GatedRegistration } from "./lsp/gatedRegistration";
import { supportsNativeLsp } from "./lsp/cfmlLspClient";
import { COMPONENT_FILE_GLOB } from "./entities/component";
import { decreasingIndentingTags, goToMatchingTag, nonIndentingTags } from "./entities/tag";
import { cacheComponentFromDocument, clearCachedComponent, removeApplicationVariables, cacheComponentFromUri, cacheApplicationFromDocument, hasComponent } from "./features/cachedEntities";
import CFMLDocumentColorProvider from "./features/colorProvider";
import { foldAllFunctions, showApplicationDocument, refreshGlobalDefinitionCache, refreshWorkspaceDefinitionCache, insertSnippet, copyPackage, generateCodeMap, showCodeMapStats, runServerCommand, resolveComponentPath, searchDocs } from "./features/commands";
import { SERVER_COMMANDS } from "./lsp/serverCommands";
import { cfmlCommentRules, toggleBlockComment, toggleLineComment } from "./features/comment";
import CFMLCompletionItemProvider from "./features/completionItemProvider";
import CFMLDefinitionProvider from "./features/definitionProvider";
import DocBlockCompletions from "./features/docBlocker/docCompletionProvider";
import CFMLDocumentLinkProvider from "./features/documentLinkProvider";
import CFMLDocumentSymbolProvider from "./features/documentSymbolProvider";
import CFMLHoverProvider from "./features/hoverProvider";
import ParameterInlayHintsProvider from "./features/parameterInlayHintsProvider";
import CFMLSelectionRangeProvider from "./features/selectionRangeProvider";
import CFMLSignatureHelpProvider from "./features/signatureHelpProvider";
import CFMLTypeDefinitionProvider from "./features/typeDefinitionProvider";
import CFMLWorkspaceSymbolProvider from "./features/workspaceSymbolProvider";
import CFDocsService from "./utils/cfdocs/cfDocsService";
import { APPLICATION_CFM_GLOB, clearDocumentContextRangesCache, isApplicationFile, isCfcUri, shouldExcludeDocument } from "./utils/contextUtil";
import { handleContentChanges } from "./features/autoclose";
import { detectUntitledLanguage } from "./features/untitledLanguageDetection";
// import { CFMLFlatPackageProvider } from "./views/components";

export const LANGUAGE_ID: string = "cfml";
export const LANGUAGE_CFS_ID: string = "cfs";

export const UNWANTED_EXTENSIONS: string[] = [
	"formulahendry.auto-close-tag",
	"KamasamaK.vscode-cflint",
	"KamasamaK.vscode-cfml",
	"ilich8086.ColdFusion",
	"Codegyan.auto-closing-tags",
	"trst.cfml-comment-tags",
];

export const DOCUMENT_SELECTOR = [
	{ language: LANGUAGE_ID },
	{ language: LANGUAGE_CFS_ID },
] satisfies DocumentSelector;

export let extensionContext: ExtensionContext;
let bulkCaching: boolean = false;
let currentConfigIsTag: boolean = false;

export type api = {
	isBulkCaching(): boolean;
};

/**
 * This method is called when the extension is activated.
 * @param context The context object for this extension.
 * @returns
 */
/**
 * The extension's own language providers, held here rather than in the
 * extension's subscriptions so they can be dropped while the server is running.
 *
 * VS Code merges the results of every registered provider, so with both live a
 * completion list comes back doubled, go-to-definition offers two entries for
 * one symbol, and two hover cards stack. Worse than the noise, the two disagree:
 * these resolve component paths from `cfml.mappings` in VS Code settings, the
 * server from the project's own `.clif.json` (or `.cfmleditor.json`), and nothing in a merged
 * result says which produced which half.
 *
 * All of them stand down, not only the seven the server currently answers. The
 * rule is that enabling the server hands it the language, which is a rule a
 * reader can hold; "all except type definition, docblock completion and
 * document colours" is a list that has to be rechecked against the server's
 * capabilities every time either side changes. The cost is those three
 * capabilities going quiet until the server grows them.
 */
const ownProviders = new GatedRegistration(registerOwnProviders);

/**
 * Registers the extension's own language providers.
 * @returns their disposables, in registration order
 */
function registerOwnProviders(): Disposable[] {
	return [
		languages.registerHoverProvider(DOCUMENT_SELECTOR, new CFMLHoverProvider()),
		registerOutlineProvider(),
		languages.registerSignatureHelpProvider(DOCUMENT_SELECTOR, new CFMLSignatureHelpProvider(), "(", ","),
		languages.registerInlayHintsProvider(DOCUMENT_SELECTOR, new ParameterInlayHintsProvider()),
		languages.registerDocumentLinkProvider(DOCUMENT_SELECTOR, new CFMLDocumentLinkProvider()),
		languages.registerWorkspaceSymbolProvider(new CFMLWorkspaceSymbolProvider()),
		languages.registerCompletionItemProvider(DOCUMENT_SELECTOR, new CFMLCompletionItemProvider(), "."),
		languages.registerCompletionItemProvider(DOCUMENT_SELECTOR, new DocBlockCompletions(), "*", "@", "."),
		languages.registerDefinitionProvider(DOCUMENT_SELECTOR, new CFMLDefinitionProvider()),
		languages.registerTypeDefinitionProvider(DOCUMENT_SELECTOR, new CFMLTypeDefinitionProvider()),
		languages.registerColorProvider(DOCUMENT_SELECTOR, new CFMLDocumentColorProvider()),
		languages.registerSelectionRangeProvider(DOCUMENT_SELECTOR, new CFMLSelectionRangeProvider()),
	];
}

/**
 * Registers the Outline provider and invalidates cached symbols when its setting changes.
 * @returns A disposable for the current registration and its configuration listener.
 */
function registerOutlineProvider(): Disposable {
	const provider = new CFMLDocumentSymbolProvider();
	let registration = languages.registerDocumentSymbolProvider(DOCUMENT_SELECTOR, provider);
	const listener = workspace.onDidChangeConfiguration((event) => {
		if (event.affectsConfiguration("cfml.outline.showImplicitFunctions")) {
			registration.dispose();
			registration = languages.registerDocumentSymbolProvider(DOCUMENT_SELECTOR, provider);
		}
	});
	return Disposable.from(listener, new Disposable(() => {
		registration.dispose();
	}));
}

/**
 * The workspace-wide half of this extension's component cache: the bulk scan of
 * every `.cfc` at startup, and the two watchers that keep it current.
 *
 * It stands down while the server is answering, for the reason the providers do.
 * The server keeps an index of exactly these files, maintained by
 * `didOpen`/`didChange`/`didSave` and `workspace/didChangeWatchedFiles`, so a
 * second copy is a second full parse of every component in the workspace and a
 * second watcher over the same glob — on a large workspace, thousands of files
 * read to answer nothing, since every provider that reads the cache has already
 * stood down.
 *
 * What does *not* stand down is caching the documents the user has open, below.
 * The comment-toggle commands ask the cache whether a `.cfc` is script-syntax to
 * choose `//` over `<!--- --->`, and those commands stay registered whatever the
 * server is doing. Standing the whole cache down would leave them silently
 * picking tag comments inside every script component — a wrong answer rather
 * than an absent one.
 */
const ownCaching = new GatedRegistration(
	registerOwnCaching,
	// Taking it up again runs the scan, because the watchers only keep current
	// what something filled first: a server that dies mid-session otherwise hands
	// the workspace back to providers reading an empty cache, which answers "no
	// such component" rather than declining to answer.
	async () => {
		await commands.executeCommand("cfml.refreshWorkspaceDefinitionCache");
	},
);

/**
 * Registers the workspace-wide cache: the two file-system watchers.
 * @returns their disposables
 */
function registerOwnCaching(): Disposable[] {
	const componentWatcher: FileSystemWatcher = workspace.createFileSystemWatcher(COMPONENT_FILE_GLOB, false, true, false);
	componentWatcher.onDidCreate((componentUri: Uri) => {
		if (shouldExcludeDocument(componentUri)) {
			return;
		}

		void cacheComponentFromUri(componentUri, undefined);
	});
	componentWatcher.onDidDelete((componentUri: Uri) => {
		if (shouldExcludeDocument(componentUri)) {
			return;
		}

		clearCachedComponent(componentUri);

		if (isApplicationFile(componentUri)) {
			removeApplicationVariables(componentUri);
		}
	});

	const applicationCfmWatcher: FileSystemWatcher = workspace.createFileSystemWatcher(APPLICATION_CFM_GLOB, false, true, false);
	applicationCfmWatcher.onDidCreate((applicationUri: Uri) => {
		if (shouldExcludeDocument(applicationUri)) {
			return;
		}

		void workspace.openTextDocument(applicationUri).then(async (document: TextDocument) => {
			await cacheApplicationFromDocument(document, undefined);
		});
	});
	applicationCfmWatcher.onDidDelete((applicationUri: Uri) => {
		if (shouldExcludeDocument(applicationUri)) {
			return;
		}

		removeApplicationVariables(applicationUri);
	});

	return [componentWatcher, applicationCfmWatcher];
}

/**
 * Registers or drops the workspace-wide cache to match whether the server is
 * answering.
 *
 * Taking it up again runs the bulk scan, because the cache the watchers maintain
 * is only current if something filled it first: a server that dies mid-session
 * hands the workspace back to providers reading an empty cache, which answers
 * "no such component" rather than declining to answer. Dropping it does not
 * clear what was cached — nothing reads it while the server is up, and keeping it
 * makes the way back cheap.
 * @returns once the scan has finished, so activation can wait for it as it
 * always has; the state-change listener does not
 */
async function syncOwnCaching(): Promise<void> {
	await ownCaching.sync(lspOwnsTheLanguage());
}

/**
 * Registers or drops the extension's own providers to match the server.
 */
function syncOwnProviders(): void {
	void ownProviders.sync(lspOwnsTheLanguage());
}

/**
 * Whether the language server owns the language, from `cfml.lsp.enabled`.
 *
 * The setting rather than whether a server happens to be answering: what stands
 * down is decided by what the user asked for, and stays decided. A server that
 * is slow to start, restarting after a crash, or being restarted for a changed
 * setting does not hand the language back and forth underneath the editor —
 * which meant re-registering ten providers and re-running the workspace scan
 * each time it went down, and answering from two resolvers in between.
 *
 * The cost is that a server enabled but unable to run leaves the language
 * unanswered, so the failures that get there say so: a binary that cannot be
 * fetched or will not start both report, and `CFML: Restart Language Server`
 * is the way back.
 * @returns true when the extension's own language features should stand down
 */
function lspOwnsTheLanguage(): boolean {
	return supportsNativeLsp && workspace.getConfiguration("cfml.lsp").get<boolean>("enabled", false);
}

/**
 * Caches one open document, whatever the server is doing.
 *
 * Scoped to documents the editor has open so it stays a per-file cost rather
 * than a workspace one, and skips a component already cached so the bulk scan
 * and this do not each parse the same file.
 * @param document the document to cache
 * @param force re-cache even when it is already cached (a save changed it)
 */
async function cacheOpenDocument(document: TextDocument, force: boolean): Promise<void> {
	if (!document || shouldExcludeDocument(document.uri)) {
		return;
	}

	if (!isCfcUri(document.uri) && !isApplicationFile(document.uri)) {
		return;
	}

	if (!force && hasComponent(document.uri)) {
		return;
	}

	await cacheComponentFromDocument(document, undefined);
}

/**
 * This method is called when the extension is activated.
 * @param context The context object for this extension.
 * @returns
 */
export async function activate(context: ExtensionContext): Promise<api> {
	extensionContext = context;

	UNWANTED_EXTENSIONS.forEach((extId: string) => {
		const extension: Extension<unknown> | undefined = extensions.getExtension(extId);
		if (extension) {
			window.showErrorMessage("Found unwanted extension: " + extId + ". Please uninstall it as it may conflict with CFMLEditor.");
		}
	});

	const languageConfiguration: LanguageConfiguration = {
		indentationRules: {
			increaseIndentPattern: new RegExp(`<(?!\\?|(?:${nonIndentingTags.join("|")})\\b|[^>]*\\/>)([-_.A-Za-z0-9]+)(?=\\s|>)\\b[^>]*>(?!.*<\\/\\1>)|<!--(?!.*-->)|\\{[^}"']*$`, "i"),
			decreaseIndentPattern: new RegExp(`^\\s*(<\\/[-_.A-Za-z0-9]+\\b[^>]*>|-?-->|\\}|<(${decreasingIndentingTags.join("|")})\\b[^>]*>)`, "i"),
		},
		comments: {
			lineComment: cfmlCommentRules.scriptLineComment,
			blockComment: cfmlCommentRules.scriptBlockComment,
		},
		onEnterRules: [
			{
				// e.g. /** | */
				beforeText: /^\s*\/\*\*(?!\/)([^*]|\*(?!\/))*$/,
				afterText: /^\s*\*\/$/,
				action: { indentAction: IndentAction.IndentOutdent, appendText: " * " },
			},
			{
				// e.g. /** ...|
				beforeText: /^\s*\/\*\*(?!\/)([^*]|\*(?!\/))*$/,
				action: { indentAction: IndentAction.None, appendText: " * " },
			},
			{
				// e.g.  * ...|
				beforeText: /^(\t|( {2}))* \*( ([^*]|\*(?!\/))*)?$/,
				action: { indentAction: IndentAction.None, appendText: "* " },
			},
			{
				// e.g.  */|
				beforeText: /^(\t|( {2}))* \*\/\s*$/,
				action: { indentAction: IndentAction.None, removeText: 1 },
			},
			{
				// e.g. <cfloop> | </cfloop>
				beforeText: new RegExp(`<(?!(?:${nonIndentingTags.join("|")})\\b)([_:\\w][_:\\w-.\\d]*)([^/>]*(?!/)>)[^<]*$`, "i"),
				afterText: new RegExp(`^(<\\/([_:\\w][_:\\w-.\\d]*)\\s*>|<(?:${decreasingIndentingTags.join("|")})\\b)`, "i"),
				action: { indentAction: IndentAction.IndentOutdent },
			},
		],
	};

	languages.setLanguageConfiguration(LANGUAGE_ID, languageConfiguration);
	languages.setLanguageConfiguration(LANGUAGE_CFS_ID, languageConfiguration);

	context.subscriptions.push(commands.registerCommand("cfml.refreshGlobalDefinitionCache", refreshGlobalDefinitionCache));
	context.subscriptions.push(commands.registerCommand("cfml.refreshWorkspaceDefinitionCache", refreshWorkspaceDefinitionCache));
	context.subscriptions.push(commands.registerCommand("cfml.copyPackage", copyPackage));
	context.subscriptions.push(commands.registerTextEditorCommand("cfml.toggleLineComment", toggleLineComment));
	context.subscriptions.push(commands.registerTextEditorCommand("cfml.insertSnippet", (editor, edit, ...args: unknown[]) => {
		void insertSnippet(editor, edit, args[0] as Parameters<typeof insertSnippet>[2]);
	}));
	context.subscriptions.push(commands.registerTextEditorCommand("cfml.toggleBlockComment", toggleBlockComment));
	context.subscriptions.push(commands.registerTextEditorCommand("cfml.openActiveApplicationFile", (editor) => {
		void showApplicationDocument(editor);
	}));
	context.subscriptions.push(commands.registerTextEditorCommand("cfml.goToMatchingTag", (editor, edit) => {
		void goToMatchingTag(editor, edit, undefined);
	}));
	context.subscriptions.push(commands.registerTextEditorCommand("cfml.openCfDocs", (editor, edit) => {
		void CFDocsService.openCfDocsForCurrentWord(editor, edit, undefined);
	}));
	context.subscriptions.push(commands.registerTextEditorCommand("cfml.openEngineDocs", (editor, edit) => {
		void CFDocsService.openEngineDocsForCurrentWord(editor, edit, undefined);
	}));
	context.subscriptions.push(commands.registerTextEditorCommand("cfml.foldAllFunctions", foldAllFunctions));
	context.subscriptions.push(commands.registerCommand("cfml.generateCodeMap", () => {
		void generateCodeMap();
	}));
	context.subscriptions.push(commands.registerCommand("cfml.showCodeMapStats", () => {
		void showCodeMapStats();
	}));
	context.subscriptions.push(commands.registerCommand("cfml.resolveComponentPath", () => {
		void resolveComponentPath();
	}));
	context.subscriptions.push(commands.registerCommand("cfml.searchDocs", () => {
		void searchDocs();
	}));
	for (const command of SERVER_COMMANDS) {
		context.subscriptions.push(commands.registerCommand(command.id, () => {
			void runServerCommand(command);
		}));
	}

	// The debugger and MCP provider are their own processes (`clif debug --dap`
	// and `clif mcp`), not part of the language server, so both are registered
	// whether or not cfml.lsp.enabled is on.
	if (supportsNativeLsp) {
		const { registerCfmlDebug } = await import("./lsp/cfmlDebug");
		registerCfmlDebug(context);
		const { registerCfmlMcp } = await import("./lsp/cfmlMcp");
		registerCfmlMcp(context);
	}

	// The one way back from a server the client has given up on. Without it,
	// reloading the window was the only cure — and the extension's own providers
	// stand down while the server is meant to be answering, so the editor has no
	// language features at all until someone works that out.
	context.subscriptions.push(commands.registerCommand("cfml.restartLspServer", async () => {
		const { restartLspClient } = await import("./lsp/cfmlLspClient");
		await restartLspClient(context);
	}));
	context.subscriptions.push(commands.registerCommand("cfml.showLspOutput", async () => {
		const { showLspOutput } = await import("./lsp/cfmlLspClient");
		showLspOutput();
	}));
	context.subscriptions.push(commands.registerCommand("cfml.openLspCrashLog", async () => {
		const { openLspCrashLog } = await import("./lsp/cfmlLspClient");
		await openLspCrashLog();
	}));

	syncOwnProviders();
	context.subscriptions.push({ dispose: () => ownProviders.dispose() });

	context.subscriptions.push(workspace.onDidSaveTextDocument(async (document: TextDocument) => {
		await cacheOpenDocument(document, true);
	}));

	context.subscriptions.push(workspace.onDidOpenTextDocument(async (document: TextDocument) => {
		await detectUntitledLanguage(document);
		await cacheOpenDocument(document, false);
	}));

	context.subscriptions.push({ dispose: () => ownCaching.dispose() });

	context.subscriptions.push(workspace.onDidChangeConfiguration((evt: ConfigurationChangeEvent) => {
		if (evt.affectsConfiguration("cfml.globalDefinitions") || evt.affectsConfiguration("cfml.cfDocs") || evt.affectsConfiguration("cfml.engine")) {
			commands.executeCommand("cfml.refreshGlobalDefinitionCache");
		}
		if (evt.affectsConfiguration("cfml.mappings") || evt.affectsConfiguration("cfml.webroot")) {
			// Refresh cached components so the config changes take effect — but
			// only when this extension still owns the cache. With the server
			// enabled, nothing reads it, and `cfml.mappings` is not even the
			// setting the server resolves from.
			if (!lspOwnsTheLanguage()) {
				commands.executeCommand("cfml.refreshWorkspaceDefinitionCache");
			}
		}
		if (evt.affectsConfiguration("cfml.lsp.enabled")) {
			// Turning the server on or off is what moves the language between
			// the two, so it is what the groups follow.
			syncOwnProviders();
			void syncOwnCaching();
		}

		if (supportsNativeLsp && (evt.affectsConfiguration("cfml.format") || evt.affectsConfiguration("cfml.inlayHints") || evt.affectsConfiguration("cfml.lsp"))) {
			// The server reads initializationOptions once, at initialize, so
			// changed formatting or inlay hint settings only reach it through a
			// restart.
			void (async () => {
				let restartLspClient: ((context: ExtensionContext) => Promise<void>) | undefined;
				try {
					({ restartLspClient } = await import("./lsp/cfmlLspClient"));
				}
				catch {
					// LSP module not available (e.g. web build)
				}

				await restartLspClient?.(context);
			})();
		}
	}));

	context.subscriptions.push(workspace.onDidChangeTextDocument(async (event) => {
		clearDocumentContextRangesCache(event.document.uri);
		if (event.contentChanges.length) {
			void detectUntitledLanguage(event.document);
		}
		await handleContentChanges(event);
	}));

	context.subscriptions.push(workspace.onDidCloseTextDocument((document: TextDocument) => {
		clearDocumentContextRangesCache(document.uri);
	}));
	for (const document of workspace.textDocuments) {
		void detectUntitledLanguage(document);
	}

	// The global cache is CFDocs, not the workspace: `cfml.openCfDocs` and
	// `cfml.openEngineDocs` stay registered whatever the server is doing, and it
	// is a bundled-JSON load rather than a scan. It is not gated.
	await commands.executeCommand("cfml.refreshGlobalDefinitionCache");

	// The catch covers the import alone. Wrapping the call in it too meant a
	// server that failed to start was indistinguishable from a build where the
	// module does not exist, and both passed in silence — `startLspClient`
	// reports its own failures now, so anything reaching here is a real fault.
	let startLspClient: ((context: ExtensionContext) => Promise<void>) | undefined;
	try {
		({ startLspClient } = await import("./lsp/cfmlLspClient"));
	}
	catch {
		// LSP module not available (e.g. web build)
	}

	if (startLspClient) {
		await startLspClient(context);
	}

	// After the server has had its chance to start, not before: the workspace
	// scan is the expensive half of activation, and running it first would hold
	// up a server that may be about to take the work over anyway.
	await syncOwnCaching();

	const api: api = {
		isBulkCaching(): boolean {
			return bulkCaching;
		},
	};

	// const rootPath = workspace.workspaceFolders?.[0]?.uri.fsPath;
	// let provider: CFMLFlatPackageProvider | undefined;
	// if (rootPath) {
	// 	try {
	// 		provider = new CFMLFlatPackageProvider(rootPath);
	// 		window.registerTreeDataProvider("cfml.components", provider);
	// 	}
	// 	catch (error) {
	// 		console.error("Failed to create ComponentTreeDataProvider:", error);
	// 	}
	// }

	return api;
}

/**
 *
 * @param value
 */
export function setBulkCaching(value: boolean): void {
	bulkCaching = value;
}

/**
 *
 * @returns
 */
export function getBulkCaching(): boolean {
	return bulkCaching;
}

/**
 *
 * @param value
 */
export function setCurrentConfigIsTag(value: boolean): void {
	currentConfigIsTag = value;
}

/**
 *
 * @returns
 */
export function getCurrentConfigIsTag(): boolean {
	return currentConfigIsTag;
}

/**
 * This method is called when the extension is deactivated.
 */
export async function deactivate(): Promise<void> {
	try {
		const { stopLspClient } = await import("./lsp/cfmlLspClient");
		await stopLspClient();
	}
	catch {
		// LSP module not available
	}
}
