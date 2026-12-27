# 隐私与数据处理 / Privacy and data handling

适用于 Bilingual LaTeX Studio v0.4.3 独立工作台。无内置论文托管服务器和遥测上传。真实模型接口由用户自主选择。

- **默认与同意：** Mock 仅提供本地演示，不请求模型。真实模型模式需通过固定设置页明确同意指定服务地址后启用。填写密钥或修改设置本身不等于同意。用户主动测试连接仅发送固定合成句。
- **请求触发与范围：** 同意后，打开或保存稿件、处理可见章节缺失译文可自动发起增量请求；手动重译、修订或润色也会请求。发送需要处理的原文、修订上下文、适用项目/用户术语及风格规则。已识别公式/数值/引用结构使用锁定槽位，但普通文字不做匿名化。不要向不符合保密要求的服务提交稿件。
- **接收方、用途、地区和留存：** 仅用户指定的模型接口接收翻译/修订资料。服务商可能在其所在司法辖区处理与保留资料，收费及具体期限取决于其条款。本扩展没有自己的模型服务器，作者不收集、留存、分享请求、密钥、用户分析或遥测。
- **密钥：** API Key 按服务地址隔离保存在 VS Code SecretStorage，仅作认证，不进入普通设置、翻译记忆、论文、备份或诊断。不自动读取其他扩展的密钥。网络须为 HTTPS 或本机回环 HTTP；拒绝重定向。
- **本地记录和保留：** 翻译记忆、草稿、历史、私人批注和术语保存在扩展宿主的用户/工作区本地存储，可能包含保密内容，插件不另行加密。永久翻译记忆无自动淘汰；其他状态保留用于工作恢复。此版不提供内置批量清空，用户可先备份并关闭所有相关扩展宿主，再手动删除该扩展独立存储中的 translation-memory-v2 目录（非整个 globalStorage）。本地统计 HTTP 尝试、缓存命中、结果及服务商返回的 Token，不上传遥测，不记录密钥及请求/响应正文到 API 诊断。远程 SSH/容器内扩展宿主可能位于远端，请确认其安全性；本版主要验证 Windows 桌面。
- **离线及控制：** 离线模式阻止新模型请求，已发送请求不能撤回。用户可暂停任务、删除 API Key、更换或禁用在线服务、在工具栏主动导出/合并导入翻译记忆；需要删除时请依上条所述独立存储操作。备份 JSON 含论文内容且未加密，需妥善保管。其他扩展 ID 的数据不会自动迁移，见 [MIGRATION.md](MIGRATION.md)。
- **本地资源及导出：** MathJax 离线渲染，安全解析支持的图表及本地引用。不自动执行陌生 TeX。可选 PDF 插图需要本机 Poppler，显式 HTML/PDF 导出以本地静态 HTML/受支持浏览器生成，文件保存在作者选择的位置，不上传至转换服务。
- **联系：** 通过 [GitHub Issues](https://github.com/Z-Top-01/Bilingual-LaTeX-Studio/issues) 提供合成复现及错误类别；不公开密钥或真实文档。

### 0.3.0 自定义宏兼容

自 0.3.1 起，恢复或切换当前宏参数时可直接读取精确的本地翻译记忆，不自动发送模型请求；用户草稿与源参数校验独立保留。

宏声明、候选预览及安全数学投影均在本机处理，不自动发出模型请求。用户明确确认的兼容规则独立保存在扩展本地存储（项目身份摘要、宏名称、声明/签名指纹、规则内容及本地修订记录）。用于宏参数修改的用户输入草稿也单独保留在本机；规则或草稿停用、撤销及放弃不等于安全擦除本地历史记录。预览规则不授权源码写回。

仅当用户明确点击纯文本参数的“翻译预览”或中文修订时，才通过已有授权的翻译服务发送必要的所选参数文字，修订可能包含该参数原文、当前目标语言译文、用户修改后的目标语言译文。应用仍使用既有端点授权、离线限制、并发与本地缓存，非预览参数与宏声明不会被作为该请求的额外上下文发送。模拟模式不请求外部服务。

### 0.3.2 双向翻译与独立人工译文

选择翻译方向或仅保存译文不会发送模型请求。人工校正、仅修改原稿时保留的译文与保护标记证据仅存于扩展本地状态（正文纠译保存在工作区存储，宏参数纠译保存在独立的扩展全局记录），可能包含保密稿件内容；不同方向和文档绑定独立，不作为全局模型缓存重译。已有模型请求仍遵循端点授权、离线及并发限制；浏览器/工作台明确同步缺失译文、允许同步的原稿变化及明确请求源文修订时才发出必要请求。未同步历史仅本地复制，不自动发送服务。

## English

The independent Studio workspace has no publisher-hosted manuscript service and no built-in outbound telemetry. Mock mode does not call a model. Live requests require explicit consent to the configured endpoint, not merely a saved key or a JSON setting. Connection testing is user-initiated and transmits a fixed synthetic sentence.

After consent, opening/saving a manuscript in normal synchronization mode or processing visible missing translations may automatically send required text in the selected direction. Choosing a direction only restores exact memory; source-only editing and saving a correction do not request the model. Manual retranslation, revision and polishing can also send requests. Relevant manuscript prose, revision context and applicable glossary/style rules go to the chosen model endpoint for those purposes. Protected LaTeX atoms use locks; ordinary prose is not anonymized. The only model recipient is the endpoint selected by the user: its jurisdiction, retention and fees depend on its own policies. The extension publisher does not collect or retain manuscript text, credentials, analytics or telemetry.

Endpoint-scoped API keys stay in VS Code SecretStorage and are used for authentication, not in plaintext settings, caches, backups or API diagnostics. Requests use HTTPS or loopback HTTP and reject redirects. Translation memories, drafts, history, annotations, glossaries and local usage counts remain in local storage of the extension host, which may be a remote machine in SSH/container environments. Translation memory is retained indefinitely without automatic eviction; state is retained for recovery. This release has no in-app bulk delete. After backup and closing all related extension hosts, users may explicitly remove only the translation-memory-v2 subdirectory in this extension's own storage, not the entire globalStorage. Local files may contain confidential data and are not separately encrypted by the extension. Usage logs contain sanitized attempts, results, cache hits and reported token counts, not credentials or request/response text.

Offline mode blocks new model requests but cannot recall requests already sent. Users may pause processing, revoke/replace credentials, disable online mode, export/import local translation memory or remove it manually per the instructions above. Backups are not encrypted. No automatic migration of other extension identities; follow [Migration](MIGRATION.md).

Offline MathJax, supported local graphics and citations do not execute arbitrary TeX. Optional PDF figure previews invoke local Poppler; explicit HTML/PDF export uses local static HTML and a supported browser, not a remote conversion service. For questions, use the [GitHub issue tracker](https://github.com/Z-Top-01/Bilingual-LaTeX-Studio/issues) with non-confidential synthetic examples only.

### Custom macro compatibility (0.3.0)

Since 0.3.1, matching local argument translations may be restored automatically while navigating or after source changes, without contacting the model. Drafts and source identity checks remain separate.

Discovery, declaration inspection and mathematical previews run locally and do not themselves request a model. Explicitly confirmed project-scoped rules store hashed project identity, macro name, declaration/signature fingerprint, selected rule and local revision records. User-entered macro parameter drafts are stored separately locally. Disabling, undoing or discarding an active rule or draft is not secure erasure of its local journal history. A preview rule is not source-write authorization.

Only explicitly requested plain-text argument preview translation or a source-language revision uses the existing consent-bound provider; a revision may send the selected argument’s source text, current target-language translation and edited target-language translation. This route uses existing local caching, offline restrictions and concurrency controls. Other macro parameters and declaration text are not included as additional context in these explicit requests. Mock mode makes no external request.


### Bidirectional translation and independent author corrections (0.3.2)

Direction selection and local-only correction do not request a model. Author corrections and retained stale translations (including original protected-marker evidence) stay in local extension storage, separate from reusable model memory. Ordinary prose corrections use workspace-local extension state; macro parameter corrections use a separate direction-bound extension-global journal. Such records may contain confidential manuscript content. Native source-only editing preserves the old target for review without attributing old protected values to new source ranges. Explicit synchronization remains consent-bound and subject to existing offline and concurrency controls.

### 0.4.0 可选智能兼容 / Optional smart compatibility

默认关闭；仅在用户明确同意当前配置的接口后，才对未识别且存在可独立验证显示方案的宏发送有界结构签名。载荷只有匿名批次编号、参数索引/数量、可选标志和有限结构令牌类别；不包含真实宏名称、正文文字、原始宏定义、参数/公式值、文件路径、术语表或写作风格。请求可能产生 API 费用；使用当前已授权端点及正常密钥通道，不将密钥用于其他服务。模型仅返回严格枚举建议，所有结果必须本地验证且无写回权限。授权记录仅保存端点哈希和启停状态；项目分类记录保存指纹及枚举建议、不存原文、服务或密钥，已尝试/失败记录不自动请求。暂停后不再派发新请求；已派发请求可能已经计费。

Off by default; explicit consent for the currently configured endpoint is required. Request bodies contain bounded anonymous batch IDs, argument indexes/arity/optional flag and enum structural tokens only, no actual source, custom names, values, formulas, paths, glossary or style. Classification may incur API charges. Responses are enum decisions and must pass local validation; no source-write authority. Local consent journal stores hashed endpoint and enabled state; the separate project-fingerprint journal stores validated enum outcomes and consumed attempts, not source, endpoint or credentials. Pausing stops new dispatch, not fees already incurred.

### 0.3.4 非阅读结构 / Non-reading source regions

导言区和已识别的结构性声明仍在本机用于解析，但不进入正文预览、宏参数翻译、普通翻译队列或宏候选推荐。历史规则与译文不自动清除。

Preamble and recognized non-reading declarations are retained as local parsing evidence, not reading projections, macro/ordinary translation inputs or automatic recommendations. Historical records are not purged.

### 0.3.3 本地宏识别与推荐 / Automatic local macro recognition

静态安全宏的自动识别、原位置显示、推荐及规则采用均为本地操作，不触发宏翻译请求或源码写回；明确的按需翻译/修订仍使用原有工作区、端点授权和保护验证。无法证明的宏保持保守。
Automatic static macro recognition, inline previews and local recommendation adoption do not themselves request a model or authorize source writes. Explicit preview translation/revision remains subject to existing endpoint consent, local caching and source checks.
