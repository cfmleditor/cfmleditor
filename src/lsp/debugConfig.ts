/**
 * The attach configuration `clif debug --dap` takes, and the defaults the
 * extension fills in. No `vscode` import, so it can be tested without a host.
 */

/** The `type` the debugger is contributed under. */
export const DEBUG_TYPE = "cfml";

export interface CfmlPathMapping {
	/** The template root as the server knows it (its own filesystem or container path). */
	remoteRoot: string;
	/** The same root on this machine. */
	localRoot: string;
}

export interface CfmlDebugConfig {
	type: string;
	request: string;
	name: string;
	host?: string;
	port?: number;
	pathMappings?: CfmlPathMapping[];
	sourceRoots?: string[];
	suspendAll?: boolean;
	javaFrames?: boolean;
	allThreads?: boolean;
	/** Overrides `cfmlEngine` in `.clif.json`. Only Adobe ColdFusion can be debugged. */
	cfmlEngine?: string;
	[key: string]: unknown;
}

export const DEFAULT_ATTACH: CfmlDebugConfig = {
	type: DEBUG_TYPE,
	request: "attach",
	name: "Attach to Adobe ColdFusion",
	host: "localhost",
	port: 5005,
	pathMappings: [{ remoteRoot: "/app", localRoot: "${workspaceFolder}" }],
};

/** What `resolveDebugConfiguration` decided. */
export type ResolvedDebugConfig = { config: CfmlDebugConfig } | { error: string };

/**
 * Fills in an attach configuration.
 *
 * A server is already running, so there is nothing to launch: `launch` is
 * refused with a pointer to `attach`. A configuration that maps no paths still
 * works when the workspace folder holds the templates, since breakpoints then
 * match by their trailing path segments (`sourceRoots`).
 * @param config what launch.json held (empty when F5 is pressed with none)
 * @param folder the workspace folder, when there is one
 */
export function resolveAttach(config: Partial<CfmlDebugConfig>, folder: string | undefined): ResolvedDebugConfig {
	if (config.request !== undefined && config.request !== "attach") {
		return { error: "CFML debugging attaches to a running Adobe ColdFusion server; use \"request\": \"attach\"." };
	}

	const out: CfmlDebugConfig = {
		...config,
		type: DEBUG_TYPE,
		request: "attach",
		name: config.name ?? DEFAULT_ATTACH.name,
		host: config.host ?? "localhost",
		port: config.port ?? 5005,
	};

	const port = out.port as number;
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		return { error: `"port" must be a port number, not ${String(config.port)}.` };
	}

	if ((out.pathMappings?.length ?? 0) === 0 && (out.sourceRoots?.length ?? 0) === 0 && folder) {
		out.sourceRoots = [folder];
	}

	return { config: out };
}

/** The arguments that start the adapter. */
export const ADAPTER_ARGS = ["debug", "--dap"];
