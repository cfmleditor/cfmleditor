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
	/** ColdFusion's JDWP host, or Lucee's debugger host (`cfmlEngine: lucee`). */
	host?: string;
	/** Lucee's spelling of `host`. */
	hostName?: string;
	/** The JDWP port (default 5005), or Lucee's debugger port (default 10000). */
	port?: number;
	/** Lucee's LUCEE_DAP_SECRET; passed to its debugger as `secret`. */
	secret?: string;
	pathMappings?: CfmlPathMapping[];
	sourceRoots?: string[];
	suspendAll?: boolean;
	javaFrames?: boolean;
	allThreads?: boolean;
	/** Overrides `cfmlEngine` in `.clif.json` (`adobe` or `lucee`). */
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
		return { error: "CFML debugging attaches to a running ColdFusion or Lucee server; use \"request\": \"attach\"." };
	}

	// host and port are not defaulted here: the default depends on the engine
	// (Adobe's JDWP agent is 5005, Lucee's debugger 10000), which clif knows
	// from .clif.json and fills in itself.
	const out: CfmlDebugConfig = {
		...config,
		type: DEBUG_TYPE,
		request: "attach",
		name: config.name ?? DEFAULT_ATTACH.name,
	};

	if (config.host !== undefined && typeof config.host !== "string") {
		return { error: `"host" must be a string, not ${String(config.host)}.` };
	}

	if (config.hostName !== undefined && typeof config.hostName !== "string") {
		return { error: `"hostName" must be a string, not ${String(config.hostName)}.` };
	}

	if (config.cfmlEngine !== undefined && typeof config.cfmlEngine !== "string") {
		return { error: `"cfmlEngine" must be a string, not ${String(config.cfmlEngine)}.` };
	}

	if (config.port !== undefined && (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)) {
		return { error: `"port" must be a port number, not ${String(config.port)}.` };
	}

	if ((out.pathMappings?.length ?? 0) === 0 && (out.sourceRoots?.length ?? 0) === 0 && folder) {
		out.sourceRoots = [folder];
	}

	return { config: out };
}

/** The arguments that start the adapter. */
export const ADAPTER_ARGS = ["debug", "--dap"];

/**
 * The arguments for a session. When the configuration names a host or port they
 * go as `--connect`, which clif uses to reach Lucee's own debugger (clif
 * proxies it, for a project whose `cfmlEngine` is `lucee`) and ignores for
 * Adobe ColdFusion, whose attach request carries them.
 * @param config the resolved configuration
 */
export function adapterArgs(config: Partial<CfmlDebugConfig>): string[] {
	const args = [...ADAPTER_ARGS];

	if (typeof config.cfmlEngine === "string" && config.cfmlEngine.length > 0) {
		args.push("--engine", config.cfmlEngine);
	}

	const rawHost =
		(typeof config.host === "string" ? config.host.trim() : "") ||
		(typeof config.hostName === "string" ? config.hostName.trim() : "");
	const hasPort = typeof config.port === "number" && Number.isInteger(config.port);

	if (rawHost.length > 0 || hasPort) {
		const host = rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost;
		args.push("--connect", `${host}:${hasPort ? config.port : ""}`);
	}

	return args;
}
