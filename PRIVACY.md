# 隐私与数据处理 / Privacy and data handling

适用于 Bilingual LaTeX Studio v0.2.1 独立工作台。无内置论文托管服务器和遥测上传。真实模型接口由用户自主选择。

- **默认与同意：** Mock 仅提供本地演示，不请求模型。真实模型模式需通过固定设置页明确同意指定服务地址后启用。填写密钥或修改设置本身不等于同意。用户主动测试连接仅发送固定合成句。
- **请求触发与范围：** 同意后，打开或保存稿件、处理可见章节缺失译文可自动发起增量请求；手动重译、修订或润色也会请求。发送需要处理的原文、修订上下文、适用项目/用户术语及风格规则。已识别公式/数值/引用结构使用锁定槽位，但普通文字不做匿名化。不要向不符合保密要求的服务提交稿件。
- **接收方、用途、地区和留存：** 仅用户指定的模型接口接收翻译/修订资料。服务商可能在其所在司法辖区处理与保留资料，收费及具体期限取决于其条款。本扩展没有自己的模型服务器，作者不收集、留存、分享请求、密钥、用户分析或遥测。
- **密钥：** API Key 按服务地址隔离保存在 VS Code SecretStorage，仅作认证，不进入普通设置、翻译记忆、论文、备份或诊断。不自动读取其他扩展的密钥。网络须为 HTTPS 或本机回环 HTTP；拒绝重定向。
- **本地记录和保留：** 翻译记忆、草稿、历史、私人批注和术语保存在扩展宿主的用户/工作区本地存储，可能包含保密内容，插件不另行加密。永久翻译记忆无自动淘汰；其他状态保留用于工作恢复。此版不提供内置批量清空，用户可先备份并关闭所有相关扩展宿主，再手动删除该扩展独立存储中的 translation-memory-v2 目录（非整个 globalStorage）。本地统计 HTTP 尝试、缓存命中、结果及服务商返回的 Token，不上传遥测，不记录密钥及请求/响应正文到 API 诊断。远程 SSH/容器内扩展宿主可能位于远端，请确认其安全性；本版主要验证 Windows 桌面。
- **离线及控制：** 离线模式阻止新模型请求，已发送请求不能撤回。用户可暂停任务、删除 API Key、更换或禁用在线服务、在工具栏主动导出/合并导入翻译记忆；需要删除时请依上条所述独立存储操作。备份 JSON 含论文内容且未加密，需妥善保管。其他扩展 ID 的数据不会自动迁移，见 [MIGRATION.md](MIGRATION.md)。
- **本地资源及导出：** MathJax 离线渲染，安全解析支持的图表及本地引用。不自动执行陌生 TeX。可选 PDF 插图需要本机 Poppler，显式 HTML/PDF 导出以本地静态 HTML/受支持浏览器生成，文件保存在作者选择的位置，不上传至转换服务。
- **联系：** 通过 [GitHub Issues](https://github.com/Z-Top-01/Bilingual-LaTeX-Studio/issues) 提供合成复现及错误类别；不公开密钥或真实文档。

## English

The independent Studio workspace has no publisher-hosted manuscript service and no built-in outbound telemetry. Mock mode does not call a model. Live requests require explicit consent to the configured endpoint, not merely a saved key or a JSON setting. Connection testing is user-initiated and transmits a fixed synthetic sentence.

After consent, opening/saving a manuscript or processing visible missing translations may automatically send required text. Manual retranslation, revision and polishing can also send requests. Relevant manuscript prose, revision context and applicable glossary/style rules go to the chosen model endpoint for those purposes. Protected LaTeX atoms use locks; ordinary prose is not anonymized. The only model recipient is the endpoint selected by the user: its jurisdiction, retention and fees depend on its own policies. The extension publisher does not collect or retain manuscript text, credentials, analytics or telemetry.

Endpoint-scoped API keys stay in VS Code SecretStorage and are used for authentication, not in plaintext settings, caches, backups or API diagnostics. Requests use HTTPS or loopback HTTP and reject redirects. Translation memories, drafts, history, annotations, glossaries and local usage counts remain in local storage of the extension host, which may be a remote machine in SSH/container environments. Translation memory is retained indefinitely without automatic eviction; state is retained for recovery. This release has no in-app bulk delete. After backup and closing all related extension hosts, users may explicitly remove only the translation-memory-v2 subdirectory in this extension's own storage, not the entire globalStorage. Local files may contain confidential data and are not separately encrypted by the extension. Usage logs contain sanitized attempts, results, cache hits and reported token counts, not credentials or request/response text.

Offline mode blocks new model requests but cannot recall requests already sent. Users may pause processing, revoke/replace credentials, disable online mode, export/import local translation memory or remove it manually per the instructions above. Backups are not encrypted. No automatic migration of other extension identities; follow [Migration](MIGRATION.md).

Offline MathJax, supported local graphics and citations do not execute arbitrary TeX. Optional PDF figure previews invoke local Poppler; explicit HTML/PDF export uses local static HTML and a supported browser, not a remote conversion service. For questions, use the [GitHub issue tracker](https://github.com/Z-Top-01/Bilingual-LaTeX-Studio/issues) with non-confidential synthetic examples only.
