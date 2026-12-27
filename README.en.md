<p align="center"><img src="public-assets/banner.png" alt="Bilingual LaTeX Studio" width="100%" /></p>

# Bilingual LaTeX Studio

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Migration](MIGRATION.md) · [Privacy](PRIVACY.md)

**An editable Chinese mirror for English academic LaTeX in VS Code.** Read, revise and inspect a manuscript without turning it into a disconnected second document. English TeX remains authoritative; explicit, validated patches are reviewed before writeback.

<p align="center"><img src="public-assets/research-demo.png" alt="Side-by-side bilingual reading and section outline" width="100%" /></p>
<p align="center"><sub>Actual v0.2.1 Webview rendered with synthetic manuscript content and a mock host bridge; no real manuscript or API credentials.</sub></p>

> **Privacy and fees:** Mock makes no model calls by default. After explicit consent to your chosen endpoint, opening/saving manuscripts and processing visible cache misses can automatically send required text/context; explicit retranslation, revision and polishing also send requests. Glossary/style rules may be included and the API key is used for authentication. Prose is not anonymized. Recipient, jurisdiction, retention and fees depend on the selected provider. No publisher telemetry or manuscript/credential collection. Local translation memory persists without automatic eviction; there is no in-app bulk delete. Optional PDF previews/export invoke local Poppler or supported browsers. See [Privacy](PRIVACY.md).

## Parsing and recovery in 0.2.7

Drafts without verifiable target mappings are retained as read-only conflicts. Copy the retained content and check the English source before discarding and re-entering the edit. Existing translation memory is preserved.

Previously author-approved translations are restored directly only when their source-map identity and ordered protected markers can be verified. The original historical record is retained; Studio first reuses verified local memory and otherwise waits for an explicit paragraph-level retranslation.

The local parser recognizes common formatting wrappers, link text, quotation environments and simple single-argument formatting macros defined in the same preamble. Unknown environments with plain text can appear as local read-only previews. If the document cannot be paired, Studio shows read-only source passages and pauses translation and write-back until the source is repaired. The extension bundles unified-latex for local argument analysis. Patches use original source ranges.

## Highlights

| Workspace | What you can do |
|---|---|
| Read and navigate | Chinese-only, side-by-side or stacked bilingual layout; search, outline, collapsible sections, private notes, visible-section priority; continuous reading of literal included files |
| Edit and review | Continuous Chinese editing; explicitly edit supported formulas, numbers, units and citations; local validations, review, native Undo, retained drafts; conservative non-overlapping three-way prose merging and exact-base revision recovery |
| Research tools | Local project glossary, on-demand academic polishing, read-only paper-version comparison, syntactic LaTeX diagnostics, heuristic scientific consistency warnings, references and formula occurrence navigation |
| Translation memory | Persistent exact paragraph cache, strictly aligned independent sentence batches, cross-file reuse, bounded concurrency (default 30, configurable 1–100), actual HTTP and returned token statistics, offline cache-only mode, local backup and merge import |
| Figures and export | Local supported images, booktabs and other supported tables, mathematical rendering, bilingual HTML and local-browser PDF export |

<p align="center"><img src="public-assets/workflow.png" alt="Safe local validation and only missing translations are requested" width="98%" /></p>

## Install or build

Find **[Bilingual LaTeX Studio](https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio)** in the VS Code Extensions view. Verify publisher [Z-Top-01](https://marketplace.visualstudio.com/publishers/Z-Top-01) and extension ID `Z-Top-01.bilingual-latex-studio`. The extension is free; your configured model provider may charge separately. When switching from a local build, first export memory and disable the old extension; see [Migration](MIGRATION.md). Do not enable both IDs together.

Requirements: Node.js 22.13+ and npm, desktop VS Code (manifest minimum 1.90; Windows is the main tested platform). Poppler is optional for local PDF-image previews; Edge/Chrome/Chromium is needed for local PDF export.

<pre><code>git clone https://github.com/Z-Top-01/Bilingual-LaTeX-Studio.git
cd Bilingual-LaTeX-Studio
npm ci</code></pre>

<pre><code>npm run check
npm run build
npm run package
code --install-extension releases/bilingual-latex-studio-0.2.7.vsix</code></pre>

The independent build uses pinned official MathJax resources, not the PaperMirror VSIX import. See [Third-party notices](THIRD_PARTY_NOTICES.md).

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

This is a conservative editor, not a general TeX compiler or a scientific fact checker. Unsupported macros, accessibility wrappers, dynamic TikZ and ambiguous protected structures remain read-only or reveal exact source. Three-way merging is limited to verified non-overlapping prose; revision restoration requires the exact post-edit document state. Statistical diagnostics are risk hints, not correctness proofs. Formula indexing is textual, not algebraic reasoning. Exports retain escaped source for complex formulas and may omit unsupported graphics; no arbitrary TeX executes. Cross-platform, provider-specific, physical dual-monitor/IME behavior and the native history-confirmation dialog are not exhaustively tested.

## Development

<pre><code>npm run check
npx playwright install chromium
npm test</code></pre>

The previous 0.2.0 development release passed 183 core tests (including the opt-in local PDF smoke test), 29 browser/compatibility tests, and 51 actual isolated Windows VS Code integration cases. These use synthetic data, Mock or loopback services. See [CONTRIBUTING.md](CONTRIBUTING.md) for reproduction and specific suites.

Bug reports are welcome with a minimal synthetic reproducer and your VS Code version. **Never post real manuscripts, keys, personal paths or private translation memory in issues or logs.**

Studio-authored code is [MIT](LICENSE). Thanks to [PaperMirror](https://github.com/yangkaixin233/PaperMirror) for inspiring early workflows and to MathJax contributors. v0.2.1 excludes the former PaperMirror compatibility runtime and assets. See [third-party notices](THIRD_PARTY_NOTICES.md) and [Support](SUPPORT.md).
