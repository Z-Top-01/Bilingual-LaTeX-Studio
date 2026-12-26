import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';

function attribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** All manuscript content travels as data messages, not via HTML interpolation. */
export function getStudioHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomBytes(24).toString('base64');
  const resource = (...parts: string[]) => attribute(webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...parts)).toString());
  const styleUri = resource('media', 'studio.css');
  const scriptUri = resource('media', 'studio.js');
  const mathUri = resource('legacy', 'media', 'vendor', 'mathjax', 'tex-svg-nofont.js');
  const vendorUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'legacy', 'media', 'vendor')).toString();
  const csp = attribute([
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource} data:`,
    `script-src 'nonce-${nonce}' ${webview.cspSource}`,
    `connect-src ${webview.cspSource}`,
    `worker-src ${webview.cspSource} blob:`
  ].join('; '));
  const mathConfig = JSON.stringify({
    tex: {inlineMath: [['\\(', '\\)']], displayMath: [['\\[', '\\]']], processEscapes: true, processEnvironments: false, packages: ['base', 'ams']},
    loader: {paths: {fonts: vendorUri}},
    options: {enableMenu: false, enableSpeech: false, enableBraille: false, skipHtmlTags:['script','noscript','style','textarea','pre','code']},
    startup: {typeset:false},
    svg: {fontCache:'local'}
  }).replace(/</g,'\\u003c');
  return `<!DOCTYPE html>
<html lang="zh-CN"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${styleUri}">
<title>Bilingual LaTeX Studio</title>
</head><body>
<header class="studio-header">
  <div class="brand-line">
    <div class="brand"><span class="brand-mark" aria-hidden="true">译</span><div><h1>Bilingual LaTeX Studio</h1><p id="document-name">等待打开 LaTeX 文档</p></div></div>
    <div class="toolbar">
      <button id="refresh" type="button" title="同步源码：复用已有译文，仅翻译新增或变化内容">同步</button>
      <button id="stop" type="button" title="停止翻译">停止</button>
      <button id="settings" type="button" title="翻译接口设置">设置</button>
    </div>
  </div>
  <div class="controls">
    <label class="mode-label">写回方式 <select id="mode"><option value="confirm">确认后写回</option><option value="auto">安全自动写回</option></select></label>
    <label class="file-control" id="file-control" hidden>文件 <select id="project-files"></select></label>
    <label class="source-toggle"><input type="checkbox" id="show-source"> 英文源码</label>
    <label class="source-toggle"><input type="checkbox" id="show-diagnostics"> 诊断与锁定结构</label>
    <span id="provider-label" class="provider-label"></span>
  </div>
  <div class="status-bar"><span id="document-status" role="status" aria-live="polite">正在连接工作区…</span><span id="translation-progress" hidden></span><span id="block-count"></span></div>
</header>
<div id="notice" class="notice" role="status" aria-live="polite" hidden></div>
<main id="paper" class="paper" aria-label="论文中文编辑区">
  <section id="welcome" class="welcome"><h2>双语科研写作</h2><p>请打开 LaTeX 文件，然后运行 Bilingual LaTeX Studio 的镜像命令。</p><p>右击所选中文正文可定向重译；双击中文正文编辑，双击可编辑公式修改 LaTeX 内核。表格和插图保留原文；双击支持的表格单元格可本地编辑。公式、引用及数据由安全检查保护。默认确认后写回。</p><details><summary>双屏使用</summary><p>右击本 Webview 选项卡，选择「Move into New Window（移到新窗口）」，再将窗口拖到另一块显示器。窗口重新加载后会恢复可用草稿。</p></details></section>
  <div id="blocks"></div>
  <section id="orphan-drafts" class="orphan-drafts" hidden></section>
</main>
<footer class="studio-footer"><details><summary>近期写回记录</summary><ul id="history-list"><li>尚无写回记录</li></ul></details><p>中文为编辑镜像，英文 LaTeX 是唯一正式源码。普通文字编辑不能改变锁定元素。保存英文文件仍由 VS Code 管理。</p><p>双屏：右击选项卡，选择「Move into New Window」，再将窗口拖到另一块显示器。</p></footer>
<script nonce="${nonce}">window.MathJax = ${mathConfig};
window.MathJax.startup.ready = function () {
  MathJax.startup.defaultReady();
  var doc = MathJax.startup.document;
  if(doc && doc.options){
    doc.options.enableSpeech=false;doc.options.enableBraille=false;
    if(doc.options.a11y){doc.options.a11y.speech=false;doc.options.a11y.braille=false;}
  }
  if(doc && doc.menu && doc.menu.settings){doc.menu.settings.speech=false;doc.menu.settings.braille=false;}
};</script>
<script nonce="${nonce}" defer src="${mathUri}"></script>
<script nonce="${nonce}" defer src="${scriptUri}"></script>
</body></html>`;
}
