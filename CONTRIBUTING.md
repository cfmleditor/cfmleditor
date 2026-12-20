# Contributing

If you would like to contribute enhancements or fixes, please read this document first.

## Setup

- Fork [cfmleditor](https://github.com/cfmleditor/cfmleditor)
- Clone your forked repository
- Install [Node.js with npm](https://nodejs.org) if not already installed
- Open this project as the workspace in VS Code
- Install the recommended extensions in `.vscode/extensions.json`
- Run `npm install` at workspace root to install dependencies  
  (this also downloads the CFML docs; set `CFML_SKIP_DOCS_DOWNLOAD=1` to skip that when offline)

## Working

- It is recommended to work on a separate feature branch created from the latest `master`.
- To debug, run the `Launch Extension` debug target in the [Debug View](https://code.visualstudio.com/docs/editor/debugging). This will:
  - Launch the `preLaunchTask` task to compile the extension
  - Launch a new VS Code instance with the `vscode-cfml` extension loaded
  - You will see a notification saying the development version of `vscode-cfml` overwrites the bundled version of `vscode-cfml` if you have an older version installed
- Make a pull request to the upstream `master`

## Packaging the language server

Released packages are platform-specific: each carries the `clif` binary (formerly `cfmleditor-lsp`)
for its own platform in `server/`, so a first run needs no network and the
download path only ever fetches a *newer* server than the one that shipped. The
version that ships is `clifVersion` in `package.json`. Packaging checks each archive it downloads
against the release's published `<archive>.sha256`, by the same rules the extension applies at run time
(`src/lsp/checksum.ts`), and a mismatch fails the build. It then checks the archive's build
attestation with `gh attestation verify` (`src/scripts/provenance.ts`): the archive must have been
built and attested by clif's `release.yml` at that tag, on a GitHub-hosted runner, and its digest
must be among the attested files. In CI a failure, or no `gh`, fails the build. On a developer's
machine a missing `gh` is a warning, and `CFML_SKIP_PROVENANCE=1` skips the check so packaging
works offline; a definite failure still fails. Releases before 0.7.6 have no attestation and are
not checked.

CFLint goes in the same directory, pinned by `cflintVersion`. The server runs
CFLint itself and looks for `cflint` on PATH before its own cache or a
download, so the extension puts `server/` on the PATH of the server it spawns
and the two need no other arrangement — appended, so a `cflint` the user
installed themselves still wins. A platform CFLint publishes no build for ships
without it and the server downloads one at first lint, which is also what the
universal package does. CFLint is a ~90 MB native image that deflates to ~28 MB,
so it is most of a platform package's ~37 MB.

- **`npm run publish` does a whole release**: builds every platform package
  plus the universal one, then sends all of them to the VS Marketplace and Open
  Marketplace in one call. The credential is either `VSCE_PAT` or a
  `npx vsce login <publisher>` already in the OS keychain, checked before the
  build starts rather than after the minute and a half it takes; `--dry-run`
  prints which one it found. Open VSX is paused — `--registries vsce,ovsx`
  includes it again, and it needs `OVSX_PAT` because `ovsx` has no login of
  its own. `--dry-run` prints what it would publish,
  `--registries` picks where it goes, `--skip-build` publishes what is already
  in `packages/`, and `--targets`/`--no-universal` narrow what gets built. Publishing the same version twice is not an error — it skips what
  is already up, so a release that fell over half way through is finished by
  running it again.
- **`npm run pack` builds the same packages without publishing anything**, into
  `packages/`: one VSIX per platform with that platform's server inside, then a
  universal one with no server. About a minute and a half. Same
  `--targets`, `--no-universal`, `--out` and `--version` flags.
- To do one target by hand: `npm run bundle-server -- --target darwin-arm64`
  puts that platform's binary in `server/`, then `npx vsce package --target
  darwin-arm64`. Targets are the [`vsce` ones](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#platformspecific-extensions):
  `win32-x64`, `win32-arm64`, `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`.
  Bundle before every package: `vsce package --target` does not check that
  `server/` holds that target's binary, and will happily ship whichever one was
  left there. Delete `server/` before building a universal package, or it goes
  to everyone. `npm run pack` handles both, which is why it is the easier path.
- The release workflow builds and checks all seven packages before publishing.
  Each destination uses the VSIX files from that workflow run. The run summary
  shows their SHA-256 checksums, which are also attached to GitHub releases.
  To release, merge the version bump, then push a `release/<version>` tag on that commit:
  the workflow sends the packages to the VS Marketplace (`VSCE_PAT`) and Open VSX
  (`OVSX_PAT`), then creates the GitHub release with them attached. Do not create the
  release by hand: releases are immutable, so nothing can be attached to one once it is
  published. **Run workflow** defaults to packaging and verification; choose the
  destinations explicitly when publishing from a manual run, and publish to GitHub only,
  marked as a pre-release, for a pre-release.
  The universal package is the
  fallback the Marketplace serves to platforms with no package of their own —
  armhf, alpine, web — and it downloads a server on demand.

`server/` and `packages/` are generated and git-ignored; nothing needs them to
run the extension from source, which downloads a server the first time one is
enabled.

## Guidelines

- Code should pass **ESLint** and **markdownlint** with the included configuration.
- Please use descriptive variable names and only use well-known abbreviations.
