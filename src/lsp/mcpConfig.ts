export const MCP_PROVIDER_ID = "cfmleditor.clifMcp";

export interface McpServerOptions {
	allowLint: boolean;
	allowDebug: boolean;
}

/**
 * Builds the CLI arguments for `clif mcp` for a given workspace root and
 * extension configuration.
 * @param rootPath optional workspace folder path passed via `--root`
 * @param opts feature flags for lint and debug MCP tools
 * @returns argument vector for `clif`
 */
export function buildMcpArgs(rootPath: string | undefined, opts: McpServerOptions): string[] {
	const args: string[] = ["mcp"];
	if (rootPath) {
		args.push("--root", rootPath);
	}
	if (opts.allowLint) {
		args.push("--allow-lint");
	}
	if (opts.allowDebug) {
		args.push("--allow-debug");
	}
	return args;
}

/**
 * Formats the display label for a workspace's `clif mcp` server definition.
 * @param folderName workspace folder name when multiple folders are open
 * @param totalFolders number of open workspace folders
 * @returns human-readable label for VS Code's MCP server list
 */
export function formatMcpLabel(folderName: string | undefined, totalFolders: number): string {
	if (folderName && totalFolders > 1) {
		return `CFML (clif) - ${folderName}`;
	}
	return "CFML (clif)";
}
