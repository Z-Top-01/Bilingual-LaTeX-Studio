<p align="center"><img src="public-assets/banner.png" alt="Bilingual LaTeX Studio" width="100%" /></p>

# Bilingual LaTeX Studio

[简体中文](README.md) · [v0.2.0 release notes](RELEASE_NOTES_v0.2.0.md) · [Privacy](PRIVACY.md)

**An editable Chinese mirror for English academic LaTeX in VS Code.** Read, revise and inspect a manuscript without turning it into a disconnected second document. English TeX remains authoritative; explicit, validated patches are reviewed before writeback.

<p align="center"><img src="public-assets/research-demo.png" alt="Side-by-side bilingual reading and section outline" width="100%" /></p>
<p align="center"><sub>Actual v0.2.0 Webview rendered with synthetic manuscript content and a mock host bridge; no real manuscript or API credentials.</sub></p>

> This is a **source release**, not a VS Code Marketplace listing or an official binary distribution. Build locally using the verified upstream compatibility baseline described below.

## Highlights in v0.2.0

| Workspace | What you can do |
|---|---|
| Read and navigate | Chinese-only, side-by-side or stacked bilingual layout; search, outline, collapsible sections, private notes, visible-section priority; continuous reading of literal included files |
| Edit and review | Continuous Chinese editing; explicitly edit supported formulas, numbers, units and citations; local validations, review, native Undo, retained drafts; conservative non-overlapping three-way prose merging and exact-base revision recovery |
| Research tools | Local project glossary, on-demand academic polishing, read-only paper-version comparison, syntactic LaTeX diagnostics, heuristic scientific consistency warnings, references and formula occurrence navigation |
| Translation memory | Persistent exact paragraph cache, strictly aligned independent sentence batches, cross-file reuse, bounded concurrency (default 30, configurable 1–100), actual HTTP and returned token statistics, offline cache-only mode, local backup and merge import |
| Figures and export | Local supported images, booktabs and other supported tables, mathematical rendering, bilingual HTML and local-browser PDF export |

<p align="center"><img src="public-assets/workflow.png" alt="Safe local validation and only missing translations are requested" width="98%" /></p>

## Build and install

Requirements: Node.js 22.13+ and npm, desktop VS Code (manifest minimum 1.90; Windows is the main tested platform). Poppler is optional for local PDF-image previews; Edge/Chrome/Chromium is needed for local PDF export.

<pre><code>git clone https://github.com/Z-Top-01/Bilingual-LaTeX-Studio.git
cd Bilingual-LaTeX-Studio
npm ci</code></pre>

Obtain the publisher's pinned [PaperMirror v1.0.3 VSIX](https://github.com/yangkaixin233/PaperMirror/releases/tag/v1.0.3) separately. Its SHA-256 must be:

<pre><code>f4ddc15ef7d4d10ef2f8085bc4c25cb388c452a3e918212005ba477ebd456a1e</code></pre>

<pre><code>npm run legacy:import -- "/path/to/papermirror-vscode-1.0.3.vsix"
npm run check
npm run build
npm run package
code --install-extension releases/bilingual-latex-studio-0.2.0.vsix</code></pre>

The import is local and fails on a hash mismatch. It does not download, redistribute or silently replace third-party components. See [Third-party notices](THIRD_PARTY_NOTICES.md).

Open [the synthetic demo](examples/bilingual-demo.tex) in VS Code and click the native **A/中** toolbar button. Mock mode is an offline capability demonstration, not real translation. Right-click the mirror tab and choose **Move into New Window** for a separate reading window.

## Configure a translation provider

In the mirror, click **设置 (Settings)**. The fixed editor tab lets you switch windows without losing unsaved form input.

| Field | Value |
|---|---|
| Service | OpenAI-compatible API (or Mock for local demonstrations) |
| Base URL | Exact provider-supplied base, e.g. HTTPS endpoint ending in '/v1'; do not append '/chat/completions' |
| Model | A model identifier supported by that provider |
| API key | Enter on the settings page; stored in VS Code SecretStorage, scoped to the endpoint |
| Timeout | Default 60000 ms |
| Concurrency | Default 30; adjust to the provider's limits |

Review and explicitly accept the data and cost notice before sending real translation requests. Connection tests send a fixed synthetic sentence. A saved key does not itself prove successful authentication. See [Privacy](PRIVACY.md).

<p align="center"><img src="public-assets/editor-demo.png" alt="Explicit formula editing, pending numeric edits, and continuous Chinese prose" width="94%" /></p>
<p align="center"><sub>Formula and data changes are staged for review; illustrated numbers are synthetic.</sub></p>

## Use the workspace

- Save updated English TeX to synchronize only changed or missing translations; exact existing cache entries remain valid across provider/model changes. Independently aligned sentences are reused when safely possible. Right-click a selected paragraph to explicitly retranslate it.
- Edit Chinese prose and supported protected atoms inline, end editing, inspect English before/after, and confirm. Save the English buffer in VS Code. Native Undo remains available.
- Open the main TeX project for continuous reading; non-current files are read-only until switched to that source file. Navigate, compare versions, manage local notes/terms, check data/LaTeX and run selected polishing from the tools sidebar.
- Activate Studio offline mode to reuse verified saved translations without new API requests. Use the tools sidebar to view actual usage, export/import translation memory, or export a local bilingual HTML/PDF.

## Limitations

This is a conservative editor, not a general TeX compiler or a scientific fact checker. Unsupported macros, accessibility wrappers, dynamic TikZ and ambiguous protected structures remain read-only or reveal exact source. Three-way merging is limited to verified non-overlapping prose; revision restoration requires the exact post-edit document state. Statistical diagnostics are risk hints, not correctness proofs. Formula indexing is textual, not algebraic reasoning. Exports retain escaped source for complex formulas and may omit unsupported graphics; no arbitrary TeX executes. Cross-platform, provider-specific, physical dual-monitor/IME behavior and the native history-confirmation dialog are not exhaustively tested. Legacy preview has independent settings.

## Development

<pre><code>npm run check
npx playwright install chromium
npm test</code></pre>

The 0.2.0 development release passed 183 core tests (including the opt-in local PDF smoke test), 29 browser/compatibility tests, and 51 actual isolated Windows VS Code integration cases. These use synthetic data, Mock or loopback services. See [CONTRIBUTING.md](CONTRIBUTING.md) for reproduction and specific suites.

Bug reports are welcome with a minimal synthetic reproducer and your VS Code version. **Never post real manuscripts, keys, personal paths or private translation memory in issues or logs.**

Studio-authored code is [MIT](LICENSE). Acknowledgments: [PaperMirror](https://github.com/yangkaixin233/PaperMirror), MathJax, NewComputerModern and Undici; see [third-party notices](THIRD_PARTY_NOTICES.md) for separate licenses and redistribution constraints. The compatibility bundle and font binaries are imported locally; this repository does not publicly redistribute them.
