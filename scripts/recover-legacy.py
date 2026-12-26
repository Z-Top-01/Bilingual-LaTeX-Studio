"""Reconstruct readable PaperMirror v1.0.3 JavaScript regions, not original TypeScript.

Run with the publisher's VSIX path. All outputs are confined to legacy/.
Subsequent rebuilds need only scripts/recover-legacy-build.cjs and legacy/recovered/.
"""
from __future__ import annotations
import hashlib, json, re, sys, zipfile
from pathlib import Path, PurePosixPath
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "legacy"
DIGEST = "f4ddc15ef7d4d10ef2f8085bc4c25cb388c452a3e918212005ba477ebd456a1e"
VSIX = Path(sys.argv[1]) if len(sys.argv) == 2 else None
def put(path, data):
    path = OUT / path
    if not path.resolve().is_relative_to(OUT.resolve()):
        raise ValueError(f"Unsafe output: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
def sha(data):
    return hashlib.sha256(data).hexdigest()
if not VSIX or not VSIX.is_file():
    raise SystemExit("Usage: python scripts/recover-legacy.py <publisher-v1.0.3.vsix>")
if sha(VSIX.read_bytes()) != DIGEST:
    raise SystemExit("Expected verified publisher v1.0.3 VSIX (SHA256 mismatch).")
with zipfile.ZipFile(VSIX) as z:
    original = z.read("extension/dist/extension.js")
    src = original.decode("utf-8")
    lines = src.splitlines(keepends=True)
    api_start = next(i for i,line in enumerate(lines) if line.startswith("// src/extension.ts"))
    vendor_start = next(i for i,line in enumerate(lines) if line.startswith("// ../../node_modules/undici/"))
    starts = [0] + [i for i,line in enumerate(lines[:vendor_start]) if line.startswith("// ../core/dist/")]
    starts += [vendor_start] + [i for i,line in enumerate(lines[api_start:],api_start) if line.startswith("// src/")]
    starts += [len(lines)]
    assert starts == sorted(set(starts))
    fragments=[]
    core_fragments=[]
    for j,(a,b) in enumerate(zip(starts,starts[1:])):
        if a==0:
            path="recovered/core/00-runtime.cjs"
        elif a<vendor_start:
            path=f"recovered/core/{j:02d}-{PurePosixPath(lines[a].strip()[3:]).name}.cjs"
        elif a==vendor_start:
            path="recovered/vendor/undici-bundled.cjs"
        else:
            path=f"recovered/host/{j:02d}-{PurePosixPath(lines[a].strip()[3:]).name}.cjs"
        chunk=''.join(lines[a:b]).encode('utf-8')
        put(path,chunk)
        fragments.append({"path":path,"startLine":a+1,"endLine":b,"sha256":sha(chunk),"bytes":len(chunk)})
        if a<vendor_start: core_fragments.append(path)
    for name in z.namelist():
        if not name.startswith("extension/media/") or name.endswith("/"): continue
        p = PurePosixPath(name).relative_to("extension")
        if ".." in p.parts or p.is_absolute() or any(":" in v for v in p.parts): raise ValueError(name)
        raw=z.read(name)
        if len(p.parts)==2 and p.suffix==".js":
            put("recovered/"+p.as_posix(),raw)
        else:
            put(p.as_posix(),raw)
    for n in ["LICENSE.md","readme.md","changelog.md","package.json"]:
        put("provenance/upstream-"+n,z.read("extension/"+n))
    put("LICENSE.md",z.read("extension/LICENSE.md"))
    put("recovered/manifest.json",json.dumps({
        "upstream":"PaperMirror v1.0.3","assetSha256":DIGEST,"bundleSha256":sha(original),
        "fragments":fragments,"coreFragments":core_fragments,
        "note":"Recovered author bundle portions with original lexical scope. Build concatenates in exact order; not author TypeScript sources."
    },ensure_ascii=False,indent=2).encode("utf-8"))
print(f"Extracted {len(fragments)} readable regions and {len(core_fragments)} core regions. Run node scripts/recover-legacy-build.cjs")
