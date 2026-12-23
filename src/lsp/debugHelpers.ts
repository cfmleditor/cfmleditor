/**
 * Pure helpers for the CFML debugger UI (hover-eval expression extraction,
 * JSON/binding formatting, and Lucee session detection). Kept free of `vscode`
 * imports so it can be unit-tested without an extension host.
 */

export interface EvaluatableRange {
	start: number;
	end: number;
	expression: string;
}

export interface DebugBreakpointBindingsResponse {
	canonicalFilenames?: string[];
	breakpoints?: [string, string][];
	pathTransforms?: string[];
}

const STANDALONE_KEYWORDS = new Set([
	"and",
	"break",
	"case",
	"catch",
	"component",
	"continue",
	"default",
	"do",
	"else",
	"eq",
	"false",
	"final",
	"finally",
	"for",
	"function",
	"gt",
	"gte",
	"if",
	"import",
	"in",
	"include",
	"interface",
	"is",
	"lt",
	"lte",
	"neq",
	"new",
	"not",
	"null",
	"or",
	"package",
	"private",
	"property",
	"public",
	"remote",
	"required",
	"rethrow",
	"return",
	"static",
	"switch",
	"throw",
	"true",
	"try",
	"var",
	"while",
]);

function isIdentChar(ch: string): boolean {
	return /[A-Za-z0-9_$]/.test(ch);
}

function isIdentStart(ch: string): boolean {
	return /[A-Za-z_$]/.test(ch);
}

/**
 * Finds the matching opening `[` for a `]` at `closeIdx`, respecting quoted
 * strings inside the brackets. Returns -1 when unmatched.
 */
function findMatchingOpenBracket(line: string, closeIdx: number): number {
	let depth = 0;
	let quote: string | undefined;

	for (let i = closeIdx; i >= 0; i--) {
		const ch = line[i];
		if (quote) {
			if (ch === quote) {
				// CFML escapes quotes by doubling them ("" or '').
				if (i > 0 && line[i - 1] === quote) {
					i--;
					continue;
				}
				quote = undefined;
			}
			continue;
		}

		if (ch === "'" || ch === "\"") {
			quote = ch;
		}
		else if (ch === "]") {
			depth++;
		}
		else if (ch === "[") {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}

	return -1;
}

/**
 * Finds the matching closing `]` for a `[` at `openIdx`, respecting quoted
 * strings inside the brackets. Returns -1 when unmatched.
 */
function findMatchingCloseBracket(line: string, openIdx: number): number {
	let depth = 0;
	let quote: string | undefined;

	for (let i = openIdx; i < line.length; i++) {
		const ch = line[i];
		if (quote) {
			if (ch === quote) {
				if (i + 1 < line.length && line[i + 1] === quote) {
					i++;
					continue;
				}
				quote = undefined;
			}
			continue;
		}

		if (ch === "'" || ch === "\"") {
			quote = ch;
		}
		else if (ch === "[") {
			depth++;
		}
		else if (ch === "]") {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}

	return -1;
}

/**
 * Extracts the CFML variable or member-access expression at `character` on
 * `lineText` for debugger hover evaluation.
 *
 * Evaluates up to the hovered segment (`local.user` when hovering `user` in
 * `local.user.firstName`), supports bracketed lookups (`local['user'].name`),
 * skips standalone keywords, and skips direct function/method calls (`foo()`)
 * so hovering does not trigger side effects.
 * @param lineText the source line
 * @param character the 0-based column on the line
 */
export function findEvaluatableExpression(lineText: string, character: number): EvaluatableRange | undefined {
	if (character < 0 || character >= lineText.length) {
		return undefined;
	}

	let segStart = character;
	let segEnd = character;

	const ch = lineText[character];
	if (isIdentChar(ch)) {
		while (segStart > 0 && isIdentChar(lineText[segStart - 1])) {
			segStart--;
		}
		while (segEnd < lineText.length && isIdentChar(lineText[segEnd])) {
			segEnd++;
		}
	}
	else if (ch === "[") {
		const close = findMatchingCloseBracket(lineText, character);
		if (close < 0) {
			return undefined;
		}
		segStart = character;
		segEnd = close + 1;
	}
	else if (ch === "]") {
		const open = findMatchingOpenBracket(lineText, character);
		if (open < 0) {
			return undefined;
		}
		segStart = open;
		segEnd = character + 1;
	}
	else {
		// Cursor may be inside quotes within a bracket lookup: local['key']
		let open = -1;
		for (let i = character - 1; i >= 0; i--) {
			if (lineText[i] === "]") {
				break;
			}
			if (lineText[i] === "[") {
				open = i;
				break;
			}
		}
		if (open < 0) {
			return undefined;
		}
		const close = findMatchingCloseBracket(lineText, open);
		if (close < character) {
			return undefined;
		}
		segStart = open;
		segEnd = close + 1;
	}

	// If the hovered identifier is inside brackets (e.g. `local['subKey']` or
	// `arr[idx]`) and preceded directly by `'`/`"`, expand to the bracket lookup.
	if (segStart > 0 && (lineText[segStart - 1] === "'" || lineText[segStart - 1] === "\"")) {
		const quote = lineText[segStart - 1];
		if (segStart >= 2 && lineText[segStart - 2] === "[" && segEnd < lineText.length && lineText[segEnd] === quote && segEnd + 1 < lineText.length && lineText[segEnd + 1] === "]") {
			segStart -= 2;
			segEnd += 2;
		}
		else {
			// Plain string literal, not a variable.
			return undefined;
		}
	}

	// Avoid evaluating direct calls (`fn()` / `obj.method()`) on hover.
	let after = segEnd;
	while (after < lineText.length && (lineText[after] === " " || lineText[after] === "\t")) {
		after++;
	}
	if (after < lineText.length && lineText[after] === "(") {
		return undefined;
	}

	// Walk backward across preceding `.ident` and `[...]` chain links.
	let start = segStart;
	while (start > 0) {
		if (lineText[start - 1] === ".") {
			let prev = start - 2;
			if (prev < 0) {
				break;
			}
			if (isIdentChar(lineText[prev])) {
				while (prev > 0 && isIdentChar(lineText[prev - 1])) {
					prev--;
				}
				start = prev;
				continue;
			}
			if (lineText[prev] === "]") {
				const open = findMatchingOpenBracket(lineText, prev);
				if (open < 0) {
					break;
				}
				start = open;
				continue;
			}
			break;
		}

		if (lineText[start] === "[") {
			let prev = start - 1;
			if (prev < 0) {
				break;
			}
			if (isIdentChar(lineText[prev])) {
				while (prev > 0 && isIdentChar(lineText[prev - 1])) {
					prev--;
				}
				start = prev;
				continue;
			}
			if (lineText[prev] === "]") {
				const open = findMatchingOpenBracket(lineText, prev);
				if (open < 0) {
					break;
				}
				start = open;
				continue;
			}
			break;
		}

		break;
	}

	const expression = lineText.slice(start, segEnd);
	if (expression.length === 0 || !isIdentStart(expression[0])) {
		return undefined;
	}

	if (start === segStart && STANDALONE_KEYWORDS.has(expression.toLowerCase())) {
		return undefined;
	}

	return { start, end: segEnd, expression };
}

/**
 * Pretty-prints a JSON response from Lucee's debugger custom requests, falling
 * back to the raw payload when the server returned non-JSON text.
 * @param raw the content field returned by the debugger
 */
export function formatDebugJson(raw: string): { text: string; isJson: boolean } {
	try {
		return { text: JSON.stringify(JSON.parse(raw), undefined, 4), isJson: true };
	}
	catch {
		return { text: `Failed to parse the following JSON:\n${raw}`, isJson: false };
	}
}

/**
 * Formats the response of Lucee's `debugBreakpointBindings` custom DAP request.
 * @param data the response body from `debugBreakpointBindings`
 */
export function formatBreakpointBindings(data: DebugBreakpointBindingsResponse): string {
	const breakpoints = [...(data.breakpoints ?? [])].sort(([a], [b]) => a.localeCompare(b));
	const pathTransforms = data.pathTransforms ?? [];
	const canonicalFilenames = [...(data.canonicalFilenames ?? [])].sort((a, b) => a.localeCompare(b));

	return [
		"Breakpoints the debugger has:",
		breakpoints.length === 0
			? "  <<none>>"
			: breakpoints.map(([idePath, serverPath]) => `  (ide)    ${idePath}\n  (server) ${serverPath}`).join("\n\n"),
		"",
		"Path transforms:",
		pathTransforms.length === 0
			? "  <<none>>"
			: pathTransforms.map((v) => `  ${v}`).join("\n"),
		"",
		"Files the debugger knows about (all filenames are as the server sees them, and match against breakpoint 'server' paths):",
		canonicalFilenames.length === 0
			? "  <<none>>"
			: canonicalFilenames.map((s) => `  ${s}`).join("\n"),
	].join("\n");
}

/**
 * Reports whether a debug session configuration explicitly targets Lucee.
 * @param config the session configuration object
 */
export function isLuceeSessionConfig(config: Record<string, unknown> | undefined): boolean {
	if (!config || typeof config.cfmlEngine !== "string") {
		return false;
	}
	const engine = config.cfmlEngine.trim().toLowerCase();
	return engine === "lucee" || engine === "railo";
}
