const fs=require('node:fs');
const path=require('node:path');
const esbuild=require('esbuild');
const root=path.resolve(__dirname,'..');
// The legacy preview and locally bundled MathJax are part of the supported build.
// Never silently produce a partly-working package when source/assets are absent.
const requiredLegacy=[
 'legacy/recovered/manifest.json','legacy/provenance/upstream-package.json',
 'legacy/media/icon.png','legacy/media/styles.css','legacy/media/settings.css',
 'legacy/media/vendor/mathjax/tex-svg-nofont.js','legacy/media/vendor/mathjax/package.json',
 'legacy/media/vendor/mathjax-newcm-font/package.json','legacy/media/vendor/mathjax-newcm-font/tex-mml-svg-mathjax-newcm.js'
];
for(const rel of requiredLegacy){if(!fs.existsSync(path.join(root,rel)))throw Error('Missing required legacy source/asset: '+rel+' (run npm run legacy:import -- <verified PaperMirror v1.0.3 VSIX>)');}
require('node:child_process').execFileSync(process.execPath,[path.join(__dirname,'recover-legacy-build.cjs')],{stdio:'inherit'});
for(const rel of ['legacy/dist/extension.js','legacy/core/index.cjs','legacy/contributions.json','legacy/media/main.js','legacy/media/settings.js']){if(!fs.existsSync(path.join(root,rel)))throw Error('Legacy rebuild did not produce '+rel);}
const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'base-manifest.json'),'utf8').replace(/^\uFEFF/,''));
const legacyPath=path.join(root,'legacy','contributions.json');
if(fs.existsSync(legacyPath)){
  const legacy=JSON.parse(fs.readFileSync(legacyPath,'utf8').replace(/^\uFEFF/,''));
  manifest.activationEvents=[...new Set([...manifest.activationEvents,...(legacy.activationEvents||[])])];
  for(const [k,v] of Object.entries(legacy.contributes||{})){
    const current=manifest.contributes[k];
    if(Array.isArray(v)||Array.isArray(current)||k==='configuration'){
      manifest.contributes[k]=[...(Array.isArray(current)?current:current?[current]:[]),...(Array.isArray(v)?v:[v])];
    } else if(k==='menus'&&v&&typeof v==='object'){
      const merged={...(current||{})};
      for(const [location,items] of Object.entries(v))merged[location]=[...(merged[location]||[]),...items];
      manifest.contributes[k]=merged;
    } else if(v&&typeof v==='object'){
      manifest.contributes[k]={...(current||{}),...v};
    } else if(current===undefined) manifest.contributes[k]=v;
  }
}
fs.writeFileSync(path.join(root,'package.json'),JSON.stringify(manifest,null,2)+'\n');
fs.mkdirSync(path.join(root,'dist'),{recursive:true});
esbuild.buildSync({entryPoints:[path.join(root,'src','extension.ts')],outfile:path.join(root,'dist','extension.js'),
 bundle:true,platform:'node',format:'cjs',target:'node18',external:['vscode','../legacy/dist/extension.js'],sourcemap:true,logLevel:'info'});
fs.mkdirSync(path.join(root,'releases'),{recursive:true});

