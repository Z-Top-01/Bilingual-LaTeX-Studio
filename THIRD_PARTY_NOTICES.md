# Third-party sources and license scope

Bilingual LaTeX Studio is an independently developed bilingual editing and safety layer, with a local **PaperMirror compatibility baseline**. The Studio-authored code is offered under [MIT](LICENSE). Original third-party material is governed by its own license, not relicensed by this repository.

## Pinned local import (not distributed in this Git repository)

- Upstream: [PaperMirror v1.0.3](https://github.com/yangkaixin233/PaperMirror/releases/tag/v1.0.3), publisher `papermirror`.
- Official asset: [`papermirror-vscode-1.0.3.vsix`](https://github.com/yangkaixin233/PaperMirror/releases/download/v1.0.3/papermirror-vscode-1.0.3.vsix) (19,956,758 bytes).
- SHA-256: `f4ddc15ef7d4d10ef2f8085bc4c25cb388c452a3e918212005ba477ebd456a1e`.
- Original JavaScript bundle SHA-256: `e3c5107aee484d857ba3a505f6178e3bfbd21bcb1be1827ac421fd974dbd1d89`.
- Upstream MIT copyright: **Copyright (c) 2026 PaperMirror contributors**, reproduced without alteration in [legacy/LICENSE.md](legacy/LICENSE.md).

`npm run legacy:import -- <path-to-verified-vsix>` checks the exact official asset hash, extracts the original runtime resources and reconstructs the publisher's readable bundled JavaScript regions. This does not recover unpublished TypeScript or claim ownership of the original implementation. The Legacy preview's namespace is isolated by the separate deterministic build script. Imported and generated files, bundled dependencies, fonts and VSIX files are deliberately ignored by Git.

The upstream release declares MathJax 4.1.2 and @mathjax/mathjax-newcm-font 4.1.2 under Apache-2.0, and bundles an Undici dependency declared as `^6.28.0` under MIT. The repository retains reference license texts under [legacy/licenses/](legacy/licenses/). Underlying NewComputerModern fonts have multiple upstream license/exception terms; the precise source version of each transformed glyph, resolved bundled dependency version, and all downstream notices are not fully established by the release. Those notices are retained for attribution, **not** an assertion that every third-party binary can be redistributed without further checks. The local import procedure avoids rehosting those bundled resources in this source repository. Before distributing a built VSIX or vendoring the imported runtime, complete the applicable third-party dependency, font and notice review.

The official journal template used in optional local integration tests is not distributed by this project. Synthetic demos and fixtures are included for reproducible testing; never place real manuscripts or private service credentials in public fixtures.
