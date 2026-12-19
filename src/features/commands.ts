import { commands, TextDocument, Uri, window, workspace, WorkspaceConfiguration, TextEditor, TextEditorEdit, Position, CancellationTokenSource, env, QuickPickItem } from "vscode";
import { executeLspCommand, isLspRunning, showLspText } from "../lsp/cfmlLspClient";
import { DocDetail, DocSummary, ServerCommand, docPage, dottedNameAt, serverCommandArguments } from "../lsp/serverCommands";
import { Component, getApplicationUri, getWebroot } from "../entities/component";
import { UserFunction } from "../entities/userFunction";
import CFDocsService from "../utils/cfdocs/cfDocsService";
import { isCfcFile } from "../utils/contextUtil";
import { clearAllGlobalFunctions, clearAllGlobalMemberFunctions, clearAllGlobalTags, clearAllGlobalEntityDefinitions, clearAllCustomSnippets, cacheAllComponents, getComponent } from "./cachedEntities";
import SnippetService from "../utils/snippetService";
import { DocumentPositionStateContext, getDocumentPositionStateContext } from "../utils/documentUtil";
import { convertPathToPackageName } from "../utils/cfcPackages";

/**
 * Refreshes (clears and retrieves) all CFML global definitions
 */
export async function refreshGlobalDefinitionCache(): Promise<void> {
	clearAllGlobalFunctions();
	clearAllGlobalMemberFunctions();
	clearAllGlobalTags();
	clearAllGlobalEntityDefinitions();
	clearAllCustomSnippets();

	const cfmlGlobalDefinitionsSettings: WorkspaceConfiguration = workspace.getConfiguration("cfml.globalDefinitions");
	if (cfmlGlobalDefinitionsSettings.get<string>("source") === "cfdocs") {
		await CFDocsService.cacheAll();
	}

	await SnippetService.cacheAllCustomSnippets();
}

/**
 * Refreshes (clears and retrieves) all CFML workspace definitions
 */
export async function refreshWorkspaceDefinitionCache(): Promise<void> {
	// Cancel any previous refresh operation (running or finished)
	refreshWorkspaceTokenSource.cancel();
	refreshWorkspaceTokenSource = new CancellationTokenSource();

	const cfmlIndexComponentsSettings: WorkspaceConfiguration = workspace.getConfiguration("cfml.indexComponents");
	if (cfmlIndexComponentsSettings.get<boolean>("enable")) {
		await cacheAllComponents(refreshWorkspaceTokenSource.token);
	}
}
let refreshWorkspaceTokenSource = new CancellationTokenSource();

/**
 * Opens the relevant Application file based on the given editor
 * @param editor The text editor which represents the document for which to open the file
 */
export async function showApplicationDocument(editor: TextEditor): Promise<void> {
	const activeDocumentUri: Uri = editor.document.uri;

	if (activeDocumentUri.scheme === "untitled") {
		return;
	}

	const applicationUri: Uri | undefined = await getApplicationUri(activeDocumentUri);
	if (applicationUri) {
		const applicationDocument: TextDocument = await workspace.openTextDocument(applicationUri);
		if (!applicationDocument) {
			window.showErrorMessage("No Application found for the currently active document.");
			return;
		}

		window.showTextDocument(applicationDocument);
	}
}

/**
 * Folds all functions in the active editor. Currently only works for components.
 * @param editor  The text editor which represents the document for which to fold all function
 */
export function foldAllFunctions(editor: TextEditor): void {
	const document: TextDocument = editor.document;

	if (isCfcFile(document)) {
		const thisComponent: Component | undefined = getComponent(document.uri);
		if (thisComponent) {
			const functionStartLines: number[] = [];
			thisComponent.functions.filter((func: UserFunction) => {
				return !func.isImplicit && func.bodyRange !== undefined;
			}).forEach((func: UserFunction) => {
				if (func.bodyRange) {
					functionStartLines.push(func.bodyRange.start.line);
				}
			});

			if (functionStartLines.length > 0) {
				commands.executeCommand("editor.fold", { selectionLines: functionStartLines });
			}
		}
	}
}

/**
 * @param editor  The text editor which represents the document for which to fold all function
 * @param edit
 * @param args
 */

interface SnippetArgs {
	script: string;
	tag: string;
}

/**
 *
 * @param editor
 * @param edit
 * @param args
 */
export async function insertSnippet(editor: TextEditor, edit: TextEditorEdit, args: SnippetArgs): Promise<void> {
	const position: Position = editor.selection.start;
	const documentPositionStateContext: DocumentPositionStateContext = await getDocumentPositionStateContext(editor.document, position, true, true, undefined, false);

	if (documentPositionStateContext.positionIsScript) {
		commands.executeCommand("editor.action.insertSnippet", {
			langId: "cfml",
			snippet: args.script,
		});
	}
	else {
		commands.executeCommand("editor.action.insertSnippet", {
			langId: "cfml",
			snippet: args.tag,
		});
	}
}

/**
 * Copies the package path of a CFC file to the clipboard.
 *
 * Example: `/com/example/MyComponent.cfc` would be copied as `com.example.MyComponent`
 * @param selectedFileUri The URI of the file for which to copy the package path
 */
export function copyPackage(selectedFileUri?: Uri) {
	// When run from the command palette, no file is passed, so use whatever is currently active.
	if (!selectedFileUri) {
		if (!window.activeTextEditor) {
			window.showErrorMessage("No active text editor found.");
			return;
		}
		selectedFileUri = window.activeTextEditor.document.uri;
	}

	// Avoid confusion when used with .cfm files by mistake
	if (!selectedFileUri.path.toLowerCase().endsWith(".cfc")) {
		window.showErrorMessage("Copy CFC Package Path only works for CFC files.");
		return;
	}

	// Require a workspace so we have a web root to make the package path relative to (otherwise the absolute path would be used)
	const webrootUri = getWebroot(selectedFileUri);
	if (!webrootUri) {
		window.showErrorMessage("No workspace folder found for the selected file.");
		return;
	}

	const mappings = workspace.getConfiguration("cfml", selectedFileUri).get("mappings", []);

	const packagePath = convertPathToPackageName(
		selectedFileUri,
		webrootUri,
		mappings
	);

	env.clipboard.writeText(packagePath);
}

/**
 * Builds a code map of the workspace through the language server.
 *
 * The server builds it rather than the extension because the server already has
 * the workspace indexed, and that index is the expensive half of the work — it is
 * kept current by didChange and the watched-file handler, so a map built here
 * would be rebuilding what is already in memory next door.
 *
 * It returns as soon as the build starts and reports through window/showMessage,
 * because a map of a large workspace takes ten seconds or more.
 */
export async function generateCodeMap(): Promise<void> {
	if (!isLspRunning()) {
		void window.showWarningMessage("CFML: the code map needs the language server. Enable cfml.lsp.enabled.");
		return;
	}

	const level = await window.showQuickPick(
		[
			{ label: "function", description: "functions and files, with every relationship" },
			{ label: "call", description: "only functions and the calls between them" },
			{ label: "file", description: "one node per file" },
			{ label: "package", description: "one node per directory" },
		],
		{ placeHolder: "Level of detail" },
	);

	if (!level) {
		return;
	}

	const scope = await window.showQuickPick(
		[
			{ label: "everything", description: "the whole workspace" },
			{ label: "reachable", description: "only what an entry point reaches" },
			{ label: "detached", description: "only what no entry point reaches" },
		],
		{ placeHolder: "Scope" },
	);

	if (!scope) {
		return;
	}

	// The server refuses to write outside the workspace, so the default output
	// path is left to it rather than asked for here.
	await executeLspCommand("cfmleditor.generateCodeMap", [{
		level: level.label,
		format: "html",
		live: scope.label === "reachable",
		detached: scope.label === "detached",
		open: true,
	}]);
}

/**
 * Reports what the code map resolves in this workspace, writing nothing.
 *
 * The cheap half of the same question, and the one worth asking first: a map is
 * worth what its resolution rate says it is, and an empty caller list means much
 * less in a workspace resolving half its call sites than in one resolving all of
 * them.
 */
export async function showCodeMapStats(): Promise<void> {
	if (!isLspRunning()) {
		void window.showWarningMessage("CFML: the code map needs the language server. Enable cfml.lsp.enabled.");
		return;
	}

	await executeLspCommand("cfmleditor.showCodeMapStats", [{}]);
}

/**
 * Runs one of the language server's commands from the Command Palette.
 *
 * The server reports most of them itself, with a notification or by opening
 * what it wrote; a text answer is also kept in the CFML LSP output channel. A
 * command the server refuses says why, rather than nothing happening.
 * @param command the command, from SERVER_COMMANDS
 */
export async function runServerCommand(command: ServerCommand): Promise<void> {
	if (!isLspRunning()) {
		void window.showWarningMessage(`CFML: \u201c${command.title}\u201d needs the language server. Enable cfml.lsp.enabled.`);
		return;
	}

	const editor = window.activeTextEditor;
	const active = editor ? { uri: editor.document.uri.toString(), line: editor.selection.active.line } : undefined;
	const args = serverCommandArguments(command, active);
	if (!args) {
		void window.showWarningMessage(`CFML: \u201c${command.title}\u201d needs an open CFML file.`);
		return;
	}

	let result: unknown;
	try {
		result = await executeLspCommand<unknown>(command.server, args);
	}
	catch (e: unknown) {
		void window.showErrorMessage(`CFML: ${e instanceof Error ? e.message : String(e)}`);
		return;
	}

	if (command.showsText && typeof result === "string" && result !== "") {
		showLspText(command.title, result);
	}
	else if (command.started) {
		void window.showInformationMessage(command.started);
	}
}

/**
 * Asks for a component's dot-path and opens the file the server resolves it
 * to, through the workspace's mappings and resolvers: the same answer the
 * server's own go-to-definition gives. The prompt starts with the selection, or
 * the dotted name under the cursor. A path the server cannot resolve is
 * reported by the server.
 */
export async function resolveComponentPath(): Promise<void> {
	if (!isLspRunning()) {
		void window.showWarningMessage("CFML: resolving a component path needs the language server. Enable cfml.lsp.enabled.");
		return;
	}

	const editor = window.activeTextEditor;
	let initial = "";
	if (editor) {
		const selected = editor.document.getText(editor.selection).trim();
		const cursor = editor.selection.active;
		initial = selected !== "" && !selected.includes("\n") ? selected : dottedNameAt(editor.document.lineAt(cursor.line).text, cursor.character);
	}

	const dotPath = await window.showInputBox({
		title: "Resolve Component Path",
		prompt: "A component's dot-path, as in createObject(\"component\", ...) or new",
		value: initial,
	});
	if (!dotPath?.trim()) {
		return;
	}

	const args: unknown[] = [dotPath.trim()];
	if (editor) {
		args.push(editor.document.uri.toString());
	}

	let resolved: string | undefined;
	try {
		resolved = await executeLspCommand<string>("cfmleditor.showComponentPath", args);
	}
	catch (e: unknown) {
		void window.showErrorMessage(`CFML: ${e instanceof Error ? e.message : String(e)}`);
		return;
	}

	if (resolved) {
		await window.showTextDocument(Uri.file(resolved));
	}
}

/**
 * Searches the server's CFML documentation as the user types, and opens the
 * chosen tag or function as a Markdown preview. The server answers from the
 * docs built into it, the same ones its hover and signature help use, so the
 * entry matches what the editor shows elsewhere.
 */
export async function searchDocs(): Promise<void> {
	if (!isLspRunning()) {
		void window.showWarningMessage("CFML: searching the documentation needs the language server. Enable cfml.lsp.enabled.");
		return;
	}

	type Item = QuickPickItem & { entry: DocSummary };
	const pick = window.createQuickPick<Item>();
	pick.title = "Search CFML Documentation";
	pick.placeholder = "A tag or function name, or words from its description";
	pick.matchOnDescription = true;
	pick.matchOnDetail = true;

	// Answers can arrive out of order; only the latest query's is shown.
	let latest = 0;
	const search = async (query: string): Promise<void> => {
		const seq = ++latest;
		pick.busy = true;
		try {
			const found = await executeLspCommand<DocSummary[]>("cfmleditor.searchDocs", [query, "all", 50]) ?? [];
			if (seq !== latest) {
				return;
			}
			pick.items = found.map(entry => ({
				label: entry.type === "tag" ? `<${entry.name}>` : `${entry.name}()`,
				description: entry.type,
				detail: entry.description,
				entry,
			}));
		}
		catch (e: unknown) {
			if (seq === latest) {
				void window.showErrorMessage(`CFML: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		finally {
			if (seq === latest) {
				pick.busy = false;
			}
		}
	};

	const chosen = await new Promise<DocSummary | undefined>((resolve) => {
		pick.onDidChangeValue(value => void search(value));
		pick.onDidAccept(() => {
			resolve(pick.selectedItems[0]?.entry);
			pick.hide();
		});
		pick.onDidHide(() => {
			resolve(undefined);
			pick.dispose();
		});
		pick.show();
		void search("");
	});

	if (!chosen) {
		return;
	}

	const detail = await executeLspCommand<DocDetail | null>("cfmleditor.docEntry", [chosen.name, chosen.type]);
	if (!detail) {
		void window.showInformationMessage(`CFML: no documentation for ${chosen.name}.`);
		return;
	}

	const doc = await workspace.openTextDocument({ language: "markdown", content: docPage(detail) });
	await commands.executeCommand("markdown.showPreview", doc.uri);
}
