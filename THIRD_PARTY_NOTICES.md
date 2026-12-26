# Third-party notices / 第三方授权声明

This release contains independently authored Studio code under [MIT](LICENSE), the original project logo and synthetic demonstration assets, plus a small independently sourced mathematical-rendering distribution. Third-party materials remain under their own licenses; the root MIT license does not relicense them.

## Redistributed mathematical rendering assets

The following files are copied unchanged into `media/vendor/` from the official npm release archives. The build verifies the exact SHA-256 bytes and inventory with `node scripts/vendor-mathjax.cjs --verify`. Normal builds need no asset download.

| Upstream | Pinned version | Distributed files | License |
| --- | --- | --- | --- |
| [MathJax](https://www.npmjs.com/package/mathjax/v/4.1.2) | 4.1.2 | `tex-svg-nofont.js`, `input/tex/extensions/color.js`, `input/tex/extensions/boldsymbol.js`, original `package.json`, `LICENSE` | Apache License 2.0 |
| [MathJax TeX font](https://www.npmjs.com/package/@mathjax/mathjax-tex-font/v/4.1.2) | 4.1.2 | `svg.js`, original `package.json`; additional OFL text and font notices | Apache License 2.0 for JS; SIL Open Font License 1.1 for the underlying TeX glyph shapes |

Official distribution archives and SHA-512 integrities:

- [mathjax-4.1.2.tgz](https://registry.npmjs.org/mathjax/-/mathjax-4.1.2.tgz): `sha512-EQDS8xBpVg179BXoLeZ9JlwUFftOC5qylw20UlAMDhrTuooENigOocY79aNkkFSyvj/AST/89ZAo12+r5bPI4w==`.
- [mathjax-tex-font-4.1.2.tgz](https://registry.npmjs.org/@mathjax/mathjax-tex-font/-/mathjax-tex-font-4.1.2.tgz): `sha512-rcwIGf9OEJoC1E3SAATvcWAhYadDqsdqpTYjeTA8zfFWHsue386qgV4o7WAM9ZVOgGBrNC2Wy+tCr/Yw1Nz3jw==`.

- Full [Apache-2.0 license](media/vendor/mathjax/LICENSE) applies to the MathJax JavaScript packages. Official releases are not obfuscated by this project; their distribution component files are copied byte-for-byte.
- [OFL 1.1](media/vendor/mathjax-tex-font/OFL-1.1.txt) and [font copyright / Reserved Font Name notices](media/vendor/mathjax-tex-font/FONT-NOTICES.txt) accompany the MathJax TeX glyphs. The supplementary notices preserve the historical font name records from the official MathJax 3.2.2 distribution (the old WOFF font files are not included). See the [MathJax maintainer clarification](https://github.com/mathjax/MathJax/issues/1856) and [MathJax font documentation](https://docs.mathjax.org/en/stable/output/fonts.html).
- No New Computer Modern font, imported PaperMirror component, or separately distributed legacy Undici bundle is included. There are no runtime npm dependencies other than the pinned, audited math components; build and testing tools are not packaged.

Contributors can explicitly reproduce the two official assets using `node scripts/vendor-mathjax.cjs --refresh`, which checks both archive integrity and the exact expected file digests. The checked-in full licenses and notices are retained. The rest of the build uses the pinned `package-lock.json`.

## Historical compatibility and acknowledgments

[PaperMirror](https://github.com/yangkaixin233/PaperMirror) inspired the early bilingual reading workflow. The separate local legacy baseline used by versions through v0.2.0 is no longer imported, bundled or activated in the Marketplace edition. The historical source tags and corresponding [original MIT notice](https://github.com/Z-Top-01/Bilingual-LaTeX-Studio/blob/v0.2.0/legacy/LICENSE.md) remain available. Studio does not claim authorship of upstream third-party code. The original logo is the Studio project's own brand, not Microsoft's or PaperMirror's.

The optional publisher-specific journal template examples are not redistributed; all packaged demo manuscripts, graphs and screenshots are synthetic. Optional external Poppler and desktop browser executables are not bundled and retain their separate licenses.
