import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';

function attr(value:string):string {
  return value.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

/** Fixed, non-modal settings editor; no provider secrets are interpolated into HTML. */
export function getSettingsHtml(webview:vscode.Webview, extensionUri:vscode.Uri):string {
  const nonce=randomBytes(24).toString('base64');
  const uri=(name:string)=>attr(webview.asWebviewUri(vscode.Uri.joinPath(extensionUri,'media',name)).toString());
  const csp=attr(["default-src 'none'",`style-src ${webview.cspSource}`,`script-src 'nonce-${nonce}' ${webview.cspSource}`,"form-action 'none'","base-uri 'none'"].join('; '));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>翻译服务设置</title>
<link rel="stylesheet" href="${uri('api-settings.css')}">
</head>
<body>
<main class="settings">
  <header>
    <span class="eyebrow">Bilingual LaTeX Studio</span>
    <h1>翻译服务设置</h1>
    <p>配置翻译与英文学术修订接口。此设置页是固定编辑器标签，切换窗口或屏幕不会关闭输入表单。</p>
  </header>
  <form id="settings-form" novalidate autocomplete="off">
    <fieldset class="section">
      <legend>服务模式</legend>
      <label class="choice"><input type="radio" name="mode" value="mock" checked><span><strong>本地模拟（Mock）</strong><small>无需 API Key；适用于功能体验及离线测试，不代表实际论文翻译能力。</small></span></label>
      <label class="choice"><input type="radio" name="mode" value="openai"><span><strong>OpenAI 兼容 API</strong><small>使用您配置的接口完成翻译与局部英文修订。</small></span></label>
    </fieldset>
    <fieldset class="section api-section" id="api-section">
      <legend>API 连接</legend>
      <div class="field">
        <label for="base-url">Base URL <span class="required">必填</span></label>
        <input id="base-url" name="baseUrl" type="url" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false" aria-describedby="url-hint">
        <small id="url-hint">填服务商的 API 根地址；无需附加 <code>/chat/completions</code>。</small>
      </div>
      <div class="field">
        <label for="model">模型名称 <span class="required">必填</span></label>
        <input id="model" name="model" type="text" placeholder="例如服务商提供的模型 ID" autocomplete="off" spellcheck="false">
      </div>
      <div class="field">
        <label for="api-key">API Key <span id="key-indicator" class="key-state">尚未保存</span></label>
        <div class="password-row"><input id="api-key" name="apiKey" type="password" placeholder="粘贴 API Key（不回显已保存密钥）" autocomplete="new-password" spellcheck="false" aria-describedby="key-hint"><button type="button" id="toggle-key" class="secondary" aria-pressed="false">显示</button></div>
        <small id="key-hint">已保存密钥只显示状态，不会回显到输入框。新密钥通过 VS Code SecretStorage 由宿主保存；隐藏设置页或切换窗口不会清空尚未保存的输入。</small>
        <p class="missing-key-warning" id="missing-key-warning" role="status" hidden><strong>API Key 缺失</strong>：当前远程接口没有可用的已保存密钥。请粘贴该服务的 API Key，再测试连接或保存。普通 URL 和模型名称已保存，不代表认证成功。</p>
        <p class="endpoint-warning" id="endpoint-warning" hidden>接口地址已更改。此前保存的密钥不会自动用于新地址；请重新输入对应的新密钥（无需密钥的本地接口可留空）。</p>
      </div>
      <div class="field timeout-field">
        <label for="timeout">请求超时（毫秒）</label>
        <input id="timeout" name="timeoutMs" type="number" min="1000" max="300000" step="1000" value="60000" inputmode="numeric">
      </div>
      <aside class="data-notice">
        <strong>数据与费用</strong>
        <p>保存并启用 API 后，打开、保存论文或处理可见的未命中翻译时可自动发送请求；手动重译、修订和润色也会发送。内容包括所需论文正文、修订上下文、适用术语与写作规则；普通正文不做匿名化，API Key 仅用于认证。接收方为您选择的接口，其处理地区、保留期限及费用由服务商政策决定。连接测试只发送固定合成示例句，不读取论文。详情见随扩展发布的 PRIVACY.md。</p>
        <label class="consent"><input type="checkbox" id="consent"><span>我已了解上述数据处理与费用，并明确同意向此接口发送自动和手动模型请求。</span></label>
      </aside>
    </fieldset>
    <fieldset class="section concurrency-section">
      <legend>翻译并发</legend>
      <div class="field concurrency-field">
        <label for="translation-concurrency">最大并发请求数</label>
        <input id="translation-concurrency" name="translationConcurrency" type="number" min="1" max="100" step="1" value="30" inputmode="numeric" aria-describedby="concurrency-hint">
        <small id="concurrency-hint">所有 VS Code 窗口共享并发上限，默认 30（范围 1–100）。缓存命中不发请求；服务商限流可能降低实际并发，此值不保证请求速率。调低后只限制新请求，已发出的请求继续完成。Mock 模式也可保存此设置。</small>
      </div>
    </fieldset>
    <div class="actions">
      <button id="save-settings" type="submit" class="primary">保存并启用</button>
      <button id="test-settings" type="button" class="secondary">测试连接</button>
      <button id="close-settings" type="button" class="ghost">关闭设置</button>
    </div>
    <p id="status" class="status" role="status" aria-live="polite">正在读取当前配置…</p>
  </form>
  <footer>密钥不会写入论文目录、设置页草稿或前端缓存。编辑器窗口失焦时仅重新遮蔽密钥，不擦除输入。</footer>
</main>
<script nonce="${nonce}" src="${uri('api-settings.js')}" defer></script>
</body></html>`;
}
