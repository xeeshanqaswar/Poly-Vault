# AGENTS.md

Guardrails and runbooks for working in the **Poly Vault** repository.

Project: Poly Vault · offline-first desktop asset manager (**Tauri 2 + Rust**) with a
Unity 6 bridge plugin. Maintainer: **Zeeshan Qaswar**. Repo:
<https://github.com/xeeshanqaswar/Poly-Vault>.

The most important job here is **publishing a new version end-to-end without
being asked twice** — follow the runbook in [Publishing a new version](#publishing-a-new-version).

---

## Environment (Windows)

- OS is Windows; shell is **PowerShell 5.1**.
- **Always refresh PATH** at the start of every command (including Cargo & local tools):
  `$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User") + ";$env:USERPROFILE\.cargo\bin"`
- Build and run purely with Rust / Tauri:
  `cargo run --manifest-path src-tauri/Cargo.toml` (dev) and
  `src-tauri\target\release\poly-vault.exe` (release).
- The app binds **127.0.0.1:7100**. Before any app launch or integration test touching 7100,
  kill stale instances:
  `taskkill /IM "Poly Vault.exe" /F 2>$null; taskkill /IM poly-vault.exe /F 2>$null; Start-Sleep -Seconds 2`
- Test/dev hooks: `ASSETVAULT_USER_DATA` (isolated data), `ASSETVAULT_BOOT_LIBRARY` (register a
  library at boot), `ASSETVAULT_NO_ENRICH=1` (offline tests).
- Working directory moved to **`E:\Poly Vault`** (2026-09-20). Never assume a different root.

### GitHub automation (no `gh` CLI is installed)

Get the cached token from Windows Credential Manager and use it as a bearer token for
`api.github.com` / `uploads.github.com`:

```powershell
$cred = "protocol=https`nhost=github.com`n`n" | git credential fill 2>$null
$tok  = ($cred | Where-Object { $_ -like 'password=*' }) -replace '^password=',''
$h    = @{ Authorization = "token $tok"; Accept = 'application/vnd.github+json'; 'User-Agent' = 'poly-vault-rel' }
```

- **Upload release assets with `curl.exe` only.** PowerShell `Invoke-RestMethod` is rejected by
  `uploads.github.com` with HTTP 400. Pattern:
  `curl.exe -sS -X POST -H "Authorization: token $tok" -H "Content-Type: application/octet-stream" --data-binary "@<file>" "https://uploads.github.com/repos/xeeshanqaswar/Poly-Vault/releases/<id>/assets?name=<urlencoded name>"`
- API query examples seen working: PATCH `/repos/...` (description/topics), POST `/releases`,
  GET `/actions/runs`, GET `/actions/runs/<id>/artifacts`, GET `/actions/artifacts/<id>/zip`,
  POST `/actions/workflows/build.yml/dispatches`.

---

## Repo map (quick)

| Path | Contents |
| --- | --- |
| `src-tauri/src/lib.rs` | Tauri builder, single-instance lock, window setup, bridge task |
| `src-tauri/src/commands.rs` | Tauri IPC commands backing `window.assetVault` |
| `src-tauri/src/library.rs` | Scanner: asset/container detection, aggregation, kind bucketing |
| `src-tauri/src/bridge.rs` | Axum HTTP bridge `:7100`, job queue, guards, Unity routes, unit/HTTP tests |
| `src-tauri/src/mcp.rs` | MCP Streamable HTTP endpoint (`POST /mcp`), guarded exports, agent sessions |
| `src-tauri/src/state.rs` | JSON-backed stores (`asset-vault-*.json`), enrichment queue, job pruning |
| `ui/` | Tauri WebView frontend — `index.html`, `style.css`, `renderer.js`, `tauri.js` (no frameworks) |
| `unity-plugin/PolyVault/` | UPM Editor package `com.polyvault.bridge` (Unity 6000.0), UPM + `Editor/AssetVault*.cs` |
| `docs/SPECIFICATION.md` | Product spec — capabilities, API contracts, behaviours |
| `docs/TECHNICAL.md` | Implementation guide — architecture, storage, packaging |
| `docs/RUST-PORT.md` | Tauri 2 + Rust implementation reference |
| `CHANGELOG.md`, `CONTRIBUTING.md`, `README.md` | Standard project docs |

Detailed docs live in `docs/SPECIFICATION.md` and `docs/TECHNICAL.md`; read the relevant section
before making changes.

---

## Conventions

- **No inline comments** unless a decision is genuinely non-obvious.
- Renderer stays dependency-free; theming is `data-theme` + CSS custom properties; fonts are the
  bundled Montserrat woff2 files.
- **Keep internal identifiers stable**: Tauri command bridge `window.assetVault`, storage file names
  (`asset-vault-*.json`), ignore markers (`.assetvault-ignore`/`.nomedia`), C# `AssetVault.*`
  classes, internal temp prefixes.
- Exactly **three** themes: `default`, `dark`, `light`. `localStorage av.theme` wins, else default.
- Do **not** commit: `src-tauri/target/`, `dist/`, `.release/`, `graphify-out/`, `data/`, `*.log`.
- Tests are the gate: `cargo test --manifest-path src-tauri/Cargo.toml` must pass before any release.
- **Always keep `dist/` up to date and purge older versions**: Whenever builds or releases are updated, remove all older-version artifacts from `dist/` and `.release/`, then populate `dist/` with the current version (`PolyVault-Setup-<ver>.exe`, `PolyVault-Unity-<ver>.tgz`/`.zip`, and any downloaded release installers for that version) so old versions never linger.
- **Always update graphify and builds after modifications**: Whenever code changes are made, run `graphify update .`, update the local builds (`cargo tauri build --bundles nsis` inside `src-tauri/`, Unity package artifacts in `.release/`), and sync the clean current-version installers into `dist/` (and `E:\Poly Vault\dist\`), removing any older versions first.
- Branch: `main` only. Global git identity is already configured.

---

## Publishing a new version

Executable runbook — do all of this in order without asking (confirming the version number is the
only thing worth a question).

1. **Bump the version** (e.g. `0.4.3 → 0.5.0`) in:
   - `src-tauri/Cargo.toml` → `version` (and refresh `src-tauri/Cargo.lock` via `cargo check`)
   - `src-tauri/tauri.conf.json` → `version`
   - `unity-plugin/PolyVault/package.json` → `version` (keep in lockstep with the app)

2. **Update `CHANGELOG.md`** — add a new `[x.y.z] — <date>` section (Keep a Changelog format)
   above the previous release, carrying over any still-open `[Unreleased]` notes.

3. **Update version references** in `README.md` (installer table, version badge) and any `docs/`
   mentions of the old version.

4. **Verify**: `cargo test --manifest-path src-tauri/Cargo.toml` (all unit and HTTP integration tests must pass).

5. **Build the Windows installer** locally (`src-tauri/`): `cargo tauri build --bundles nsis` → `src-tauri\target\release\bundle\nsis\Poly Vault_<ver>_x64-setup.exe`. Clear older versions out of `dist/` and copy the new installer as `dist\PolyVault-Setup-<ver>.exe`.

6. **Build the Unity package artifacts** (staging in `.release/` and `dist/`, both gitignored):
   Remove any previous-version artifacts from `.release/` and `dist/`, stage `unity-plugin/PolyVault` under a `package/` directory for `.tgz` via `tar -czf` (for UPM compatibility), and archive `unity-plugin\PolyVault` into `.release\PolyVault-Unity-<ver>.zip` (and mirror both into `dist/`).

7. **Commit** with a conventional message (e.g. `chore: release v<ver>`) and push `main`.

8. **Tag and push** (triggers the CI installers workflow `v*`):
   ```powershell
   git tag -a v<ver> -m "Poly Vault <ver>"
   git push origin v<ver>
   ```

9. **Wait for CI.** Poll
    `GET /repos/xeeshanqaswar/Poly-Vault/actions/runs?event=push&per_page=5` until the run for the
    new tag reaches `conclusion: success` (all jobs must succeed).

10. **Create the GitHub release** for tag `v<ver>` via `POST /repos/xeeshanqaswar/Poly-Vault/releases`
    (`tag_name`, `target_commitish: main`, `draft: false`, `prerelease: false`) with release notes:
    highlights, install notes (unsigned/SmartScreen, macOS gatekeeper, Linux perms), and a link to
    the docs.

11. **Upload assets** to the release with `curl.exe` (see token pattern above):
    - Windows NSIS installer (`PolyVault-Setup-<ver>.exe` / `Poly Vault_<ver>_x64-setup.exe`)
    - Unity UPM packages (`.release\PolyVault-Unity-<ver>.tgz`, `.release\PolyVault-Unity-<ver>.zip`)
    - Linux `.AppImage` + `.deb` and macOS `x64` / `arm64` `.dmg` + `.zip` downloaded from CI artifacts.

12. **Verify** the release lists every asset (`GET /releases/tags/v<ver>` → `assets[]`), then report
    the release URL.

**Version-sensitive files to double-check after bumping:** `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`,
`src-tauri/tauri.conf.json`, `unity-plugin/PolyVault/package.json`, `README.md`,
`docs/SPECIFICATION.md`, `docs/TECHNICAL.md`, `CHANGELOG.md`.

---

## Cross-platform Tauri packaging notes

- Icons live in `src-tauri/icons/` (regenerated with `cargo tauri icon branding/icon.png` if artwork changes).
- Bundle identifier is `com.polyvault.desktop` (`src-tauri/tauri.conf.json`).
- AppImage / `.deb` and macOS `.dmg` builds are built on CI (`ubuntu-latest` and `macos-latest`).
- macOS CI reads `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` if configured; otherwise builds unsigned DMGs (users right-click → Open or clear quarantine).

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).

### Poly Vault specifics (mandatory)

- **Every code modification must refresh graphify and builds in the same session**:
  - **Graph**: run `graphify update .` (or `graphify update . --force` if a refactor deleted code) right after the last edit of a task.
  - **Builds**: run `cargo tauri build --bundles nsis` (inside `src-tauri/`), update Unity package artifacts in `.release/`, and clean-sync the latest version into `dist/` (removing any older version artifacts from `dist/` and `.release/`).
  - A task is not done while either the graph, `dist/`, or the builds are stale.
- Refresh the graph with `--force` when a refactor deletes code (`graphify update . --force`), otherwise
  the rebuild is skipped as a possible regression.
- `graphify` is **not on the machine PATH** by default. Bootstrap every session with the standard PATH
  refresh plus `"$env:USERPROFILE\.local\bin"` appended, or call
  `& "$env:USERPROFILE\.local\bin\graphify.exe"`.
- No LLM API key is configured on this machine, so **always pass `--code-only`**:
  - first build: `graphify extract . --code-only` then `graphify cluster-only . --no-label`
  - incremental: `graphify update .`
  - `cluster-only` without `--no-label` fails trying to auto-detect a backend.
- `graphify-out/` is gitignored (generated, ~0.8 MB per build). Do not force-add it. On a fresh clone,
  build it once with the first-build command above. `.opencode/` **is** committed (skill + plugin), so the
  graphify reminder and instructions travel with the repo.
- `graphify hook install` already put a `post-commit` + `post-checkout` rebuild in `.git/hooks` (local,
  not committed) and registered a `graphify` union merge driver for `graph.json`. After a pull that touched
  code, run `graphify update .` to pick up the merged state.
- Use the graph to save tokens: prefer `graphify query` / `path` / `explain` / `affected` / `god-nodes`
  over grepping or reading whole files. `graphify affected "<symbol>"` is the fast way to find every call
  site that a change touches (e.g. before renaming an IPC channel or a bridge route).
