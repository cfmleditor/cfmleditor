import {
	CancellationToken,
	DebugAdapterDescriptor,
	DebugAdapterDescriptorFactory,
	DebugAdapterExecutable,
	DebugConfiguration,
	DebugConfigurationProvider,
	DebugSession,
	EvaluatableExpression,
	EvaluatableExpressionProvider,
	EventEmitter,
	ExtensionContext,
	Position,
	ProviderResult,
	Range,
	TextDocument,
	TextDocumentContentProvider,
	Uri,
	ViewColumn,
	WebviewPanel,
	WorkspaceFolder,
	commands,
	debug,
	languages,
	window,
	workspace,
} from "vscode";
import { DEBUG_TYPE, DEFAULT_ATTACH, adapterArgs, resolveAttach } from "./debugConfig";
import {
	DebugBreakpointBindingsResponse,
	findEvaluatableExpression,
	formatBreakpointBindings,
	formatDebugJson,
	isLuceeSessionConfig,
} from "./debugHelpers";
import { resolveServerBinary } from "./cfmlLspClient";

const DEBUG_DOC_SCHEME = "cfml-debug";
const LUCEE_ACTIVE_CONTEXT = "cfml.debugLuceeActive";

interface DebugPaneContextMenuArgs {
	container?: {
		expensive: boolean;
		name: string;
		variablesReference: number;
	};
	sessionId?: string;
	variable?: {
		name: string;
		value: string;
		variablesReference: number;
	};
}

interface DumpResponse {
	content?: string;
}

interface GetSourcePathResponse {
	path?: string | null;
}

/**
 * Registers the CFML debugger: clif's Debug Adapter Protocol server, run as
 * `clif debug --dap` and spoken to over stdio, separate from the language
 * server. It attaches to an Adobe ColdFusion server's JDWP port; the adapter
 * itself decides by engine (`cfmlEngine` in `.clif.json`): Adobe ColdFusion is
 * debugged by clif, Lucee through clif proxying Lucee's own Extension Debugger.
 *
 * Also registers hover-evaluation expression extraction (for both engines) and
 * Lucee debugger custom-request commands (`dump`, `dumpAsJSON`, `getMetadata`,
 * `getApplicationSettings`, `openSourceFile`, `showBreakpointBindings`), which
 * `clif debug --dap` passes straight through to Lucee's Extension Debugger.
 * @param context the extension context
 */
export function registerCfmlDebug(context: ExtensionContext): void {
	const textDocumentProvider = new CfmlDebugTextDocumentProvider();
	const webviewPanels = new Map<string, WebviewPanel>();

	const updateLuceeContext = (session: DebugSession | undefined): void => {
		const isLucee = session?.type === DEBUG_TYPE && isLuceeSessionConfig(session.configuration);
		void commands.executeCommand("setContext", LUCEE_ACTIVE_CONTEXT, isLucee);
	};
	updateLuceeContext(debug.activeDebugSession);

	const showVirtualDoc = async (uri: Uri, content: string, language?: string): Promise<void> => {
		textDocumentProvider.set(uri, content);
		const doc = await workspace.openTextDocument(uri);
		if (language) {
			await languages.setTextDocumentLanguage(doc, language);
		}
		await window.showTextDocument(doc, { preview: false });
	};

	const showDumpWebview = (uri: Uri, html: string): void => {
		const key = uri.toString();
		const existing = webviewPanels.get(key);
		if (existing) {
			existing.webview.html = html;
			existing.reveal(undefined, true);
			return;
		}

		const panel = window.createWebviewPanel(
			DEBUG_DOC_SCHEME,
			uri.path,
			ViewColumn.Beside,
			{ enableScripts: true, localResourceRoots: [] },
		);
		panel.onDidDispose(() => {
			webviewPanels.delete(key);
		});
		panel.webview.html = html;
		webviewPanels.set(key, panel);
	};

	context.subscriptions.push(
		debug.registerDebugConfigurationProvider(DEBUG_TYPE, new CfmlDebugConfigurationProvider()),
		debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, new CfmlDebugAdapterFactory(context)),
		languages.registerEvaluatableExpressionProvider(["cfml", "cfs"], new CfmlEvaluatableExpressionProvider()),
		workspace.registerTextDocumentContentProvider(DEBUG_DOC_SCHEME, textDocumentProvider),
		debug.onDidChangeActiveDebugSession(updateLuceeContext),
		debug.onDidTerminateDebugSession(() => {
			updateLuceeContext(debug.activeDebugSession);
		}),

		commands.registerCommand("cfml.debug.dump", async (args?: DebugPaneContextMenuArgs) => {
			const session = activeCfmlSession();
			if (!session || !args?.variable || args.variable.variablesReference === 0) {
				return;
			}

			const result = await sendCustomRequest<DumpResponse>(session, "dump", {
				variablesReference: args.variable.variablesReference,
			});
			if (result?.content === undefined) {
				return;
			}

			const uri = Uri.from({
				scheme: DEBUG_DOC_SCHEME,
				path: args.variable.name,
				fragment: String(args.variable.variablesReference),
			});
			showDumpWebview(uri, result.content);
		}),

		commands.registerCommand("cfml.debug.dumpAsJSON", async (args?: DebugPaneContextMenuArgs) => {
			const session = activeCfmlSession();
			if (!session || !args?.variable || args.variable.variablesReference === 0) {
				return;
			}

			const result = await sendCustomRequest<DumpResponse>(session, "dumpAsJSON", {
				variablesReference: args.variable.variablesReference,
			});
			if (result?.content === undefined) {
				return;
			}

			const formatted = formatDebugJson(result.content);
			const uri = Uri.from({
				scheme: DEBUG_DOC_SCHEME,
				path: `${args.variable.name}.json`,
				fragment: String(args.variable.variablesReference),
			});
			await showVirtualDoc(uri, formatted.text, formatted.isJson ? "json" : undefined);
		}),

		commands.registerCommand("cfml.debug.getMetadata", async (args?: DebugPaneContextMenuArgs) => {
			const session = activeCfmlSession();
			if (!session || !args?.variable || args.variable.variablesReference === 0) {
				return;
			}

			const result = await sendCustomRequest<DumpResponse>(session, "getMetadata", {
				variablesReference: args.variable.variablesReference,
			});
			if (result?.content === undefined) {
				return;
			}

			const formatted = formatDebugJson(result.content);
			const uri = Uri.from({
				scheme: DEBUG_DOC_SCHEME,
				path: `${args.variable.name}.metadata.json`,
				fragment: String(args.variable.variablesReference),
			});
			await showVirtualDoc(uri, formatted.text, formatted.isJson ? "json" : undefined);
		}),

		commands.registerCommand("cfml.debug.getApplicationSettings", async (args?: DebugPaneContextMenuArgs) => {
			const session = activeCfmlSession();
			if (!session) {
				return;
			}

			if (!args?.container || args.container.name.toLowerCase() !== "application") {
				void window.showWarningMessage("Get Application Settings is only available for the top-level application scope.");
				return;
			}

			const result = await sendCustomRequest<DumpResponse>(session, "getApplicationSettings", {
				variablesReference: args.container.variablesReference,
			});
			if (result?.content === undefined) {
				return;
			}

			const formatted = formatDebugJson(result.content);
			const uri = Uri.from({
				scheme: DEBUG_DOC_SCHEME,
				path: "applicationSettings.json",
				fragment: String(Date.now()),
			});
			await showVirtualDoc(uri, formatted.text, formatted.isJson ? "json" : undefined);
		}),

		commands.registerCommand("cfml.debug.openSourceFile", async (args?: DebugPaneContextMenuArgs) => {
			const session = activeCfmlSession();
			if (!session || !args?.variable || args.variable.variablesReference === 0) {
				return;
			}

			const result = await sendCustomRequest<GetSourcePathResponse>(session, "getSourcePath", {
				variablesReference: args.variable.variablesReference,
			});
			if (!result?.path) {
				return;
			}

			const doc = await workspace.openTextDocument(Uri.file(result.path));
			await window.showTextDocument(doc);
		}),

		commands.registerCommand("cfml.debug.showBreakpointBindings", async () => {
			const session = activeCfmlSession();
			if (!session) {
				void window.showWarningMessage("CFML debugger is not currently connected.");
				return;
			}

			const result = await sendCustomRequest<DebugBreakpointBindingsResponse>(session, "debugBreakpointBindings");
			if (!result) {
				return;
			}

			const uri = Uri.from({
				scheme: DEBUG_DOC_SCHEME,
				path: "breakpointBindings.txt",
			});
			await showVirtualDoc(uri, formatBreakpointBindings(result));
		}),
	);
}

function activeCfmlSession(): DebugSession | undefined {
	const session = debug.activeDebugSession;
	return session?.type === DEBUG_TYPE ? session : undefined;
}

async function sendCustomRequest<T>(session: DebugSession, command: string, args?: unknown): Promise<T | undefined> {
	try {
		return await session.customRequest(command, args) as T;
	}
	catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		void window.showErrorMessage(`CFML debug (${command}): ${message}`);
		return undefined;
	}
}

class CfmlDebugTextDocumentProvider implements TextDocumentContentProvider {
	private readonly docs = new Map<string, string>();
	private readonly onDidChangeEmitter = new EventEmitter<Uri>();
	readonly onDidChange = this.onDidChangeEmitter.event;

	set(uri: Uri, text: string): void {
		this.docs.set(uri.toString(), text);
		this.onDidChangeEmitter.fire(uri);
	}

	provideTextDocumentContent(uri: Uri): ProviderResult<string> {
		return this.docs.get(uri.toString()) ?? null;
	}
}

class CfmlEvaluatableExpressionProvider implements EvaluatableExpressionProvider {
	provideEvaluatableExpression(document: TextDocument, position: Position, _token: CancellationToken): ProviderResult<EvaluatableExpression> {
		const found = findEvaluatableExpression(document.lineAt(position.line).text, position.character);
		if (!found) {
			return undefined;
		}
		return new EvaluatableExpression(
			new Range(position.line, found.start, position.line, found.end),
			found.expression,
		);
	}
}

class CfmlDebugConfigurationProvider implements DebugConfigurationProvider {
	provideDebugConfigurations(): ProviderResult<DebugConfiguration[]> {
		return [{ ...DEFAULT_ATTACH }];
	}

	resolveDebugConfiguration(folder: WorkspaceFolder | undefined, config: DebugConfiguration, _token?: CancellationToken): ProviderResult<DebugConfiguration> {
		const resolved = resolveAttach(config, folder?.uri.fsPath);
		if ("error" in resolved) {
			void window.showErrorMessage(`CFML debug: ${resolved.error}`);

			// null stops the session and opens launch.json; undefined only stops it.
			return undefined;
		}

		return resolved.config;
	}
}

class CfmlDebugAdapterFactory implements DebugAdapterDescriptorFactory {
	constructor(private readonly context: ExtensionContext) {}

	async createDebugAdapterDescriptor(session: DebugSession): Promise<DebugAdapterDescriptor | undefined> {
		const binary = await resolveServerBinary(this.context);
		if (!binary) {
			void window.showErrorMessage("CFML debug: could not find the clif binary (see cfml.lsp.path).");

			return undefined;
		}

		// cwd is where clif looks for .clif.json (cfmlEngine), so it is the
		// workspace folder, not wherever the editor was started.
		const cwd = session.workspaceFolder?.uri.fsPath;

		return new DebugAdapterExecutable(binary, adapterArgs(session.configuration), cwd ? { cwd } : undefined);
	}
}
