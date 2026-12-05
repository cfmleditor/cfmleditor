import { CancellationToken, DebugAdapterDescriptor, DebugAdapterDescriptorFactory, DebugAdapterExecutable, DebugConfiguration, DebugConfigurationProvider, DebugSession, ExtensionContext, ProviderResult, WorkspaceFolder, debug, window } from "vscode";
import { DEBUG_TYPE, DEFAULT_ATTACH, adapterArgs, resolveAttach } from "./debugConfig";
import { resolveServerBinary } from "./cfmlLspClient";

/**
 * Registers the CFML debugger: clif's Debug Adapter Protocol server, run as
 * `clif debug --dap` and spoken to over stdio, separate from the language
 * server. It attaches to an Adobe ColdFusion server's JDWP port; the adapter
 * itself decides by engine (`cfmlEngine` in `.clif.json`): Adobe ColdFusion is
 * debugged by clif, Lucee through clif proxying Lucee's own Extension Debugger.
 * @param context the extension context
 */
export function registerCfmlDebug(context: ExtensionContext): void {
	context.subscriptions.push(
		debug.registerDebugConfigurationProvider(DEBUG_TYPE, new CfmlDebugConfigurationProvider()),
		debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, new CfmlDebugAdapterFactory(context)),
	);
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
