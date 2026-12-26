# 隐私与数据处理 / Privacy & data handling

本说明适用于 Bilingual LaTeX Studio 的自主开发工作台（A/中入口）。独立的 Legacy 兼容预览具有自己的设置，相关第三方代码和授权见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

- **默认模式：** Mock 仅生成合成演示译文，不需要 API Key。它不代表真实模型翻译能力，也不会混入真实翻译记忆。
- **在线请求：** 启用 OpenAI-compatible 模式后，待翻译的普通论文文字或作者明确请求修订/润色所需上下文会发送到用户配置的服务地址。公式、引用、数字及其他已识别保护标记采用槽位与锁定协议处理；这不是对稿件全部机密内容的自动脱敏承诺。服务商可能保留请求或收费，请根据其隐私政策和研究团队要求决定是否启用。
- **密钥：** API Key 按服务地址隔离，由 VS Code SecretStorage 保存，不写入 LaTeX、README、翻译记忆或普通设置文件。配置页只回显保存状态；连接测试只发送固定合成句。请勿在 Git Issue 或日志中公开密钥。
- **本地记录：** 翻译记忆、草稿、操作记录、修订历史、私人批注和项目术语保存在本地用户/工作区存储。翻译记忆没有自动容量淘汰；这些文件可能含未公开研究内容，请保护你的电脑和备份文件。
- **用量与诊断：** 自主开发的统计记录使用脱敏的 HTTP 尝试、结果、状态、缓存命中和服务商实际返回的 Token 数；未知用量不推算。不会把密钥或请求/响应正文写入 API 诊断记录。
- **离线：** Studio 离线模式阻止新的模型请求，仅读取已有合法真实翻译记忆（未命中标记为缺失）。切换离线前已经发送的网络请求无法撤回。Legacy 预览不受 Studio 离线按钮统一控制。
- **导出：** 翻译记忆 JSON 和双语 HTML/PDF 只在用户主动操作并选定本地文件时生成；包含稿件内容的文件应存放于受保护的位置，切勿直接提交到公开仓库。
- **本地资源：** 引用、图片、数学显示及静态检查使用受限本地资源，不自动执行工程中的陌生 TeX。PDF 导出通过受限静态 HTML 和独立本机浏览器环境生成；不把稿件上传至外部转换服务。

本项目不是云端论文托管服务。若在线翻译，实际数据处理服务商是你自行配置的模型接口。使用前应核对其服务条款。

## English

The Studio workspace uses Mock mode by default. Enabling a compatible model endpoint sends required manuscript prose or revision context to that endpoint; the provider may retain data or charge fees. Protected LaTeX atoms use structured locking, not comprehensive redaction. Keys are kept in VS Code SecretStorage. Translation memory, drafts, history, annotations, glossaries and selected exports are local and may contain confidential manuscript material. The local usage log records sanitized attempts, results and provider-reported token totals, not request/response text or credentials. Studio offline mode blocks new model requests and only uses verified existing translations; the separate Legacy preview has its own settings. No remote document-conversion service is used for the Studio's local HTML/PDF export.
