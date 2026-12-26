"use strict";
// Deterministic build of recovered original JavaScript. No network or package install.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..', 'legacy');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const write = (rel, data) => {
  const dest = path.join(root, rel);
  fs.mkdirSync(path.dirname(dest), {recursive: true});
  fs.writeFileSync(dest, data, 'utf8');
};
const manifest = JSON.parse(read('recovered/manifest.json'));
const upstream = JSON.parse(read('provenance/upstream-package.json'));
const ns = 'bilingualStudio.legacy';
function namespace(text) {
  return text
    .replace(/paperMirror\\\./g, 'bilingualStudio\\.legacy\\.')
    .replace(/\bpaperMirror(?=\.)/g, ns)
    .replace(/(["'])paperMirror(?=\1)/g, '$1' + ns)
    .replace(/PaperMirror: /g, 'Bilingual LaTeX Studio (Legacy): ')
    .replace(/"@ext:papermirror\.papermirror-vscode"/g, '"@ext:" + this.context.extension.id')
    .replace(/createOutputChannel\("PaperMirror"\)/g, 'createOutputChannel("Bilingual LaTeX Studio Legacy")');
}
const wrapped = String.raw`

// Bilingual LaTeX Studio integration. The upstream PaperMirror preview remains read-only.
// Resource paths and cache storage are isolated under legacy/, while VS Code retains the main extension context.
const legacyActivate = activate;
const legacyDeactivate = deactivate;
module.exports = {
  activate(context) {
    const vscode = require('vscode');
    const isolated = new Proxy(context, {
      get(target, prop) {
        if (prop === 'extensionUri') return vscode.Uri.joinPath(target.extensionUri, 'legacy');
        if (prop === 'extensionPath') return require('path').join(target.extensionPath, 'legacy');
        if (prop === 'storageUri' || prop === 'globalStorageUri') {
          const uri = Reflect.get(target, prop, target);
          return uri ? vscode.Uri.joinPath(uri, 'legacy') : uri;
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    return legacyActivate(isolated);
  },
  deactivate() { return legacyDeactivate(); }
};
`;
const joined = manifest.fragments.map(f => read(f.path)).join('');
const transformed = manifest.fragments.map(f => f.path.includes('/vendor/') ? read(f.path) : namespace(read(f.path))).join('');
write('dist/extension.js', transformed + wrapped);
write('core/index.cjs', manifest.coreFragments.map(read).join('') + '\nmodule.exports = require_dist();\n');
for (const file of fs.readdirSync(path.join(root, 'recovered', 'media'))) {
  if (file.endsWith('.js')) write('media/' + file, namespace(read('recovered/media/' + file)));
}
const manifestData = JSON.parse(namespace(JSON.stringify({
  activationEvents: upstream.activationEvents,
  contributes: upstream.contributes
})));
for (const command of manifestData.contributes.commands) {
  command.title = command.title.replace(/^PaperMirror:/, 'Bilingual LaTeX Studio (Legacy):');
}
for (const config of manifestData.contributes.configuration) {
  config.title = config.title.replace(/^PaperMirror/, 'Bilingual LaTeX Studio · Legacy');
  for (const prop of Object.values(config.properties)) {
    for (const field of ['markdownDescription','markdownDeprecationMessage']) {
      if (typeof prop[field] === 'string') prop[field] = prop[field].replace(/PaperMirror:/g, 'Bilingual LaTeX Studio (Legacy):');
    }
  }
}
write('contributions.json', JSON.stringify(manifestData, null, 2) + '\n');
console.log('Built legacy/dist/extension.js and legacy/core/index.cjs; legacy/contributions.json ready.');
