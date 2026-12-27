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
  const logoUri = resource('media','logo.png');
  const mathUri = resource('media', 'vendor', 'mathjax', 'tex-svg-nofont.js');
  const vendorUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'vendor')).toString();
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
    tex: {inlineMath: [['\\(', '\\)']], displayMath: [['\\[', '\\]']], processEscapes: true, processEnvironments: false, packages: ['base', 'ams','color','boldsymbol','enclose','braket','cancel']},
    loader: {load:['[tex]/color','[tex]/boldsymbol','[tex]/enclose','[tex]/braket','[tex]/cancel'],paths: {fonts: vendorUri}},
    output: {font:'mathjax-tex'},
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
    <div class="brand"><img class="brand-logo" src="${logoUri}" alt="" aria-hidden="true"><div><h1>Bilingual LaTeX Studio</h1><p id="document-name">等待打开 LaTeX 文档</p></div></div>
    <div class="toolbar">
      <button id="refresh" type="button" title="同步源码：复用已有译文，仅翻译新增或变化内容">同步</button>
      <button id="stop" type="button" title="停止翻译">停止</button>
      <button id="settings" type="button" title="翻译接口设置">设置</button>
      <button id="open-research-tools" type="button" title="研究工具、版本和导出">工具</button>
    </div>
  </div>
  <div class="controls">
    <label class="direction-label">翻译方向 <select id="translation-direction" aria-describedby="direction-status"><option value="" hidden>请选择方向</option><option value="en-to-zh">英文源 → 中文镜像</option><option value="zh-to-en">中文源 → 英文镜像</option></select></label>
    <label class="source-policy-label" title="决定保存原稿后是否主动更新另一侧镜像">原稿修改 <select id="source-edit-policy"><option value="sync">同步另一侧</option><option value="keep">仅修改原稿</option></select></label>
    <label class="mode-label">写回方式 <select id="mode"><option value="confirm">确认后写回</option><option value="auto">安全自动写回</option></select></label>
    <span class="file-control" id="file-control" hidden><button id="previous-file" type="button" title="上一个文件" aria-label="上一个文件">‹</button><label>文件 <select id="project-files"></select></label><button id="next-file" type="button" title="下一个文件" aria-label="下一个文件">›</button></span>
    <label class="reading-control">阅读 <select id="reading-layout"><option value="zh">目标镜像</option><option value="side">左右对照</option><option value="stack">上下对照</option></select></label>
    <button id="open-outline" type="button" title="章节及图表大纲">大纲</button>
    <button id="open-macro-compatibility" type="button" title="管理仅用于中文镜像预览的宏兼容规则" aria-haspopup="dialog">宏兼容<span id="macro-compatibility-count" hidden></span></button>
    <button id="open-search" type="button" title="双语搜索">搜索</button>
    <button id="open-annotations" type="button" title="私人批注">批注</button>
    <label class="source-toggle"><input type="checkbox" id="show-source"> 原始源码</label>
    <label class="source-toggle"><input type="checkbox" id="show-diagnostics"> 诊断与锁定结构</label>
    <span id="provider-label" class="provider-label"></span>
  </div>
  <div class="status-bar"><span id="document-status" role="status" aria-live="polite">正在连接工作区…</span><span id="translation-progress" hidden></span><span id="block-count"></span><span id="direction-status" role="status" aria-live="polite" hidden></span></div>
</header>
<div id="notice" class="notice" role="status" aria-live="polite" hidden></div>
<dialog id="macro-compatibility-dialog" class="macro-compatibility-dialog" aria-labelledby="macro-compatibility-heading">
  <div class="macro-dialog-heading"><h2 id="macro-compatibility-heading">宏兼容</h2><button id="close-macro-compatibility" type="button" aria-label="关闭宏兼容">×</button></div>
  <p class="macro-intro">本地预览规则不会修改 LaTeX 源代码，也不会增加源代码编辑权限。请检查声明及使用位置，再明确确认。仅按需翻译文本预览。</p>
  <p id="macro-compatibility-status" role="status" aria-live="polite"></p>
  <div id="macro-safe-recommendations" class="macro-recommended-panel" hidden><p id="macro-safe-count"></p><button id="macro-confirm-safe-batch" type="button" class="primary">一键采用安全推荐</button></div>
  <div class="macro-compatibility-grid">
    <section class="macro-candidate-navigation"><label for="macro-candidate-search">查找宏</label><input id="macro-candidate-search" type="search" placeholder="宏名称" autocomplete="off"><div id="macro-candidate-list" aria-label="待确认的宏" role="list"></div></section>
    <section id="macro-candidate-detail" aria-label="宏预览规则"><p class="macro-intro">请选择一个宏查看声明、用法及预览规则。</p></section>
  </div>
  <section id="macro-retained-drafts" class="macro-retained-drafts" aria-label="保留的参数草稿" hidden></section>
</dialog>
<div id="workspace-view" class="workspace-view">
<aside id="research-sidebar" class="research-sidebar" aria-label="论文导航与研究工具" hidden>
  <div class="sidebar-heading"><strong>论文工作台</strong><button id="close-sidebar" type="button" aria-label="关闭工作台">×</button></div>
  <nav class="sidebar-tabs" aria-label="工作台栏目"><button type="button" data-sidebar-tab="outline">大纲</button><button type="button" data-sidebar-tab="search">搜索</button><button type="button" data-sidebar-tab="annotations">批注</button><button type="button" data-sidebar-tab="tools">工具</button></nav>
  <section id="sidebar-outline" class="sidebar-panel"><div class="sidebar-row"><strong>章节与图表</strong><button id="expand-outline" type="button">展开全部</button></div><div id="outline-list" class="outline-list"></div></section>
  <section id="sidebar-search" class="sidebar-panel" hidden><label for="reading-search">双语搜索</label><input id="reading-search" type="search" placeholder="搜索中文、英文或公式变量" autocomplete="off"><label>范围 <select id="search-scope"><option value="both">中英</option><option value="zh">中文</option><option value="en">英文</option></select></label><p id="search-summary" class="sidebar-muted" role="status"></p><div id="search-results" class="search-results"></div></section>
  <section id="sidebar-annotations" class="sidebar-panel" hidden><strong>私人批注</strong><p id="annotation-context" class="sidebar-muted">请选择正文段落。</p><textarea id="annotation-text" rows="4" aria-label="私人批注内容" placeholder="添加仅用于个人研究的批注"></textarea><button id="save-annotation" class="primary" type="button">保存批注</button><div id="annotation-list" class="research-list"></div></section>
  <section id="sidebar-tools" class="sidebar-panel" hidden>
    <strong>项目与阅读</strong><div class="tool-grid"><button type="button" data-research-action="project" data-mode="open">打开项目</button><button type="button" data-research-action="project" data-mode="continuous">连续阅读</button><button type="button" data-research-action="project" data-mode="single">单文件阅读</button><button id="toggle-offline" type="button">离线模式</button></div>
    <strong>当前段落</strong><p id="tool-context" class="sidebar-muted">请选择正文段落。</p><div class="tool-grid"><button type="button" data-block-action="merge">合并冲突</button><button type="button" data-block-action="polish">学术润色</button><button type="button" data-block-action="richEdit">英文结构富编辑</button><button type="button" data-research-action="history">段落历史</button><button type="button" data-research-action="history" data-scope="all">全篇历史</button><button type="button" data-block-action="references">查引用</button><button type="button" data-block-action="formula">检查公式</button></div>
    <section id="research-rich-edit" class="research-rich-edit" hidden><strong>当前英文段落 LaTeX</strong><p class="sidebar-muted" id="rich-edit-context"></p><p class="sidebar-muted">可直接编辑本段的公式、数值与引用；未知宏、标签等保护结构由安全校验决定。仅生成本地改动预览，确认前不改源码、不调用 API。</p><textarea id="rich-edit-text" rows="7" aria-label="英文段落 LaTeX 富编辑"></textarea><div class="sidebar-row"><button id="submit-rich-edit" class="primary" type="button">生成本地改动预览</button><button id="cancel-rich-edit" type="button">取消</button></div></section>
    <strong>检查与对比</strong><div class="tool-grid"><button type="button" data-research-action="consistency">一致性检查</button><button type="button" data-research-action="latexCheck">LaTeX 检查</button><button type="button" data-research-action="references">文档引用</button><button type="button" data-research-action="formula">文档公式</button><button type="button" data-research-action="versions">版本</button><button type="button" data-research-action="compareVersions">版本对比</button></div>
    <strong>项目术语</strong><div class="glossary-form"><input id="glossary-key" aria-label="英文术语" placeholder="英文术语"><input id="glossary-text" aria-label="中文术语" placeholder="中文译法"><button id="save-glossary" type="button">保存术语</button></div><div id="glossary-list" class="research-list"></div>
    <strong>记忆、导出与用量</strong><div class="tool-grid"><button type="button" data-research-action="memoryExport">导出翻译记忆</button><button type="button" data-research-action="memoryImport">导入翻译记忆</button><button type="button" data-research-action="export" data-mode="html">导出 HTML</button><button type="button" data-research-action="export" data-mode="pdf">导出 PDF</button><button type="button" data-research-action="usage">用量统计</button></div>
    <section id="research-results" class="research-results" aria-label="研究工具结果" hidden><div class="sidebar-row"><strong id="research-result-title">执行结果</strong><button id="clear-research-results" type="button">清除</button></div><p id="research-result-message" role="status"></p><pre id="research-result-text" hidden></pre><div id="research-result-items"></div></section>
  </section>
</aside>
<main id="paper" class="paper" aria-label="论文中文编辑区">
  <section id="welcome" class="welcome"><h2>双语科研写作</h2><p>请打开 LaTeX 文件，然后运行 Bilingual LaTeX Studio 的镜像命令。</p><p>右击所选中文正文可定向重译；双击中文正文编辑，双击可编辑公式修改 LaTeX 内核。表格和插图保留原文；双击支持的表格单元格可本地编辑。公式、引用及数据由安全检查保护。默认确认后写回。</p><details><summary>双屏使用</summary><p>右击本 Webview 选项卡，选择「Move into New Window（移到新窗口）」，再将窗口拖到另一块显示器。窗口重新加载后会恢复可用草稿。</p></details></section>
  <div id="blocks"></div>
  <section id="orphan-drafts" class="orphan-drafts" hidden></section>
</main>
</div>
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
