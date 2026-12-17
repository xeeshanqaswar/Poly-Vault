# Contributing

Thanks for taking the time to contribute to **Poly Vault**. This is a friendly,
small project — questions, bug reports, feature ideas, and pull requests are
all welcome.

## Ground rules

- **Be kind.** This is an open source project written by one person. Assume
  good faith from everyone.
- **One change per PR.** Small, focused pull requests are much easier to
  review than a bundle of unrelated edits.
- **Keep the tests green.** `cargo test --manifest-path src-tauri/Cargo.toml`
  must pass before a merge (see below).
- **Match the code style.** The backend is pure Rust (Tauri 2 + axum) and the
  renderer (`ui/`) stays dependency-free; follow the existing conventions in
  the file you touch. Do not add inline comments unless they explain a
  genuinely non-obvious decision.
- **No secrets.** Never commit tokens, certificates, or private data.

## Getting started

```powershell
cargo run --manifest-path src-tauri/Cargo.toml   # run the app (dev)
```

Requirements: [Rust](https://rustup.rs) toolchain (`1.77+`) and platform WebView
system dependencies (WebView2 on Windows, WebKitGTK 4.1 on Linux, Xcode CLT on macOS).

### Running the test suite

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
```

Tests use isolated temporary directories and ephemeral loopback ports, so they
never touch your real libraries. All Rust unit and HTTP integration tests must
pass before submitting a PR.

### Regenerating assets (only when branding/artwork changed)

```powershell
npm run icons      # build/icon.* + ui/assets/logo.png + Montserrat woff2
```

## Reporting bugs

Open an issue with:

- OS and version (Windows/Linux/macOS).
- Poly Vault version (from `dist` installer name or `package.json`).
- Steps to reproduce.
- If relevant, the library folder layout that triggers the problem
  (paths can be trimmed).

## Feature ideas

Check `docs/SPECIFICATION.md` and `docs/TECHNICAL.md` first — the requested
behavior may already exist and just needs a fix, or may already be on the
roadmap. Discuss larger features in an issue *before* writing lots of code.

## Submitting changes

1. Fork the repository and create a feature branch.
2. Make your change, keeping it scoped.
3. Run `npm run smoke` and `npm run e2e`.
4. Commit with a concise message describing *why* (match existing history
   style).
5. Open a pull request referencing any related issue.

## Maintainers

- **Zeeshan Qaswar** — author and current maintainer.