<p align="center"><img src="public-assets/banner.png" alt="Bilingual LaTeX Studio" width="82%" /></p>

# Bilingual LaTeX Studio

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio"><img alt="Install in VS Code from the Marketplace" src="https://img.shields.io/badge/INSTALL_IN-VS_CODE_MARKETPLACE-007ACC?style=for-the-badge&logo=visualstudiocode&logoColor=white" /></a>
</p>
<p align="center"><strong>Install directly in VS Code — no source download, Node.js, Git or build needed.</strong></p>

<a name="install"></a>
## 📥 Install directly in VS Code (recommended)

**Do not clone the repository just to use the extension.** Install it for free from the official [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio); your separately configured model provider may charge for requests.

<p align="center"><a href="https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio"><img src="public-assets/marketplace-install.png" alt="Actual VS Code Extensions view: find Bilingual LaTeX Studio by publisher Z-Top-01 and click Install" width="96%" /></a></p>
<p align="center"><sub>Actual VS Code Marketplace view: Extensions icon → search → Install on the right. Click the image to open the official installation page.</sub></p>

1. Open VS Code and click the **Extensions** icon in the left Activity Bar, or press **Ctrl+Shift+X** (**Cmd+Shift+X** on macOS).
2. Search for **Bilingual LaTeX Studio** (or paste the exact query `@id:Z-Top-01.bilingual-latex-studio`). Verify publisher **[Z-Top-01](https://marketplace.visualstudio.com/publishers/Z-Top-01)** and extension ID <code>Z-Top-01.bilingual-latex-studio</code>.
3. Click the blue **Install** button in the extension details view.

> **Versions:** At this documentation update, both the published Marketplace extension and GitHub source are v0.4.3. Releases may differ; the official Marketplace page is authoritative. The source build is only for [developers](#development).

<p align="center"><img alt="GitHub source version 0.4.3" src="https://img.shields.io/badge/GitHub_source-v0.4.3-315e9c?style=flat-square" /> <a href="https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio"><img alt="Install from Marketplace" src="https://img.shields.io/badge/Marketplace-install-007ACC?style=flat-square" /></a></p>

[简体中文](README.md) · [Install in VS Code](#install) · [Changelog](CHANGELOG.md) · [Migration](MIGRATION.md) · [Privacy](PRIVACY.md)

**A bilingual Chinese–English academic LaTeX workspace in VS Code (v0.4.3).** Start from either Chinese or English TeX, choose the translation direction, and read, revise and inspect your manuscript without creating a disconnected second source. The original TeX remains authoritative; explicit, validated patches are reviewed before writeback.

<p align="center"><img src="public-assets/research-demo.png" alt="Side-by-side bilingual reading and section outline" width="100%" /></p>
<p align="center"><sub>Actual v0.2.1 Webview rendered with synthetic manuscript content and a mock host bridge; no real manuscript or API credentials.</sub></p>

> **Privacy and fees:** Mock makes no model calls by default. After explicit consent to your chosen endpoint, opening/saving manuscripts and processing visible cache misses can automatically send required text/context; explicit retranslation, revision and polishing also send requests. Glossary/style rules may be included and the API key is used for authentication. Prose is not anonymized. Recipient, jurisdiction, retention and fees depend on the selected provider. No publisher telemetry or manuscript/credential collection. Local translation memory persists without automatic eviction; there is no in-app bulk delete. Optional PDF previews/export invoke local Poppler or supported browsers. See [Privacy](PRIVACY.md).

## Parsing and recovery in 0.3.0

Drafts without verifiable target mappings are retained as read-only conflicts. Copy the retained content and check the authoritative source before discarding and re-entering the edit. Existing translation memory is preserved.

Previously author-approved translations are restored directly only when their source-map identity and ordered protected markers can be verified. The original historical record is retained; Studio first reuses verified local memory and otherwise waits for an explicit paragraph-level retranslation.

The local parser recognizes common formatting wrappers, link text, quotation environments and simple single-argument formatting macros defined in the same preamble. Unknown environments with plain text can appear as local read-only previews. If the document cannot be paired, Studio shows read-only source passages and pauses translation and write-back until the source is repaired. The extension bundles unified-latex for local argument analysis. Patches use original source ranges.

## Explicit translation direction and edit intent (0.3.2)

Choose English source → Chinese mirror or Chinese source → English mirror per document. Switching direction restores exact local memory only; explicitly synchronize missing passages. The original TeX remains authoritative, and the direction is never auto-selected from detected language.

For a mirror edit choose **save translation only** (local correction; no source edit or reverse model request) or **synchronize source** (review and confirm a source-language proposal). The native source-edit policy can synchronize the other side or preserve it as stale. Independent manual corrections remain local to the verified document and direction; ambiguous old content is retained for copying, never rebound to new protected values.

## Custom macro compatibility workbench (0.3.0)

**0.3.3 simplification:** statically proven macro previews appear inline by default without configuring arity or technical categories. Safe recommendations can be explicitly adopted; local presentation never grants write-back authority. Unprovable dynamic or ambiguous constructs retain the original source and a safe, read-only fallback.

**0.3.4 clean reading:** preamble declarations and layout/citation configuration no longer appear or consume space in any default reading layout. Inspect original commands only with explicit source or diagnostics; meaningful in-body macro previews remain inline.

**0.4.0 smart compatibility:** local rich-text/mixed-math and literal verb rendering first. Optional endpoint-specific consent enables only anonymous bounded structure tokens for otherwise unsupported but locally provable display cases; no raw names, source, parameter or formula values. The model returns enumerated classification; local verification is required, display-only, with persistent decisions and consumed-attempt deduplication. Arbitrary dynamic macros and invalid suggestions remain conservative. Pause or undo without editing source.

**0.4.1 complex macro compatibility:** expanded local static parsing of optional, starred and paired arguments, bounded xparse conditions, custom environment headings, verbatim, inert links, custom table columns, row colors and bounded embedded boxes/diagrams. Arbitrary dynamic TeX is not executed; complex TikZ is only a labeled schematic, and unverified targets remain read-only.

**0.4.2 macro islands and bilingual editing:** verified macro shells, code, references and mathematics remain protected while provable prose parameters and surrounding text become normal translation/edit slots. Current source-proven display takes priority over historical preview rules without deleting saved rules or unrelated memory. Unproven macros remain protected.

**0.4.3 journal metadata and clean reading:** locally proven paired Chinese/English frontmatter is shown once in the appropriate reading language with no redundant model requests. Author/affiliation groups are kept coherent, running marks and declarations stay in source/diagnostics, and meaningful unknown body macros remain accessible. Duplicate previews are suppressed; genuine untranslated or protected content has a concise, on-demand status.

<p align="center"><img src="public-assets/v0.4.3-neutral-zh.png" alt="v0.4.3 clean Chinese journal reading" width="100%" /></p>
<p align="center"><img src="public-assets/v0.4.3-neutral-side.png" alt="v0.4.3 bilingual journal reading" width="100%" /></p>
<p align="center"><sub>Actual v0.4.3 production-candidate rendering in isolated VS Code. Manuscript, authors and institutions are independently synthetic; a local mock was used, with no real API calls.</sub></p>


**0.3.1 refinements:** Chinese revision fields reuse the verified translation for the current argument, with existing user drafts taking precedence. Exact local translations are restored after source changes, undo, redo or reopening; a cache miss does not send a new model request.

Open **Macro compatibility** in the mirror toolbar. Inspect locally identified declaration signatures and suggested previews. Explicitly confirm, edit, disable, or undo project-scoped rules; a changed declaration or signature requires reconfirmation. No arbitrary TeX is executed and preview detection is not an API request.

Safe math templates support up to four explicit arguments and bounded optional defaults; text/style previews may translate selected plain text only on explicit request using the configured consent-gated provider. Layout/structure previews do not remove source. An edit target requires independently proven declaration semantics and exact argument boundaries, a fresh proposal and explicit confirmation. Undefined, dynamic, ambiguous, nonliteral or protected arguments remain read-only. Retained drafts are not rebound automatically.

## Mathematical macro previews (0.3.0)

0.3.0 adds bounded mixed-arity math aliases and recognizes a literal, standalone `\newif` declaration without interpreting conditional branches. Existing text mappings and translation-memory keys remain stable.

Declared, bounded one-argument mathematical aliases (for example `\newcommand{\ve}[1]{\boldsymbol{#1}}`) and explicitly defined operator names are projected for inline and display math. Original LaTeX remains authoritative. Unknown macro names are never guessed or registered as executable definitions.

Open a multi-file project from its main document to use verified main-preamble aliases and safe literal `\input` definitions. Inheritance is display-only; a child-file edit must independently satisfy the existing raw-source validator. Ambiguous or dynamic definitions retain safe fallback.

## Highlights

| Workspace | What you can do |
|---|---|
| Read and navigate | Chinese-only, side-by-side or stacked bilingual layout; search, outline, collapsible sections, private notes, visible-section priority; continuous reading of literal included files |
| Edit and review | Continuous Chinese editing; explicitly edit supported formulas, numbers, units and citations; local validations, review, native Undo, retained drafts; conservative non-overlapping three-way prose merging and exact-base revision recovery |
| Research tools | Local project glossary, on-demand academic polishing, read-only paper-version comparison, syntactic LaTeX diagnostics, heuristic scientific consistency warnings, references and formula occurrence navigation |
| Translation memory | Persistent exact paragraph cache, strictly aligned independent sentence batches, cross-file reuse, bounded concurrency (default 30, configurable 1–100), actual HTTP and returned token statistics, offline cache-only mode, local backup and merge import |
| Figures and export | Local supported images, booktabs and other supported tables, mathematical rendering, bilingual HTML and local-browser PDF export |

<p align="center"><img src="public-assets/workflow.png" alt="Safe local validation and only missing translations are requested" width="98%" /></p>

## Get started after installation

For everyday use, follow the [Marketplace installation instructions](#install). No Git, Node.js or npm is needed. The manifest requires desktop VS Code 1.90 or newer; Windows is the main tested platform.

When switching from a local build, first export memory and disable the old extension; see [Migration](MIGRATION.md). Do not enable both IDs together.

Open your own `.tex` file (or download [the standalone synthetic demo](examples/bilingual-demo.tex)) and click the native **A/中** toolbar button. Mock mode is an offline capability demonstration, not real translation. Right-click the mirror tab and choose **Move into New Window** for a separate reading window.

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

- Save updated source TeX to synchronize only changed or missing translations; exact existing cache entries remain valid across provider/model changes. Independently aligned sentences are reused when safely possible. Right-click a selected paragraph to explicitly retranslate it.
- Edit Chinese prose and supported protected atoms inline, end editing, inspect English before/after, and confirm. Save the English buffer in VS Code. Native Undo remains available.
- Open the main TeX project for continuous reading; non-current files are read-only until switched to that source file. Navigate, compare versions, manage local notes/terms, check data/LaTeX and run selected polishing from the tools sidebar.
- Activate Studio offline mode to reuse verified saved translations without new API requests. Use the tools sidebar to view actual usage, export/import translation memory, or export a local bilingual HTML/PDF.

## Limitations

This is a conservative editor, not a general TeX compiler or a scientific fact checker. Unsupported macros, accessibility wrappers, dynamic TikZ and ambiguous protected structures remain read-only or reveal exact source. Three-way merging is limited to verified non-overlapping prose; revision restoration requires the exact post-edit document state. Statistical diagnostics are risk hints, not correctness proofs. Formula indexing is textual, not algebraic reasoning. Exports retain escaped source for complex formulas and may omit unsupported graphics; no arbitrary TeX executes. Cross-platform, provider-specific, physical dual-monitor/IME behavior and the native history-confirmation dialog are not exhaustively tested.

## Development

**Only for developers who want to modify or build the source.** Ordinary Marketplace users do not need these steps.

Requirements: Node.js 22.13+ and npm. Poppler is optional for local PDF-image previews; Edge/Chrome/Chromium is needed for local PDF export.

```bash
git clone https://github.com/Z-Top-01/Bilingual-LaTeX-Studio.git
cd Bilingual-LaTeX-Studio
npm ci
npm run check
npm run build
npm run package
```

Install the locally built VSIX via **Extensions: Install from VSIX...** or:

```bash
code --install-extension releases/bilingual-latex-studio-0.4.3.vsix
```

The independent build uses pinned official MathJax resources, not the PaperMirror VSIX import. See [Third-party notices](THIRD_PARTY_NOTICES.md).

Local tests:

<pre><code>npm run check
npx playwright install chromium
npm test</code></pre>

The previous 0.2.0 development release passed 183 core tests (including the opt-in local PDF smoke test), 29 browser/compatibility tests, and 51 actual isolated Windows VS Code integration cases. These use synthetic data, Mock or loopback services. See [CONTRIBUTING.md](CONTRIBUTING.md) for reproduction and specific suites.

Bug reports are welcome with a minimal synthetic reproducer and your VS Code version. **Never post real manuscripts, keys, personal paths or private translation memory in issues or logs.**

Studio-authored code is [MIT](LICENSE). Thanks to [PaperMirror](https://github.com/yangkaixin233/PaperMirror) for inspiring early workflows and to MathJax contributors. v0.2.1 excludes the former PaperMirror compatibility runtime and assets. See [third-party notices](THIRD_PARTY_NOTICES.md) and [Support](SUPPORT.md).
