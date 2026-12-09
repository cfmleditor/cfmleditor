import {
	CancellationToken,
	EventEmitter,
	ExtensionContext,
	McpServerDefinitionProvider,
	McpStdioServerDefinition,
	ProviderResult,
	lm,
	window,
	workspace,
} from "vscode";
import { resolveServerBinary } from "./cfmlLspClient";
import { MCP_PROVIDER_ID, McpServerOptions, buildMcpArgs, formatMcpLabel } from "./mcpConfig";

/**
 * Registers `clif mcp` automatically with VS Code's MCP server definition
 * provider API so AI assistants in VS Code can use clif's code map, resolver,
 * references, explain, lint, and optional debugger tools without manual JSON
 * configuration.
 * @param context the extension context
 */
export function registerCfmlMcp(context: ExtensionContext): void {
	if (typeof lm?.registerMcpServerDefinitionProvider !== "function") {
		return;
	}

	const didChange = new EventEmitter<void>();
	const provider = new CfmlMcpServerDefinitionProvider(context, didChange);

	context.subscriptions.push(
		didChange,
		lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, provider),
		workspace.onDidChangeConfiguration((event) => {
			if (
				event.affectsConfiguration("cfml.mcp")
				|| event.affectsConfiguration("cfml.lsp.path")
				|| event.affectsConfiguration("cfml.lsp.version")
			) {
				didChange.fire();
			}
		}),
		workspace.onDidChangeWorkspaceFolders(() => {
			didChange.fire();
		}),
	);
}

class CfmlMcpServerDefinitionProvider implements McpServerDefinitionProvider<McpStdioServerDefinition> {
	readonly onDidChangeMcpServerDefinitions;

	constructor(
		private readonly context: ExtensionContext,
		didChange: EventEmitter<void>,
	) {
		this.onDidChangeMcpServerDefinitions = didChange.event;
	}

	provideMcpServerDefinitions(_token: CancellationToken): ProviderResult<McpStdioServerDefinition[]> {
		const cfg = workspace.getConfiguration("cfml.mcp");
		if (!cfg.get<boolean>("enabled", true)) {
			return [];
		}

		const opts: McpServerOptions = {
			allowLint: cfg.get<boolean>("allowLint", true),
			allowDebug: cfg.get<boolean>("allowDebug", false),
		};

		const version = String(this.context.extension.packageJSON?.clifVersion ?? "");
		const folders = workspace.workspaceFolders ?? [];
		if (folders.length === 0) {
			return [
				new McpStdioServerDefinition(
					formatMcpLabel(undefined, 0),
					"clif",
					buildMcpArgs(undefined, opts),
					undefined,
					version || undefined,
				),
			];
		}

		return folders.map((folder) => {
			const def = new McpStdioServerDefinition(
				formatMcpLabel(folder.name, folders.length),
				"clif",
				buildMcpArgs(folder.uri.fsPath, opts),
				undefined,
				version || undefined,
			);
			def.cwd = folder.uri;
			return def;
		});
	}

	async resolveMcpServerDefinition(
		server: McpStdioServerDefinition,
		_token: CancellationToken,
	): Promise<McpStdioServerDefinition | undefined> {
		const binary = await resolveServerBinary(this.context);
		if (!binary) {
			void window.showErrorMessage("CFML MCP: could not find the clif binary (see cfml.lsp.path).");
			return undefined;
		}
		server.command = binary;
		return server;
	}
}
