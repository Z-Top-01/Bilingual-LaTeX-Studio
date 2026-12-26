# Reproducing the development build

## Requirements

- Node.js **22.13.0 or newer** (Node.js 24 also supported) and npm.
- A publisher-provided PaperMirror v1.0.3 VSIX, obtained independently. The import command verifies the exact expected SHA-256 before importing Legacy resources. The repository does not download or redistribute those assets automatically.

From a clean clone:

```sh
npm ci
npm run legacy:import -- /path/to/papermirror-v1.0.3.vsix
npm run check
npm run build
```

`npm run build` regenerates `package.json` from `scripts/base-manifest.json` and the imported Legacy contributions. It fails explicitly if required imported files are missing. When modifying package metadata, update the base manifest and lockfile, not only the generated manifest.

## Tests

```sh
npx playwright install chromium
npm test
```

The test command first builds the imported Legacy components, then runs synthetic unit, baseline, and browser suites. Browser tests use the pinned Playwright package and its installed Chromium when available; on Windows an installed Edge is also recognized. Set `BLS_CHROMIUM_PATH` to a compatible browser executable to override detection. Missing browsers produce explicitly marked skips; install Chromium to run the complete suite. On Linux, use `npx playwright install --with-deps chromium` if required OS packages are missing.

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

## Public documentation screenshots

After importing the pinned baseline and installing Playwright/Chromium, run `node scripts/create-public-screenshots.cjs` to reproduce the README interface screenshots from isolated synthetic fixtures (editor, visuals, API settings, side-by-side research workspace and stacked research tools). The screenshot script uses the actual local Webview assets and a mocked message bridge; it makes no real translation requests and does not open a manuscript or personal VS Code profile. Please keep this privacy boundary for future screenshots.
