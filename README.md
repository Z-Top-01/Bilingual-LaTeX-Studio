# Bilingual LaTeX Studio · 双语 LaTeX 科研写作工作台

面向英文论文作者的 VS Code 扩展。在主屏编辑 .tex，第二屏显示可编辑中文镜像。中文修订形成英文局部建议，经严格的源码映射和保护检查后写回正文，而不是生成另一份独立的中文 LaTeX 文件。

> 当前版本：0.1.14。默认 Mock 是无网络演示模式，并非真实翻译。真实使用请设置自己选择的 OpenAI-compatible 模型。未验证的复杂 LaTeX 结构只读，默认确认回写，请保留正式论文的 Git/本地备份。

## 快速使用

1. 在 VS Code 命令面板（Ctrl+Shift+P）运行 Extensions: Install from VSIX...，选择 releases/bilingual-latex-studio-0.1.14.vsix。无需卸载官方 PaperMirror；插件 ID 和配置独立。
2. 打开 .tex 文件，运行 **双语 LaTeX Studio: 配置翻译模型**。在固定的 API 设置编辑器选项卡中填写 Base URL（不追加 /chat/completions）、模型名、API Key；切换窗口时表单保持打开。点击「测试连接」可仅用固定示例句测试，再点「保存并启用」。API Key 按模型接口地址隔离，只通过 SecretStorage 保存；更换服务不会误用旧服务密钥。 保存后应看到绿色「已安全保存」；若远程服务显示「尚未保存」，即使地址、模型已经存在也不会发出认证请求。连接测试成功才表示真实接口已验证。对于 Qwen3.8-Flash Compatible-Mode 自动关闭思考模式，并要求 JSON 对象输出。远程服务 HTTPS，本机 Ollama 可用 http://localhost:11434/v1。
3. 点击当前编辑器右上角原生 A/中 图标（鼠标悬停显示「双语 LaTeX Studio: 打开中文镜像」），首次逐块翻译，后续仅请求变化的正文；英文 Ctrl+S 立即同步修改段落，无需等待输入防抖；长期本地译文记录优先复用，同一内容跨工作区、重启和真实模型切换均不重复请求。默认阅读态隐藏非正文结构、已同步状态和大部分操作，鼠标悬停或聚焦可编辑。 在中英文正文选中一段或多段后右键「重新翻译所选段落」，才强制请求对应译文；顶部「同步」只复用历史、补齐尚未成功的内容。未配置真实模型时，Mock 明确显示模拟结果。
4. 中文镜像 Tab 右键 Move into New Window，或运行 **双语 LaTeX Studio: 将中文镜像移至独立窗口**，将窗口移至第二屏。迁移会重载 Webview；草稿、同步状态和操作 ID 保留。
5. 中文镜像在连续编辑区编辑正文，点击「结束编辑」或 Ctrl+Enter 后才生成一次英文修订建议。默认查看英文前后 Diff 再确认。图片以项目内真实本地资源显示（PNG/JPEG/SVG/PDF 等；PDF 通过本机 Poppler 转 PNG 预览），`graphicspath`、常见尺寸、旋转、裁剪与多子图受支持；不执行内嵌 TikZ。图表及其文字/图注原样显示，不调用翻译。双击安全表格单元格可本地修改 LaTeX 数据，确认后确定性写回，支持原生撤销。数学公式使用本地 MathJax 渲染；双击可编辑的数学表达式，填写原生 LaTeX 内核并确认局部修改。普通文字编辑依旧不能绕过保护标记，错误和过期结果均拒绝。
6. 确认后通过 VS Code 原生编辑 API 修改英文缓冲区，支持 Undo/Redo。Ctrl+S 保存到磁盘后 Codex 才读到磁盘最新内容，不会替用户保存其他未保存编辑。
7. 普通段落支持显式新增或删除。仅在可证明安全的空行边界工作，一律确认；含公式、label、引用、数值或注释的段落无法通过普通删除移除。
8. 多文件工程打开 main.tex 后运行 **双语 LaTeX Studio: 打开多文件论文**，按静态 input/include 顺序在导航切换。每份镜像关联原文件 URI，不会将子文件内容写入 main.tex。
9. 搜索 **Bilingual LaTeX Studio (Legacy): Open Preview** 可独立使用原 PaperMirror 只读兼容模式，包括 Markdown、原公式渲染、设置、缓存、变更标记。

## 设计与安全边界

- 英文源文件是唯一权威；草稿、cache、用户已确认译文与事务日志存于扩展工作区私有存储，不写论文仓库。
- 原始 UTF-16 源码槽位与重新解析校验；文档版本、块哈希、草稿 revision、请求取消和操作 ID 决定结果是否过期。
- 只由可信 Host 验证及应用精确最小 edits，模型不能提供任意磁盘位置、命令或文件路径。
- 公式、实验数字与单位、引用、label、图表路径、注释、未知命令和环境锁定。不执行 TeX 宏。无法证明安全则只读或拒绝。
- 用户主动选择自动模式后，也只自动回写确定性验证通过且未被标记不确定的普通修订；高风险比较、显著性、方向等变化确认。语义准确性不能用程序完全证明，建议正式论文始终采用确认式。
- 外部程序改动同一段时保留中文冲突草稿，需根据最新英文重新编辑。不能在重复段落中猜测位置。
- 永久翻译记忆在 VS Code 扩展私有全局存储中，按内容哈希保存已验证译文，无自动容量淘汰，不保存 API Key 或源文件路径，不写入论文项目。Mock 译文独立，避免污染真实译文。旧版有限缓存按精确历史哈希归档并在已知配置下迁移；旧版已淘汰或未知历史配置无法匹配的记录不能凭空恢复。本地数据库可能包含论文正文和译文，遵守团队保密政策。不要使用不可信 API。默认日志不输出密钥及完整模型响应。
- 双屏采用 VS Code 原生 Webview，无须本地 HTTP 服务。物理双屏、真人系统输入法和真实云端模型质量需用户实际环境验收；合成 IME 和真实 Windows 原生浮动重载已专项测试。

## 连续段落编辑

- 在中文正文点击「编辑中文」，在单一连续编辑区域正常输入文字。双击行内公式，单击支持的数字、符号、引用键和术语可进入原位值编辑器；点击「暂存修改」可以继续修改本段其他内容。自然百分数如 `75%` 会安全转换为 LaTeX 的 `75\%`。
- 完成后「结束编辑」或 Ctrl+Enter 生成一次联合建议。只改明确选择的公式、数据和符号不调用模型；中文也发生修改时，模型只得到保护标记和普通文字，不能擅自修改实验数据、公式、引用键或标签。需显式确认，单次原生 Undo。
- 复杂不安全的公式、语法结构或无障碍包装不能自动改写，双击可精确定位到英文源文，保留原始 LaTeX 和已有草稿。不能移动、复制或无意删除固定保护标记；新增结构请在源文编辑。

## 开发与维护

需要 Node.js 22.13 或更新版本、npm 和 VS Code。公开源码不包含 `node_modules`、原 PaperMirror 发布包、导入的第三方运行资源、生成的 VSIX 或私有测试记录。

1. 从 [PaperMirror v1.0.3 官方发布页](https://github.com/yangkaixin233/PaperMirror/releases/tag/v1.0.3) 下载 `papermirror-vscode-1.0.3.vsix` 至本地。SHA-256：`f4ddc15ef7d4d10ef2f8085bc4c25cb388c452a3e918212005ba477ebd456a1e`。
2. 在仓库根目录执行以下命令（替换为实际 VSIX 路径）：

```sh
npm ci
npm run legacy:import -- /path/to/papermirror-vscode-1.0.3.vsix
npm run check
npm run build
npx playwright install chromium
npm test
npm run package
```

生成的本地安装包位于 `releases/`。导入脚本只接受校验一致的官方发布包，不会自动联网下载或覆盖既有资源；导入完成后，所有第三方运行内容和生成文件由 Git 忽略。Windows 已安装 Edge 时可用其运行浏览器测试。有关可选 VS Code 桌面集成验收、TeX Live、Poppler 和测试依赖，请见 [CONTRIBUTING.md](CONTRIBUTING.md)。

- `src/core/`：严格 LaTeX 映射、公式/图表/行内数据编辑、局部修订验证、翻译服务适配和缓存键。
- `src/host/`：同步、事务、Webview 消息、草稿、翻译记忆及并发控制。
- `src/extension.ts`：VS Code 入口、命令和设置。
- `media/`：中文镜像和固定 API 设置界面。
- `examples/`、`fixtures/`、`tests/`：合成示例与回归测试。
- `scripts/import-legacy.cjs`：明确授权的本地发布包校验和恢复。
- `scripts/recover-legacy-build.cjs`、`scripts/build.cjs`：生成兼容模块和插件清单、打包 TypeScript。

测试使用合成论文、隔离的 VS Code profile、Mock/本机接口，不需要真实 API Key。LaTeX 编译测试禁止 shell escape。个人论文、翻译记忆、API 凭据、编辑历史和本机截图请勿提交到 Git。

## 开源许可与来源

Studio 自主开发源码使用 [MIT](LICENSE)；保留 [PaperMirror v1.0.3](https://github.com/yangkaixin233/PaperMirror/releases/tag/v1.0.3) 原始 MIT 版权声明。兼容模块为基于公开发布包的 JavaScript 重建，并非作者未公开的原始 TypeScript。第三方依赖及字体保留相应许可说明，具体见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本仓库不重新分发导入的第三方运行二进制和字体；公开再分发构建后的 VSIX 前需完成其第三方许可核查。
