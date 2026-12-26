import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { parseSource } from '../src/core/sourcemap';
import { figureView,graphicsContext,literalGraphicPath } from '../src/core/figures';
import { FigureAssetResolver } from '../src/host/figureAssets';

const fixture=path.resolve('tests','fixtures','visual');
const source=path.join(fixture,'visual.tex');

test('complete figure floats and raw captions, subfigure sizing, PDF page, and graphicspath are recognized',async()=>{
  const text=await fs.readFile(source,'utf8');const blocks=parseSource(text,source);
  assert.equal(blocks.filter(b=>b.editable).length,0,'visual-only document must not invoke prose translation');
  const figures=blocks.filter(b=>b.kind==='figure').map(figureView);
  assert.equal(figures.length,5);
  assert.equal(figures[0].caption,'Raw figure caption, never translate automatically.');
  assert.equal(figures[0].graphics[0].filename,'plot');assert.equal(figures[0].graphics[0].width,40);
  assert.equal(figures[0].graphics[1].angle,15);assert.ok(figures[0].graphics[1].heightPx!>40);
  assert.equal(figures[1].graphics[0].width,45);assert.equal(figures[1].graphics[0].caption,'Left source caption.');
  assert.equal(figures[1].graphics[1].page,2);assert.equal(figures[1].graphics[1].caption,'Right source caption.');
  assert.match(figures[2].reason??'',/TikZ/);assert.equal(figures[4].graphics[1].filename,'');
  assert.deepEqual(graphicsContext(text).directories,['assets/']);
});

test('literal options and safe raw-caption parsing support nested subfloat without external URL resolution',()=>{
  const text=String.raw`\DeclareGraphicsExtensions{.svg,.png}
\graphicspath{{figs/}{images/}}
\begin{figure}
% \includegraphics{comment.pdf}
\subfloat[Left panel]{\includegraphics[width=.35\textwidth,trim=2mm 4mm 2mm 4mm,clip,angle=-10]{diagram.svg}}
\caption{Combined result $x$}
\end{figure}`;
  const b=parseSource(text,'synthetic.tex').find(x=>x.kind==='figure');assert.ok(b);
  const f=figureView(b!);assert.equal(f.graphics.length,1);const g=f.graphics[0];
  assert.equal(g.caption,'Left panel');assert.equal(g.width,35);assert.equal(g.angle,-10);assert.equal(g.clip,true);assert.ok(g.trim?.top!>11);
  assert.deepEqual(graphicsContext(text).extensions.slice(0,2),['.svg','.png']);
  assert.equal(literalGraphicPath('https://example.invalid/remote.svg'),undefined);assert.equal(literalGraphicPath(String.raw`\macro/file.pdf`),undefined);
});

test('centered standalone image, embedded drawing and unsupported known table remain visual and untranslated',()=>{
  const doc=String.raw`\begin{document}
\begin{center}
\includegraphics[width=0.6\linewidth]{plot.png}
\end{center}
\begin{picture}(100,100)\put(2,3){vector}\end{picture}
\begin{tblr}{cc} A & B \\ \end{tblr}
\end{document}`;
  const blocks=parseSource(doc,'synthetic.tex');assert.equal(blocks.filter(b=>b.editable).length,0);
  const figures=blocks.filter(b=>b.kind==='figure').map(figureView);
  assert.equal(figures.length,2);assert.equal(figures[0].graphics[0].filename,'plot.png');assert.match(figures[1].reason??'',/TikZ\/PGF/);
  assert.equal(blocks.filter(b=>b.kind==='table').length,1);
});

test('real local PNG, JPEG, SVG and PDF page raster resolve to private derived files; original assets not modified',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-asset-test-'));
  const assets=new FigureAssetResolver(dir),text=await fs.readFile(source,'utf8'),ctx=graphicsContext(text);
  const figures=parseSource(text,source).filter(b=>b.kind==='figure').map(figureView);
  const specs=figures.slice(0,2).flatMap(f=>f.graphics),before=await Promise.all(['plot.png','photo.jpg','vector.svg','chart.pdf'].map(n=>fs.readFile(path.join(fixture,'assets',n))));
  try{
    const results=await Promise.all(specs.map(g=>assets.resolve(g,source,[fixture],ctx)));
    assert.equal(results.length,4);
    for(let i=0;i<3;i++){const r=results[i];assert.ok(r.assetPath,r.reason);assert.equal(path.dirname(r.assetPath!),assets.directory);assert.ok((await fs.stat(r.assetPath!)).size>100);}
    assert.equal(results[0].width,40);assert.equal(results[1].angle,15);
    const pdf=results[3];assert.equal(pdf.page,2);if(pdf.assetPath){assert.equal(path.extname(pdf.assetPath),'.png');assert.deepEqual((await fs.readFile(pdf.assetPath)).subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));}else assert.match(pdf.reason??'',/PDF.*Poppler/);
    for(const [i,n] of ['plot.png','photo.jpg','vector.svg','chart.pdf'].entries())assert.deepEqual(await fs.readFile(path.join(fixture,'assets',n)),before[i]);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('local asset policy rejects external/unsafe paths and active or externally linked SVG',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-asset-security-')),root=path.join(dir,'paper'),cache=path.join(dir,'private');
  await fs.mkdir(root);await fs.mkdir(cache);await fs.copyFile(path.join(fixture,'assets','plot.png'),path.join(dir,'outside.png'));
  await fs.writeFile(path.join(root,'bad.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  await fs.writeFile(path.join(root,'external.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.invalid/p.png"/></svg>');
  await fs.writeFile(path.join(root,'fake.png'),'not a png');
  const resolver=new FigureAssetResolver(cache);
  const make=(filename:string)=>({id:'x',filename,page:1,clip:false});
  try{for(const n of ['../outside.png','https://example.invalid/p.png','bad.svg','external.svg','fake.png','']){
    const r=await resolver.resolve(make(n),path.join(root,'main.tex'),[root],{directories:[],extensions:['.png','.svg']});assert.equal(r.assetPath,undefined,n);assert.ok(r.reason,n);
  }}finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('figure captions and option comments never escape local graphic projection; literal percent survives',()=>{
 const text=String.raw`\graphicspath{{assets/}% HIDE_PATH
}
\begin{figure}
% \includegraphics{HIDE_FILE.pdf}
\begin{subfigure}{.5\linewidth}
\includegraphics[width=.8\linewidth,% HIDE_OPTION
 angle=15]{plot.png}
\caption{Gain 75\% % HIDE_SUBCAPTION
 on synthetic data}
\end{subfigure}
\caption{Combined claim % HIDE_CAPTION
 $x$}
\end{figure}`;
 const b=parseSource(text,'synthetic.tex').find(x=>x.kind==='figure');assert.ok(b);
 const f=figureView(b!);assert.equal(f.graphics.length,1);
 assert.equal(f.graphics[0].filename,'plot.png');assert.equal(f.graphics[0].angle,15);
 assert.match(f.graphics[0].caption??'',/75\\%/);assert.doesNotMatch(JSON.stringify(f),/HIDE_/);
 assert.deepEqual(graphicsContext(text).directories,['assets/']);
});
test('extensionless journal assets resolve local project graphicspath, quoted names and dotted stems before template fallback',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-journal-figs-'));
  const root=path.join(dir,'project'),sub=path.join(root,'sections'),images=path.join(root,'fig assets'),cache=path.join(dir,'cache');
  await fs.mkdir(sub,{recursive:true});await fs.mkdir(images,{recursive:true});await fs.mkdir(cache);
  for(const n of ['chart.v1.png','chart space.png','example-image-a.png'])await fs.copyFile(path.join(fixture,'assets','plot.png'),path.join(images,n));
  const text='\\graphicspath{{fig assets/}}';
  const ctx=graphicsContext(text),resolver=new FigureAssetResolver(cache);
  const make=(filename:string)=>({id:'x',filename,page:1,clip:false});
  try{
    for(const n of ['chart.v1','"chart space"','example-image-a']){
      const r=await resolver.resolve(make(n),path.join(sub,'paper.tex'),[root],ctx);
      assert.ok(r.assetPath,r.reason);assert.equal(r.origin,'project');assert.equal(r.placeholder,undefined);
      assert.equal(path.extname(r.assetPath!),'.png');
    }
    const missing=await resolver.resolve(make('figure-does-not-exist'),path.join(sub,'paper.tex'),[root],ctx);
    assert.equal(missing.reasonCode,'missing');assert.match(missing.reason??'',/未找到/);
    const unsafe=await resolver.resolve(make('../../outside.png'),path.join(sub,'paper.tex'),[root],ctx);
    assert.equal(unsafe.reasonCode,'unsafe');
    const unsupported=await resolver.resolve(make('foo.eps'),path.join(sub,'paper.tex'),[root],ctx);
    assert.equal(unsupported.reasonCode,'unsupported');
    const externalTemplate=await resolver.resolve(make('../example-image-a.pdf'),path.join(root,'paper.tex'),[root],graphicsContext(''));
    assert.notEqual(externalTemplate.origin,'texlive-template');assert.equal(externalTemplate.reasonCode,'unsafe');
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('trusted installed TeX Live mwe placeholder resolves actual local PNG and PDF (when installed)',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-mwe-fixture-'));
  const root=path.join(dir,'project'),cache=path.join(dir,'private');
  await fs.mkdir(root);await fs.mkdir(cache);
  const resolver=new FigureAssetResolver(cache),ctx=graphicsContext('');
  const make=(filename:string)=>({id:'x',filename,page:1,clip:false});
  try{
    const png=await resolver.resolve(make('example-image-a.png'),path.join(root,'template.tex'),[root],ctx);
    if(png.reasonCode==='missing'){t.skip('No trusted installed TeX Live mwe fixture detected');return;}
    assert.ok(png.assetPath,png.reason);assert.equal(png.origin,'texlive-template');assert.equal(png.placeholder,true);
    assert.equal(png.widthPx,360);
    assert.equal(path.dirname(png.assetPath!),resolver.directory);
    assert.deepEqual((await fs.readFile(png.assetPath!)).subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));
    const pdf=await resolver.resolve(make('example-image-a'),path.join(root,'template.tex'),[root],ctx);
    assert.equal(pdf.origin,'texlive-template');assert.equal(pdf.placeholder,true);
    if(pdf.assetPath)assert.deepEqual((await fs.readFile(pdf.assetPath)).subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));
    else assert.equal(pdf.reasonCode,'render-failed','trusted resource found; only renderer unavailable');
    const explicit=await resolver.resolve({...make('example-image-a.png'),width:42},path.join(root,'template.tex'),[root],ctx);
    assert.equal(explicit.width,42);assert.equal(explicit.widthPx,undefined);
    const other=await resolver.resolve(make('not-an-example-fixture'),path.join(root,'template.tex'),[root],ctx);
    assert.equal(other.reasonCode,'missing');assert.equal(other.origin,undefined);
    const subpath=await resolver.resolve(make('sub/example-image-a.png'),path.join(root,'template.tex'),[root],ctx);
    assert.equal(subpath.reasonCode,'missing');assert.equal(subpath.origin,undefined);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('literal code cannot declare graphicspath or sneak in a figure resource',()=>{
  const text=['\\verb|\\graphicspath{{wrong/}}|','\\lstinline|\\graphicspath{{also-wrong/}}|','\\graphicspath{{real/}}',
    '\\begin{figure}','\\verb|\\includegraphics{not-an-image}|','\\lstinline|\\includegraphics{ignored}|','\\includegraphics{actual}','\\end{figure}'].join('\n');
  assert.deepEqual(graphicsContext(text).directories,['real/']);
  const b=parseSource(text,'synthetic.tex').find(b=>b.kind==='figure');
  assert.ok(b);
  assert.deepEqual(figureView(b!).graphics.map(g=>g.filename),['actual']);
});
