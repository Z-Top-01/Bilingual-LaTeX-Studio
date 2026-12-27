# 0.4.3

- 0.4.3 期刊双语元数据与清洁阅读： 在可独立证明的前导信息范围内，识别成对中英文标题、作者、单位、摘要和关键词并按当前阅读语言展示；现成对应内容不重复翻译。页眉标记、宏声明及排版控制默认保留在源码/诊断中；普通正文中未知宏不因名称相似而被隐藏。已呈现的宏不重复显示辅助卡片，未译内容提供简洁状态与按需原文入口。
- 0.4.3 journal metadata and clean reading: locally proven paired Chinese/English frontmatter is shown once in the appropriate reading language with no redundant model requests. Author/affiliation groups are kept coherent, running marks and declarations stay in source/diagnostics, and meaningful unknown body macros remain accessible. Duplicate previews are suppressed; genuine untranslated or protected content has a concise, on-demand status.
- Pairing and hiding require independent source/context proof; no model may silently hide or rewrite meaningful body content. Existing ordinary translation keys, local rule journals and drafts are retained.

# 0.4.2

- 0.4.2 宏兼容与双语编辑： 已验证宏调用的结构、代码、引用和数学内容保持保护；可证明的自然语言参数与外围正文进入正常翻译和精确写回，不再因某个静态宏而整段只读。当前静态显示证据优先于历史兼容预览，旧规则与缓存保留；未证明的宏仍安全只读。
- 0.4.2 macro islands and bilingual editing: verified macro shells, code, references and mathematics remain protected while provable prose parameters and surrounding text become normal translation/edit slots. Current source-proven display takes priority over historical preview rules without deleting saved rules or unrelated memory. Unproven macros remain protected.
- 已核验含默认值、显式可选参数、星号、成对/文字分隔参数与有限键值结构的译文投影；固定默认值和宏生成的冒号、括号、格式保留，显式文字使用精确译文槽。
- Fresh translation responses cannot introduce unapproved obvious TeX control syntax or math delimiters. Existing memory keys and validation remain unchanged for previously supported blocks.

# 0.4.1

- 0.4.1 复杂宏兼容： 本地静态解析支持更多可选、星号和成对定界参数、有限 xparse 条件、自定义环境标题、字面代码、链接、自定义表列、行颜色与局部图文框。复杂动态 TeX 不执行；TikZ 提供有限的只读结构示意，未验证的列定义或宏不授予写回权限。
- 0.4.1 complex macro compatibility: expanded local static parsing of optional, starred and paired arguments, bounded xparse conditions, custom environment headings, verbatim, inert links, custom table columns, row colors and bounded embedded boxes/diagrams. Arbitrary dynamic TeX is not executed; complex TikZ is only a labeled schematic, and unverified targets remain read-only.
- 已确认的源结构冲突（如跨行单元格覆盖位置仍有非空数据）仅按源码顺序只读展示并注明，不自动修改；不完整参数调用保留原始公式入口。
- Conflicting rowspan contents are retained in an explicitly labeled read-only source-order preview; incomplete macro arguments are not guessed or repaired automatically.
- Added the pinned official MathJax `cancel.js` component and offline integrity verification. No new automatic API requests or source-write permissions.

# 0.4.0

- 修复包含中文、嵌套格式宏与行内公式的透明自定义宏在原位显示失败的问题；严格保留原文和保护标记。普通 verb/verb* 仅呈现字面代码，不展开其中的命令，不重复展示裸源码。
- 新增可选智能宏兼容。默认关闭；明确允许当前配置接口后，仅发送匿名、有界的宏结构令牌，不含宏名、正文、公式/参数值、文件路径、术语或实际声明。先尝试本地确定性解析；只有可产生独立验证结果的未识别结构才提交批次。模型只返回严格枚举分类；本地验证通过的结果仅用于显示，不新增源码写回权限。
- 按项目与定义指纹持久保存分类结果及已尝试记录，跨重启/模型切换避免重复付费；支持暂停、继续、撤销显示，拒绝不确定、动态和超界结果。已取消或可能已计费的请求不自动重试。
- English: exact rich mixed-text/math macro and verb preview repair; optional endpoint-consented redacted structural classification with bounded local proof and immutable display-only cache. No model-generated TeX, source edits or automatic repeat of consumed requests.

# 0.3.4

- 修复导言区、宏定义、引用样式、图片路径与排版控制命令被自动宏预览误当作正文显示的回归；默认纯中文、左右对照和上下对照均不占用阅读空间。仅在显式源码或诊断模式查看原文。
- 宿主仅允许真正阅读区内的宏调用进入预览、推荐及翻译操作；结构性声明仍用于解析，而不是发送给模型。真实正文、学术元数据、公式、图表、历史译文与安全编辑机制保留。
- 区分仅导言区引用的文件与正文包含文件；隐藏可静态证明的无效条件分支与文档结束后的非阅读内容，保留真实学术元数据和宏解析证据。图表、单元格及图注的宏编辑保留安全本地参数操作，不请求翻译；既有草稿仍可恢复。
- English: restore clean reading in all layouts; block hidden declaration/formatting macro previews, recommendations and requests at the host, keeping semantic parsing and visible content intact.

# 0.3.3

- 静态可证明的自定义宏默认本地识别与内联预览；独立动态定义不再一概否定不受影响的安全宏。无法证明作用范围、任意动态宏及未知结构仍保守保留。
- 安全宏在原出现位置显示固定名称、文本格式及数学预览，不再要求逐个先配置参数数量；提供推荐规则的一键采用及可核验的选择性批量操作。原始源码、翻译缓存、已保存草稿及独立写回校验保持。
- 补齐固定来源的离线 MathJax enclose/braket 扩展资源，并改进无外部 API 的宏预览模拟示例。
- English: default local proven macro projections at the exact occurrence, narrower static dependency hazards with conservative unsupported fallback, and one-click safe recommendations rather than manual technical configuration.

# 0.3.2

- 支持显式选择中文源文→英文镜像或英文源文→中文镜像，中文与英文明确标识，并排阅读中文在左、英文在右。方向切换先恢复精确缓存，不自动整篇请求；保留旧英译中缓存键。
- 编辑译文时明确选择“仅保存译文”（本地人工校正，不改源、不请求反向 API）或“同步原稿”（生成源文修改建议并确认）。宏参数同样可独立人工校正。
- 原稿修改策略可选择同步另一侧或仅修改原稿；人工校正及旧译文在源变化时独立保留并标记未同步，无法核实的数据以历史内容复制，避免旧保护标记套用新值。
- English: explicit source-to-target direction, direction-isolated memory, local-only author correction or confirmed semantic source proposals, source-only edit policy, and retained stale translations with exact source bindings.

# 0.3.1

- 中文修订框优先载入当前参数已验证的中文译文；明确保留已有草稿，无译文时提示按需翻译，不将英文当作中文。
- 保存、撤销、重做或重新打开时，自定义纯文本宏仅从精确本地翻译记忆恢复当前参数译文；未命中不自动请求模型。保留原始参数写回和冲突保护。
- English: prefill the Chinese revision editor with the verified current argument translation, preserving existing drafts. Restore matching persisted macro previews after undo, redo, and reload without sending new API requests.

# 0.3.0

- 新增宏兼容工作台，自动识别声明及候选本地预览；用户明确确认规则，按项目及声明签名指纹持久化，支持停用、撤销、失效重新确认。
- 安全数学、文本/格式、排版和结构预览；只有用户明确选择翻译纯文本参数时才进入既有授权服务和缓存流程。
- 独立证明的参数目标支持精确局部编辑，保留原始宏壳、其他参数和源码；先生成建议，再明确确认，草稿单独持久化并防止跨版本/跨窗口陈旧写回。
- 不执行任意 TeX 或外部命令，未定义、动态、歧义及复杂受保护参数保守只读。原有翻译缓存与源码映射不因预览规则而改变。

# 0.2.9

- 支持静态零参数数学别名引用安全已声明的单参数宏及有界混合参数别名链，仍保留原 LaTeX 与翻译缓存身份。
- 区分独立字面 `\newif` 开关声明和实际顶级条件：开关声明不再误屏蔽无关数学宏，不执行条件分支，动态/重复/不明确的定义仍保守回退。
- English: resolve safe mixed-arity math aliases and distinguish literal `\newif` declarations from actual conditionals without executing TeX or changing translation-memory identity.

# 0.2.8

- 扩展明确声明的安全单参数数学宏的显示投影，例如 `\newcommand{\ve}[1]{\boldsymbol{#1}}`；支持嵌套字形和重音、有限宏引用，以及明确声明的数学运算符。行内和独立公式共享投影，已声明且可验证的本文件公式仍按原始 LaTeX 局部编辑。
- 明确打开的论文工程支持从主导言区和安全的本地字面 `\input` 文件继承显示宏。导言变动刷新预览；继承仅用于显示，不改变正文解析、翻译缓存或写回验证。
- 未定义、重复或动态定义及不支持的参数结构不会被推测或执行。保留原源文及安全回退。
- English: render explicitly declared one-argument mathematical aliases and literal operator names, including bounded project-preamble inheritance, without changing source TeX or translation-cache identity.

# 0.2.7

- 网页视图重新连接、草稿恢复及重新编辑时，严格保持原有目标身份；没有可靠映射证据的历史草稿继续作为只读冲突保留，不能通过待保存消息重新生成身份。
- 历史已确认中文译文恢复时同时校验源映射与保护标记身份；兼容的本地翻译记录优先复用，不将不兼容的历史译文解释为当前公式或数据。保留历史原文和手动恢复入口，不因升级批量清除缓存或主动重译历史记录。
- 完善引用环境结束命令的重定义检测，跳过真实注释和可确认的字面代码区域。保留对复杂或动态结构的保守保护。
- 清理未验证旧草稿的重复编辑控件，保留清晰的原因、复制与放弃入口；完善隔离升级和真实界面回归测试。
- English: preserve verified editor target identities through Webview reconnect and restore; validate historical author-approved translations against current source maps, retain older records, and improve safe literal-environment detection and read-only conflict presentation.

# 0.2.6

- 修复旧草稿可能指向错误公式或重复文字的问题。新草稿和已准备的科研建议分别记录源码映射与目标身份，恢复、重试及提交时校验。缺少证据的旧草稿保留供复制，禁止直接应用。
- 识别动态命令构造，保守关闭扩展包装解析。命令与环境声明扫描跳过 LaTeX 注释。局部解析预算按正文块独立计算。
- 修复首个恢复块隐藏时警告丢失的问题。并发打开同一文档时等待磁盘核验和草稿恢复。修正 simple-swizzle 锁定版本并对打包依赖进行版本检查。
- English: validate draft targets across parser changes, isolate parsing budgets, ignore commented declarations, preserve visible recovery warnings and verify bundled dependency versions.

# 0.2.5

- 局部使用 unified-latex 校验排版命令与正文参数，支持常用颜色、盒子、链接、下划线、删除线、引文环境和同文件简单单参数格式宏。保留原始 UTF-16 源码位置和局部写回校验。
- 未注册环境中的简单纯文本支持本地只读预览。文档环境损坏时按段显示原文和诊断，禁止自动翻译及写回。宏定义改变保护范围时取消旧请求并保留冲突草稿。
- 新增期刊模板解析矩阵、浏览器和隔离 VS Code 回归用例。
- English: localized formatting and macro parsing, read-only recovery for malformed documents, and regression tests for protected ranges.

# 0.2.4

- 扩展期刊模板的结构解析：识别安全的排版分组、缩进、局部排版设置、贡献段落、证明环境和常见期刊元数据，恢复分组中的正文、插图和公式，原始 LaTeX 及编辑保护保持不变。
- 扩展安全的静态数学宏显示投影：无需执行 TeX，不修改公式源码、缓存或锁定标记；不确定的宏保持安全降级。
- 密集公式/数值/引用段落使用语义类型标记与空白区域翻译；继续严格校验保护标记、数值、原文范围，有限回退，历史有效译文不自动重译。
- 新增独立的期刊模板与分段协议兼容回归样例，图表本体不调用翻译 API。
- English: improve journal layout-group and literal math-alias compatibility, and use typed anchors with whitespace-only regrouping for newly translated prose; preserve source maps, locked values, bounded fallback, existing translations and drafts.

# 0.2.3

- 修复受保护数值后孤立的句尾 `on average.` 在分段翻译中可能被省略的问题：本地明确保留平均限定语义；其余实义片段仍严格验证，不允许缺失或纯标点替代。保留原始数值、公式、结构与历史译文。
- 增加无原文、译文、密钥、路径或接口地址的协议形状诊断，定位缺失、重复、空值和标点片段；保留有限重试机制。
- English: handle the exact isolated trailing average qualifier deterministically; preserve strict substantive-gap checks and all locks. Add content-free response-shape diagnostics without changing translation-memory keys or retry bounds.

# 0.2.2

- 修复高锁密集段落中孤立句首英文定冠词 `The` 的中文省译兼容问题：只在后接保护标记且存在其他实义文字时本地处理，不再强制模型为该片段生成虚构文字。
- 保持其余实义片段 ID、数值、公式、引用、空白和源码的严格校验。失败仅允许一次既有替代协议恢复，不对已命中翻译记忆的段落重复请求；原缓存、草稿、密钥及扩展身份保持不变。
- English: fix a high-lock segmented translation edge case for an isolated leading definite article; retain strict checks for all other substantive gaps, ordered locks, stored translations, and the bounded fallback.

# 0.2.1

- 独立发行版：移除旧 PaperMirror 兼容运行时和导入依赖，使用官方独立数学渲染资源。
- 默认本地 Mock，在线请求须经指定接口的明确授权；继续保护密钥、翻译记忆、源码验证和确认。
- 新增用户数据与费用说明、支持及本地旧版迁移指南，保留原创 Logo。

# 0.2.0

- 科研工作区：三种阅读布局、双语搜索、可折叠大纲、精确引用/公式/正文定位、连续多文件论文阅读、渐进显示与可见章节请求优先。
- 受验证句子级结构化增量翻译，跨文件/版本复用完整段落与独立句子；并发控制、实际 HTTP/Token 用量统计，离线真实缓存模式，持久记忆本地备份/合并导入。
- 私人批注、项目术语库、受保护学术润色、数据一致性风险提示、LaTeX 静态诊断、只读跨版本对照。公式矩阵、安全表格兼容扩展；用户显式 LaTeX 富编辑经过本地验证、人工确认和一次 Undo，未知结构仍原生定位。
- 保守三方正文冲突合并、持久化已验证的待审阅建议、精确修订历史与定向恢复。局部写回前再次核验当前文档、草稿和操作身份。
- 本地双语 HTML/PDF 导出（无需编译 TeX，复杂公式保留源码，安全表格/有限栅格预览）；新增独立 Logo。未上架 Marketplace，不公开分发第三方资源安装包。

# 0.1.14

- 中文段落使用单一连续富文本编辑面，公式、数值和引用与正文自然排列；支持双击公式、原位编辑数据与符号，保留精确锁定标记而不显示空白芯片。
- 用户授权的行内公式、数字、符号、引用键和已验证术语编辑单独保存、验证，纯原子修改不调用模型；与中文文字混合时，AI 只生成普通英文槽的修改。一次确认、一次原生撤销，保持注释、原始结构、历史译文及冲突保护。复杂未支持结构提供精确原生源文入口。

# 0.1.13

- 修复独立及行内公式中的配对 `accsupp` 无障碍元数据泄漏，仅移除阅读投影中的已验证包装，保留数学内容、原始源码字节、缓存键与编辑保护；MathJax 错误不再伪装作成功渲染。
- 密集锁定段落改用紧凑结构化编号协议，严格校验每个片段；结构不合规时允许最多一次备用协议请求，与 429 重试共享总预算。源锁、数字及公式均在本地恢复，不能验证的译文不写入历史缓存或覆盖原文。

# 0.1.12

- 针对复杂学术论文的实际宏、数学、算法及版式兼容：静态安全零参数别名和已验证的 accsupp 数学宏仅在阅读投影展开，原始 TeX 不变；常见正文包装、局部排版指令、图内嵌算法和独立算法适配。图表及算法保留原文和本地预览。
- 可选读取源文件同名、较新的本地 aux 字面量数字标签与文献序号；未编译、脏缓冲或陈旧记录退回真实键名，不执行 TeX 也不猜编号。
- 数学 SVG、图表及伪代码采用自然阅读排版；选中复制保留公式的 TeX、表格行列及算法，隐藏控制文字、注释和无意义图片文件名。
- 密集锁定段落采用按 ID 的结构化文本片段翻译，锁定标记与固定间隔由本地恢复；普通段落仅在确切的锁序列错误时允许一次安全分段恢复，与429共用一次追加请求预算。保留已有翻译记忆、源位置和并发许可控制，不重新翻译已有合法译文。

# 0.1.11

- 首次打开论文默认 30 路并发翻译，可在固定翻译设置页独立配置 1–100 整数。所有本地 VS Code 窗口共享网络并发许可；设置下降时不取消已发请求，之后按新上限派发。进度实时显示全局并发、等候队列和限流冷却。
- 优先派发保存后改变的段落，保护版本/草稿、取消以及同内容持久翻译记录。缓存命中不获取网络许可；等同内容请求在进程内及跨窗口合并，重叠失败不会各自反复发送。
- HTTP 429 共享 Retry-After 冷却与并发收缩，至多一次自动重试；长限流或连续失败暂停，网络/超时/认证不盲目重试。成功后逐步恢复上限。同步仅恢复缺失译文，现有译文不强制重翻。

# 0.1.10

- 期刊论文阅读版式：英文单栏、双栏与模板排版命令不会改变中文镜像的连续单栏布局。识别 Elsevier、IEEE、ACM 与常用 Springer 论文结构；标题、作者机构、摘要、研究亮点、关键词、分节与附录按语义呈现。空字段及无显示内容的排版结构不占正文空间。作者机构、分类信息、图表本体及图注不进入翻译。
- 独立及行内公式按原有本地 MathJax 管线呈现；数学、图表和普通中文稿件的编辑、确认、撤销、安全校验继续有效。保持 0.1.9 的原注释与缓存保护。
- 安全识别期刊模板的 TeX Live 示例图资源；实际本地项目图优先，示例图、缺失图与不允许的外部资源区分提示。无需执行陌生 TeX 或调用翻译 API。

# 0.1.9

- 中文镜像所有阅读、编辑、公式、图表、图注、原文回退、源码查看及修改对比中隐藏实际 LaTeX 行注释和 comment 环境。隐藏锁仍保留源码位置与事务序列；转义百分号和 verbatim 等字面百分号正常显示。
- 源注释从模型输入中隔离，原始 TeX 字节、翻译记忆与缓存身份不变，不因升级重新翻译正文。含内部注释且无法安全独立改写的数学/表格目标只读；其他安全目标仍可修改及撤销。

# 0.1.8

- 图表浮动环境、直接插图和常用表格整体映射为非翻译内容；中文镜像展示真实本地 PNG/JPEG/SVG/PDF 等资源、原文图注、多子图及常见 includegraphics 参数。PDF 使用安全本地转换器，禁止网络/越界/活动 SVG；复杂内嵌绘图不自动执行。
- 三线表、普通表格、tabular/tabular*/tabularx/longtable 与常见合并单元格、数学公式、对齐和横线等适配。双击受支持单元格本地编辑 LaTeX 数据，严格验证后明确确认写回；可撤销、支持草稿恢复、安全冲突拒绝，无需翻译模型。
- 图表本体及图注不再提交翻译请求，已存在的旧图注草稿不清除；无法可靠解析的复杂格式以明确提示和源码查看降级。

# 0.1.7

- 永久本地翻译记忆，按规范化正文、锁定结构类别与语言方向匹配真实译文；独立于模型、接口地址、术语规则，跨文档、工作区、重启和窗口复用。无容量自动淘汰，成功记录原子存储，不包含 API Key；模拟译文隔离。
- 旧版局部缓存按精确历史哈希归档，依据已知历史配置匹配后无请求迁移到永久记忆。旧版源存储完全保留。
- 英文原生编辑器与中文镜像均支持单段、多段右键定向重新翻译，同一次选择的相同内容只请求一次；已有草稿及只读/冲突段落不会被覆盖。顶部「同步」只补充缺失译文，不强制全篇重译。

# 0.1.6

- 中文镜像默认沉浸式阅读态：不再在正文中铺满只读结构、已同步状态、警告或常驻段落操作；需要时展开诊断、源码及交互，重要错误和草稿仍可见。
- 本地 MathJax 渲染行内和独立数学公式。双击受支持的公式可编辑其 LaTeX 内核，确定性局部校验、确认写回、草稿恢复和原生 Undo；固定定界符、公式外内容与必要结构受到保护。
- 英文保存即时刷新变更段落，清除旧防抖任务；外部磁盘变更等 VS Code 加载确认后同步，未保存缓冲与外部改动冲突时停止队列、保留草稿，不自动覆盖。

# 0.1.5
- 修复真实 Qwen3.8-Flash 反向英文修订 HTTP 400：JSON Object 模式下英文修订和新增段落提示词显式包含 JSON object。

- 区分翻译、重译、英文修订和结构操作失败，明确显示具体错误；未翻译的英文原文不再冒充译文，禁止误编辑未生成的中文基准。
- 保留上一版译文和已有草稿；认证、配置、超时及服务错误暂停该文档翻译队列，修复密钥/设置或主动刷新后恢复。
- 增加脱敏 API 诊断输出，只记录操作阶段、状态、耗时与固定错误分类，不记录密钥、接口地址、原文或响应。

# 0.1.4

- 修复 Qwen3.8-Flash Compatible-Mode 兼容性：关闭默认深度思考，请求 JSON Object 输出，减少不兼容的可选采样参数。
- 在严格 JSON 与锁定标记验证的基础上，兼容完整 JSON 代码围栏、最终文本数组，并提供明确、脱敏的 API 失败原因。
- 强化远程 API 密钥未保存的提示，区分配置保存与真实连接验证；测试仅发送固定合成示例，保留现有 SecretStorage 和用户配置。

# 0.1.3

- 使用常驻非模态 API 设置选项卡替代逐个弹出输入框，切换窗口不会关闭表单；地址、模型和密码可一次填写。
- 新增只发送固定示例句的测试连接，并保留按地址隔离的密钥安全存储。

# 0.1.2

- 修正右上角按钮的当前 .tex 文件识别，点击直接显示中文镜像。

# 0.1.1

- 新增 VS Code 原生编辑器右上角 A/中 图标，直接打开当前 .tex 的中文镜像，无需命令面板搜索。
- 非 .tex 文件中点击可选择论文源文件；保留所有原有设置、草稿和命令。

# 0.1.0

- 恢复 PaperMirror 1.0.3 原只读兼容模式及核心业务区段。
- 独立双向中文镜像、确定性源码槽位、确认式安全回写、事务去重、同步冲突及草稿恢复。
- 显式安全新增/删除正文、多文件工程导航、原生浮动窗口。
- Mock 与 OpenAI-compatible 实际接口配置，密钥存入 VS Code SecretStorage。
- 合成 LaTeX、真实 VS Code 独立实例、TeX Live 编译测试。真实模型需配置后验证。
