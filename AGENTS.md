# AGENTS.md

SQLite Peek: a read-only SQLite viewer for VS Code, published as `christopheralphonse.sqlite-peek`. This file covers the code layout, the rules for changes, the checks to run, and how releases work.

**Merging a `chore: release` pull request publishes to users.** See [Release](#release).

## Layout

- `extension.js`: registers the `sqlitePeek.viewer` custom editor, loads the database with sql.js (WebAssembly), answers webview messages (`ready`, `page`, `schema`, `query`, `relations`), and reloads when the file changes on disk.
- `relations.js`: reads tables and foreign keys, and chooses the crow's foot marks. Does not load `vscode`.
- `media/viewer.js`, `media/viewer.css`: the webview UI. Plain DOM, no framework, no build step.
- `media/layout.js`: positions for the relation graph and ER diagram. Does not touch the page.
- `media/diagram.js`: draws the relation graph and ER diagram, and handles their input.
- `scripts/release.js`: picks the next version and writes the changelog section. Not packaged.
- `relations.test.js`, `layout.test.js`, `release.test.js`: tests for Node's built-in runner. Not packaged.
- `images/icon.png`: Marketplace icon, rendered from `images/icon.svg` (the SVG is not packaged).
- `media/images/`: README screenshots. Not packaged; the Marketplace loads them from GitHub.

## Rules

- Never write to the database file. Queries run against an in-memory copy; say so in any UI text about changes.
- Quote every identifier that comes from the webview with `quoteIdent`. Clamp numbers from the webview before putting them in SQL.
- Keep the webview CSP strict: scripts only by nonce, styles only from `webview.cspSource`.
- No comments in code. No new runtime dependencies besides `sql.js`.
- Keep the VSIX small. Anything not needed at runtime goes in `.vscodeignore`.

## Develop

```sh
npm install
npm run package                     # builds sqlite-peek.vsix
code --install-extension sqlite-peek.vsix --force
```

Before calling a change done:

```sh
npm run check                       # syntax check of every source file
npm test
npm run package                     # must print DONE and list about 17 files
```

## Release

GitHub Actions picks the version, writes the changelog, and publishes. Never bump the version, tag, or edit `CHANGELOG.md` by hand.

### How a release happens

Every push to `main` runs `.github/workflows/publish.yml`, named **Release** in GitHub. It does one of two things:

1. **Proposes a release.** When the version in `package.json` already has a `v*` tag, the workflow computes the next version. If one is due, it opens or updates one `chore: release vX.Y.Z` pull request from `release/next`. That pull request updates `package.json`, `package-lock.json`, and `CHANGELOG.md`.
2. **Publishes.** When the version has no tag, the release pull request was merged. The workflow runs the checks and tests, builds the VSIX, and publishes to the VS Code Marketplace. It then creates the tag and a GitHub release with the VSIX attached.

If publishing fails, rerun the failed run or use **Actions → Release → Run workflow**.

### How commit messages choose the version

The workflow takes the highest bump from the commits since the last `v*` tag:

| Commit prefix | Bump |
| --- | --- |
| `!` after the type (`feat!:`), or a `BREAKING CHANGE:` footer on a prefixed commit | major |
| `feat` | minor |
| `fix`, `perf`, `refactor`, `revert` | patch |
| Any other prefix, or no prefix | none |

Use a prefix from the table on every commit. Without one, a change does not propose a release, but its subject still appears in the next release's changelog. When you squash-merge, check that the final commit subject keeps the prefix.

To see the version `main` would get, run `node scripts/release.js version`. Empty output means no release is due.

### Repository setting the workflow needs

Opening the release pull request requires **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**.

### Open VSX

`.github/workflows/open-vsx.yml` runs after each successful Release run and publishes the latest GitHub release's VSIX to Open VSX. It skips when Open VSX already has that version, and skips with a warning while the extension is not live there. To run it by hand:

```sh
gh workflow run open-vsx.yml
```

### Publishing credentials

Both registries use Trusted Publishing through OpenID Connect (OIDC), so no token is stored. Each registry checks the repository and workflow file name. Renaming either one can break publishing until you update the matching entry:

| Registry | Workflow | Settings |
| --- | --- | --- |
| VS Code Marketplace | `publish.yml` | [Marketplace trusted publishing](https://marketplace.visualstudio.com/manage/publishers/christopheralphonse/trustedpublishing) |
| Open VSX | `open-vsx.yml` | [Open VSX trusted publishers](https://open-vsx.org/user-settings/trusted-publishers) |

The owner is `ChristopherAlphonse` and the repository is `SQLite-peek`, renamed from `sqlite-viewer-local`.

### Upload to the Marketplace by hand

On the publisher page, use **New extension → Visual Studio Code**. The **Visual Studio** option fails with `Value cannot be null. Parameter name: v1`.
