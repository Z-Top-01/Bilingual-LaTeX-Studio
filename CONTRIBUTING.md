# Reproducing the development build

## Requirements

- Node.js **22.13.0 or newer** (Node.js 24 also supported) and npm.
- Desktop VS Code. Pinned official MathJax dependencies are verified by the build; no PaperMirror VSIX needed.

From a clean clone:

```sh
npm ci
npm run check
npm run build
```

`npm run build` verifies the pinned math resources, matching base/package manifests, and the identity, version, and lock integrity metadata for every npm package actually bundled. Use `npm ci` to verify downloaded registry archive integrity; the build checks the installed package identities against that lock, not the original tarballs. A junction for the entire project `node_modules` tree is supported for read-only audit snapshots, but nested redirects or external imports are rejected rather than silently omitting the lock check. Production artifacts must use relative module labels, not machine-local dependency paths. When modifying package metadata, update the base manifest and lockfile as needed.

## Tests

```sh
npx playwright install chromium
npm test
```

The test command builds Studio and runs synthetic unit, Marketplace build, and browser suites. Browser tests use the pinned Playwright package and its installed Chromium when available; on Windows an installed Edge is also recognized. Set `BLS_CHROMIUM_PATH` to a compatible browser executable to override detection. Missing browsers produce explicitly marked skips; install Chromium to run the complete suite. On Linux, use `npx playwright install --with-deps chromium` if required OS packages are missing.

## Optional desktop integration

The desktop tests use a separate temporary VS Code profile and local deterministic mock/loopback services, not a real API account. The Windows integration launcher accepts `BLS_CODE_EXE` for the installed VS Code executable. Run `npm run build` before development-host tests, or set `BLS_TEST_VSIX` to an explicitly built package for installed-extension tests. Some optional suites require TeX Live and Poppler for compilation or PDF rasterization. For example, in PowerShell:

```powershell
$env:BLS_CODE_EXE = 'C:\Program Files\Microsoft VS Code\Code.exe'
$env:BLS_TEST_VSIX = 'C:\path\to\bilingual-latex-studio.vsix'
$env:BLS_MIXED_ONLY = '1'
npm run test:integration
```

Omit `BLS_MIXED_ONLY` for the default integration suite. The private manuscript compatibility suite is not part of public source or tests. Never put real manuscript files, API credentials, or personal VS Code state in test fixtures or published reports.

The optional journal compatibility suite uses synthetic publisher-class fixtures. To run it, install the required TeX Live classes (`elsarticle`, `IEEEtran`, `acmart`, `llncs`) and use `BLS_JOURNAL_ONLY=1` with `BLS_TEST_VSIX`. The publisher-supplied example is not redistributed. If `kpsewhich elsarticle-template-num.tex` cannot find it, the official-only case is explicitly skipped while the synthetic cases still run. To include the official-only case, set `BLS_OFFICIAL_ELSARTICLE_TEMPLATE` to your own local `elsarticle-template-num.tex` template (not a manuscript).

```powershell
$env:BLS_JOURNAL_ONLY = '1'
$env:BLS_OFFICIAL_ELSARTICLE_TEMPLATE = 'C:\path\to\elsarticle-template-num.tex' # optional
npm run test:integration
```

The complete synthetic research-workspace integration suite (v0.2.0) can be selected with BLS_RESEARCH_ONLY=1 and BLS_TEST_VSIX. It tests the real isolated extension host, including sentence reuse, selected-only translation, explicit rich edits, cache import/export, offline mode, project navigation and local-loopback usage statistics. The native history-confirmation modal remains an opt-in manual-oriented check; do not treat it as covered by the default suite.

To include the opt-in installed-browser PDF smoke test in the core suite, set STUDIO_PDF_SMOKE=1 before running npm test. The test requires a supported local browser and produces only synthetic documents.

## Template and translation protocol compatibility regression

The synthetic Wiley-like fixture covers locally grouped layout declarations, indentation, grouped figures and proofs, theorem-like content, and static math aliases without requiring a publisher class file or any private manuscript. Use BLS_WILEY_ONLY=1 with the isolated TEST-ONLY VSIX to run these end-to-end rendering and edit checks. Use BLS_REGIONS_ONLY=1 for the bounded typed-anchor region protocol tests against a loopback mock HTTP service. Use BLS_SEGMENT_RECOVERY_ONLY=1 for the previous segmented-response validation regressions. Run these suites before releasing parser, formula-rendering or protocol changes. They do not contact a real translation provider.

## Cross-version restoration regression

Build the isolated TEST-ONLY candidate with `npm run package:test`. Run `npm run test:upgrade -- <older-TEST-ONLY.vsix> <candidate-TEST-ONLY.vsix>` to exercise real isolated VS Code restart and draft/history restoration across parser versions. It uses synthetic documents, a local test service, separate user-data and extensions directories, and never uses your daily credentials or manuscript. Retain both stable older and candidate test packages; this is distinct from the formal release workflow.

## Mathematical macro compatibility regression

Use `BLS_MATH_MACROS_ONLY=1` with the isolated TEST-ONLY VSIX and `npm run test:integration`. The synthetic fixture uses neutral mathematical identifiers, local preamble aliases and explicit project inheritance. It inspects actual formula previews, editable raw LaTeX, source/translation-memory preservation, and unsupported-macro fallback. No real manuscript or translation credential is used.

## Public documentation screenshots

After installing dependencies and Playwright/Chromium, run `node scripts/create-public-screenshots.cjs` to reproduce the README interface screenshots from isolated synthetic fixtures (editor, visuals, API settings, side-by-side research workspace and stacked research tools). The screenshot script uses the actual local Webview assets and a mocked message bridge; it makes no real translation requests and does not open a manuscript or personal VS Code profile. Please keep this privacy boundary for future screenshots.

## Formal release packaging and local synchronization

Bump the version in both package manifests and the lockfile before building a new release. Run `npm run check`, the appropriate regression tests, then `npm run package`. The formal packaging script derives the exact stable release filename from the manifest, validates the production identity and contents, and records its SHA-256. It refuses to replace an existing version and does not publish to any service. The distinct `npm run package:test` workflow never syncs test packages.

For a machine with a dedicated upload/staging folder, create a **local, untracked** `release-sync.local.json` in the project root. Use your own absolute destination directory (which must already exist):

```json
{
  "destination": "C:/path/to/marketplace/releases"
}
```

The formal packaging command automatically copies the validated release to that directory, preserving the exact filename, checking its SHA-256, and refusing to overwrite any different existing file. With no local config, packaging stays in the project release directory. The local config is excluded from both Git and VSIX packages. Do not route LOCAL or TEST-ONLY packages to an upload folder.

For an already audited formal release, run `npm run release:sync -- --sha256 <audited-sha256>` (or use the receipt recorded by the packaging script). This synchronizes without rebuilding, changing the version, uploading, or touching any existing file of different content. Select only the stable, verified VSIX in the Marketplace uploader; refresh its file dialog if it was already open.

Use `BLS_MATH_CONDITIONAL_ONLY=1` with the isolated TEST-ONLY VSIX to additionally exercise mixed-arity aliases and the distinction between a standalone `\newif` declaration and an actual conditional definition. Fixtures are neutral synthetic documents.

For the general macro workbench and exact argument writeback, run `BLS_MACRO_WORKBENCH_ONLY=1` using the isolated TEST-ONLY VSIX. Fixtures contain generic synthetic documents only; tests must use Mock or isolated local simulated providers.
