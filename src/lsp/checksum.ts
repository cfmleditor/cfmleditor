import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { coerce, gte } from "semver";

/**
 * Checking a downloaded server against the SHA-256 its release publishes.
 *
 * Free of `vscode`, like `serverAsset.ts`, because the packaging script checks the
 * archive it bundles by the same rules the extension checks one it downloads. Two
 * copies of the rules would drift, and the symptom would be a build that ships a
 * binary the running extension would have refused.
 */

/**
 * The first release that publishes a `<archive>.sha256` beside every archive.
 * Earlier releases can publish a shared checksums.txt instead.
 */
export const SIDECARS_PUBLISHED_FROM = "0.7.6";

/** Why a downloaded archive could not be trusted. */
export class ChecksumError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ChecksumError";
	}
}

/**
 * Newer releases must provide the individual checksum even if a manifest exists.
 * @param tag the release tag
 * @returns whether only an individual checksum is accepted
 */
export function sidecarRequired(tag: string): boolean {
	const version = coerce(tag);

	return version === null || gte(version, SIDECARS_PUBLISHED_FROM);
}

/**
 * Reads the hash out of a `.sha256` file.
 *
 * The files are `sha256sum` output, `<hex>  <file name>`, so that
 * `sha256sum -c` accepts them. A bare hash, and the `*` that marks a binary read,
 * are taken too. The file name is checked when there is one: a checksum for another
 * archive is not this archive's.
 * @param text the contents of the `.sha256` file
 * @param assetName the archive the checksum is meant for
 * @returns the hash, in lower case
 * @throws {ChecksumError} when the text is not a single checksum, or names another file
 */
export function parseChecksumFile(text: string, assetName: string): string {
	const lines = text.split(/\r?\n/).filter(line => line.trim() !== "");
	if (lines.length !== 1) {
		throw new ChecksumError(`the checksum for ${assetName} is not a single line (${lines.length} lines)`);
	}

	const match = /^([0-9a-f]{64})(?:[ \t]+\*?(\S.*?))?[ \t]*$/i.exec(lines[0].trim());
	if (!match) {
		throw new ChecksumError(`the checksum for ${assetName} is not a SHA-256`);
	}

	const named = match[2];
	if (named !== undefined && path.posix.basename(named) !== assetName) {
		throw new ChecksumError(`the checksum is for ${named}, not ${assetName}`);
	}

	return match[1].toLowerCase();
}

/**
 * Hashes a file without reading it all into memory.
 * @param file the file to hash
 * @returns the SHA-256, in lower case hex
 */
export function sha256OfFile(file: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const hash = crypto.createHash("sha256");
		const input = fs.createReadStream(file);
		let digest: string | undefined;

		input.on("error", reject);
		input.on("data", chunk => hash.update(chunk));
		input.on("end", () => {
			digest = hash.digest("hex");
		});
		// Resolve on `close` rather than `end` so the file descriptor is closed
		// before the caller removes the file (on Windows, unlinking a file with
		// an open handle leaves it in a delete-pending state).
		input.on("close", () => {
			if (digest !== undefined) {
				resolve(digest);
			}
		});
	});
}

/**
 * Checks an archive against the text of its `.sha256` file.
 * @param archivePath the downloaded archive
 * @param checksumText the contents of its `.sha256` file
 * @param assetName the archive's name on the release
 * @throws {ChecksumError} when the archive does not match
 */
export async function verifyChecksum(archivePath: string, checksumText: string, assetName: string): Promise<void> {
	const expected = parseChecksumFile(checksumText, assetName);
	const actual = await sha256OfFile(archivePath);

	if (actual !== expected) {
		throw new ChecksumError(`${assetName} does not match its published checksum (expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`);
	}
}

/** What `verifyArchive` needs to know. */
export interface VerifyArchiveOptions {
	/** The release tag the archive came from. */
	tag: string;
	/** The archive's name on the release. */
	assetName: string;
	/** The downloaded archive. */
	archivePath: string;
	/** The contents of the archive's `.sha256` file, or undefined when the release has none. */
	checksumText: string | undefined;
	/** Fetch the shared checksums.txt only for older releases missing an individual checksum. */
	loadManifest: () => Promise<string | undefined>;
}

/**
 * Require exactly one named checksum in the shared release manifest.
 * @param manifest contents of checksums.txt
 * @param assetName exact archive name
 * @returns the matching sha256sum line
 */
function manifestEntry(manifest: string, assetName: string): string {
	const matches = manifest.split(/\r?\n/).filter(line => {
		const fields = /^\S+[ \t]+\*?(.+)$/.exec(line.trim());

		return fields?.[1] === assetName;
	});

	if (matches.length !== 1) {
		throw new ChecksumError(`Expected one checksum for ${assetName} in checksums.txt, found ${matches.length}`);
	}

	return matches[0];
}

/**
 * Verify the archive before extraction, including downloads pinned to legacy releases.
 * @param options the archive and what its release published
 * @throws {ChecksumError} when the checksum is unavailable or does not match
 */
export async function verifyArchive(options: VerifyArchiveOptions): Promise<void> {
	const { tag, assetName, archivePath, checksumText, loadManifest } = options;

	if (checksumText !== undefined) {
		return verifyChecksum(archivePath, checksumText, assetName);
	}

	const manifest = sidecarRequired(tag) ? undefined : await loadManifest();
	if (manifest === undefined) {
		throw new ChecksumError(`${tag} publishes no checksum for ${assetName}, so it cannot be verified`);
	}

	await verifyChecksum(archivePath, manifestEntry(manifest, assetName), assetName);
}
