<p align="center">
  <img src="public-assets/banner.png" alt="Bilingual LaTeX Studio — 双语科研写作工作台" width="82%" />
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio"><img alt="Install in VS Code from the Marketplace" src="https://img.shields.io/badge/INSTALL_IN-VS_CODE_MARKETPLACE-007ACC?style=for-the-badge&logo=visualstudiocode&logoColor=white" /></a>
</p>
<p align="center"><strong>普通用户：直接在 VS Code 插件市场安装，无需下载源码、无需 Node.js、无需编译。</strong></p>

<a name="install"></a>
## 📥 在 VS Code 中直接安装（推荐）

**不用克隆这个仓库！** 扩展免费，可通过官方 [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio) 安装；自行配置的第三方翻译服务可能另行收费。

<p align="center"><a href="https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio"><img src="public-assets/marketplace-install.png" alt="VS Code 实际扩展侧栏：搜索 Bilingual LaTeX Studio，确认发布者 Z-Top-01，点击 Install" width="96%" /></a></p>
<p align="center"><sub>真实 VS Code 扩展市场：左侧扩展图标 → 搜索插件 → 点击右侧 Install。点击图片也可打开官方安装页。</sub></p>

1. 打开 VS Code，点击左侧活动栏的 **扩展（Extensions）** 图标，或按 **Ctrl+Shift+X**（macOS：**Cmd+Shift+X**）。
2. 搜索 **Bilingual LaTeX Studio**（也可粘贴精确查询 `@id:Z-Top-01.bilingual-latex-studio`），核对发布者 **[Z-Top-01](https://marketplace.visualstudio.com/publishers/Z-Top-01)**、扩展 ID <code>Z-Top-01.bilingual-latex-studio</code>。
3. 点击插件详情页的蓝色 **Install（安装）**，完成后即可使用。

> **版本说明：** 本次文档更新时市场公开版与 GitHub 源码均为 v0.4.3。两者独立更新，市场最新版本以官方安装页为准。仅想使用插件的读者直接安装市场版即可；源码开发请跳至[开发与贡献](#-开发与贡献)。

<p align="center">
  <strong>为科研论文作者设计的 VS Code 中英双语写作工作台</strong><br />
  中英文双向阅读，在原位修改公式与实验数据，再将经过确认的改动精确写回权威 LaTeX 原稿。
</p>

<p align="center">
  <img alt="GitHub source version 0.4.3" src="https://img.shields.io/badge/GitHub_source-v0.4.3-315e9c?style=flat-square" />
  <a href="https://marketplace.visualstudio.com/items?itemName=Z-Top-01.bilingual-latex-studio"><img alt="Install from Marketplace" src="https://img.shields.io/badge/Marketplace-install-007ACC?style=flat-square" /></a>
  <img alt="VS Code Extension" src="https://img.shields.io/badge/VS%20Code-extension-007ACC?style=flat-square" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-source-3178C6?style=flat-square" />
  <img alt="MIT source license" src="https://img.shields.io/badge/Studio%20source-MIT-438263?style=flat-square" />
</p>

<p align="center">
  <a href="README.en.md">English</a> · <a href="#install">直接安装</a> · <a href="#-快速开始">安装后使用</a> · <a href="#-双语编辑">双语编辑</a> · <a href="#-翻译服务配置">API 配置</a> · <a href="#-永久翻译记忆与并发">缓存与并发</a> · <a href="#-支持范围与限制">支持范围</a> · <a href="#-开发与贡献">开发与贡献</a> · <a href="PRIVACY.md">隐私</a> · <a href="CHANGELOG.md">更新日志</a> · <a href="MIGRATION.md">本地版迁移</a>
</p>

---

> **v0.4.3｜独立科研工作区** · 不包含旧 PaperMirror 兼容运行时，采用来源明确的独立数学渲染组件。
>
> **隐私与费用提示：** 默认 Mock 演示不调用模型。明确同意所选接口后，打开/保存论文及可见章节处理缺失译文时会自动发出请求，手动重译、修订和润色也会请求；接口收到所需原文/上下文、适用术语及风格规则，API Key 仅用于认证。普通文字并未自动匿名化。接收方、处理地点和留存期取决于用户选择的服务；服务商可能收费。作者不收集译文、凭据或遥测。扩展宿主的本地翻译记忆永久保留、无自动淘汰；此版没有内置批量清除按钮。可选的 PDF 图像/导出调用本机 Poppler 或浏览器。请参阅 [隐私声明](PRIVACY.md)。
>
> **Privacy & data disclosure:** Mock makes no model requests by default. Once you explicitly consent to your chosen endpoint, opening/saving a manuscript and processing visible cache misses may automatically send required text/context; manual retranslation, revision and polishing also send requests. Applicable glossary/style rules are included; the API key is used for authentication. Prose is not anonymized. Recipient, jurisdiction, retention and fees depend on the endpoint you configure. The publisher collects no telemetry or manuscript/credential data. The extension host stores local memory indefinitely without automatic eviction; no in-app bulk deletion. Optional PDF image previews/export run local Poppler or a browser. See [Privacy](PRIVACY.md).

<p align="center"><img src="public-assets/research-demo.png" alt="左右双语论文工作台与章节大纲" width="100%" /></p>
<p align="center"><sub>0.2.1 实际 Webview 在隔离 Edge 中使用合成稿件与模拟宿主消息渲染。所有数据均为演示，无真实论文或 API 凭据。</sub></p>

## 0.3.0 的草稿兼容与解析保护

升级前保存的草稿可能使用旧解析器生成的公式或文字编号。无法核实原始目标时，工作台会保留草稿并标明冲突。请先展开并复制需要的内容，核对权威源码，再放弃旧草稿、重新编辑。此保护不会清除翻译记忆。

升级后历史已确认译文的保护标记必须与当前源码映射相符；无法核实的历史译文不会当作当前译文显示。工作台保留历史内容，先尝试复用可验证的本地翻译记忆，必要时由作者明确选择对应段落重新翻译。

动态生成命令名的文档会保守停用扩展包装解析。每个正文块单独计算解析预算。

- 支持提取常用颜色、下划线、删除线、链接显示文字和部分盒子命令的正文。颜色、网址、书签文字与引用键保持锁定。支持 quote、quotation 和 verse 环境。
- 可识别同一文件导言区中的部分单参数格式宏，例如 `\newcommand{\rev}[1]{\textcolor{red}{#1}}`。嵌套定义、条件定义、重复定义和其他文件中的宏不自动推断。
- 未识别环境里的简单纯文本可在本地只读预览。文档环境无法配对时，保留分段英文和行号提示，暂停该文档的自动翻译和写回。修正源文件后重新解析。
- 局部解析使用 [unified-latex](https://github.com/siefkenj/unified-latex)，所有写回仍按原始源码位置校验。

## 双向科研写作与编辑意图（0.3.2）

- 在工作台上方选择“英文原稿→中文镜像”或“中文原稿→英文镜像”，方向按文档保存；中文/英文原稿均是当前 TeX 的权威源文件。首次中文或混合源稿先明确选择，不由语言检测替作者选择。切换方向只恢复精确历史缓存，点击同步才生成剩余缺失译文。
- 修改镜像时选择 **仅保存译文**（纠正翻译，不修改原稿、无需反向请求）或 **同步原稿**（生成修改建议，明确确认后写入源编辑器）。原稿可在 VS Code 中直接编辑，“原稿修改”选择同步另一侧或仅修改原稿。
- 仅修改原稿、或有独立人工译文时，旧译文保留并标记未同步；选择“同步此段”才更新。源文件保护值变化时只显示可复制的历史，不把旧译文套用新公式、数值或引用；不能唯一定位的旧译文独立保留。
- 人工译文绑定当前文档、方向及准确源映射，不覆盖全局模型记忆。既有英译中缓存键不变。目标一侧不是第二个独立 TeX；真正的源改动仍以确认补丁或原生编辑为准。

## 自定义宏兼容工作台（0.3.0）

**0.3.3 简化使用：** 能经静态声明证明安全的宏默认在正文原位置显示，不需要先选宏类型、参数数目或输入规则；需要明确授权的安全候选可用推荐操作采用。自动显示不等于授予源码写回权限。不可证明的动态/重复定义或结构仍保留原文与安全提示，不能假设其含义。

**0.3.4 清爽阅读：** 导言区声明、宏定义、排版控制与引用样式默认不在正文出现，三种阅读布局均不留空块。需要时开启源码或诊断查看原始命令；受支持的真实正文宏仍本地内联展示。

**0.4.0 智能兼容：** 混合文本、格式宏及嵌套数学和字面代码可本地解析的优先正常显示。需要时点击「智能兼容」并同意使用当前 API。仅由本地验证证明存在安全显示方案的未识别宏，才发送匿名结构令牌，不发送具体正文、宏名称、参数/公式值或源文件。模型只建议有限分类，必须经本机独立验证，不能生成源码改动，也不能保证任意动态宏可显示；接受、拒绝与已尝试记录持久保留，避免重复付费。可暂停或撤销智能显示。

**0.4.1 复杂宏兼容：** 本地静态解析支持更多可选、星号和成对定界参数、有限 xparse 条件、自定义环境标题、字面代码、链接、自定义表列、行颜色与局部图文框。复杂动态 TeX 不执行；TikZ 提供有限的只读结构示意，未验证的列定义或宏不授予写回权限。

**0.4.2 宏兼容与双语编辑：** 已验证宏调用的结构、代码、引用和数学内容保持保护；可证明的自然语言参数与外围正文进入正常翻译和精确写回，不再因某个静态宏而整段只读。当前静态显示证据优先于历史兼容预览，旧规则与缓存保留；未证明的宏仍安全只读。

**0.4.3 期刊双语元数据与清洁阅读：** 在可独立证明的前导信息范围内，识别成对中英文标题、作者、单位、摘要和关键词并按当前阅读语言展示；现成对应内容不重复翻译。页眉标记、宏声明及排版控制默认保留在源码/诊断中；普通正文中未知宏不因名称相似而被隐藏。已呈现的宏不重复显示辅助卡片，未译内容提供简洁状态与按需原文入口。

<p align="center"><img src="public-assets/v0.4.3-neutral-zh.png" alt="0.4.3 清洁中文阅读" width="100%" /></p>
<p align="center"><img src="public-assets/v0.4.3-neutral-side.png" alt="0.4.3 双语期刊阅读" width="100%" /></p>
<p align="center"><sub>v0.4.3 正式候选包在隔离 VS Code 中的实际显示；稿件、作者和机构均为独立合成示例，使用本地模拟，不调用真实 API。</sub></p>


**0.3.1 体验优化：** 编辑已翻译的文本参数时，中文修订框优先使用经验证的当前译文；已有编辑草稿优先保留，无译文时明确提示。修改源码、撤销、重做或重开镜像后，如原参数有精确本地译文则自动恢复，不再点击翻译；未命中不自动调用 API。

点击镜像工具栏“宏兼容”查看本地识别的宏声明、签名、候选预览与适用范围。确认后，规则仅在当前项目和相同声明指纹下生效；定义变化须重新确认，可停用或撤销规则。规则不执行 TeX、不自动调用 API。

- 数学：静态安全的零参数、单参数及最多四参数模板、明确的可选参数，显示投影与原始源码分离。
- 文本格式/普通文本：用户选择明确的纯文本参数或字面标签；按需点击“翻译预览”才使用已授权服务，源码不变。
- 排版和结构：仅隐藏或呈现安全的本地预览，原始调用保留。
- 精确参数写回：仅已声明且独立证明的原始参数目标可编辑。先生成局部建议，再确认，保留宏壳、其他参数与现有缓存。不能可靠定位、动态/重复/条件定义、未定义宏、无显式参数或包含受保护复杂内容的参数保持只读。失败草稿单独保留，不自动重新绑定。

## 数学宏预览（0.3.0）

0.3.0 增加了安全的混合参数宏链（如零参数重音别名引用单参数字体宏）及对独立 `\newif` 条件开关声明的兼容。真实顶级条件、重复或动态定义仍保守回退；已有正文映射和翻译记忆不变。

行内和独立公式支持明确声明的安全单参数数学包装宏，例如 `\newcommand{\ve}[1]{\boldsymbol{#1}}` 与显式数学运算符。宏仅在显示时进行有界投影，公式编辑保留原始 LaTeX。未声明的 `\ve` 等名称不会被猜测或执行。

多文件论文请从主文件打开论文工程；主导言区及工程内可验证的字面 `\input` 定义可以传播到子文件预览。继承只用于显示，无法在当前文件独立验证的写回目标仍保持只读。动态路径、重复或不明确的定义保守回退。

## ✨ 为什么做这个插件？

写英文论文时，阅读、推敲逻辑与精确修改公式常常是两套工作流。复制到网页翻译容易丢失 LaTeX 标记和图表，而直接重写整段英文又可能误改实验数值、引用和数学表达式。

**Bilingual LaTeX Studio 把双语阅读和精准编辑放在同一个 VS Code 工程中。** 英文 `.tex` 始终是权威源文件，中文镜像是可编辑的工作界面，不生成另一个需要人工同步的中文论文副本。

| 能力 | 面向科研写作的设计 |
|---|---|
| **连续中文编辑** | 自然的段落阅读和编辑，不把公式、数字与空格拆成碎片文本框 |
| **原位公式与数据修改** | 双击行内公式，点击支持的数值、引用键或术语，局部修改并确认写回 |
| **永久翻译记忆** | 按内容持久化译文，同样的段落跨文件、版本、重启和模型切换复用 |
| **并发增量翻译** | 默认 30 路可调并发；保存原稿后仅处理变化的内容，支持暂停和选区重译 |
| **论文图表自然呈现** | 本地图像、常用表格、数学公式和部分算法环境；图表本体不计入翻译请求 |
| **安全双向同步** | 保护源码结构、版本和冲突校验、Diff、确认、原生 Undo，以及可恢复草稿 |

## 🚀 快速开始

如果尚未安装，请先按照上面的[插件市场直接安装步骤](#install)操作。普通用户无需安装 Git、Node.js 或 npm；扩展声明要求 VS Code 1.90.0 或更高版本（主要在 Windows 桌面验收）。

如果已安装旧 `local-research.bilingual-latex-studio`，请先按 [迁移指南](MIGRATION.md) 导出翻译记忆、保留稿件及未完成草稿并禁用旧版，再切换到公开版。不同 ID 的密钥及本地状态独立，不要同时启用两版。

打开自己的 `.tex` 文件（也可以单独下载 [合成示例 bilingual-demo.tex](examples/bilingual-demo.tex)），点击编辑器右上角 **A/中**。默认 Mock 模式无需网络或 API Key，可先验证界面和安全编辑流程；Mock 输出是演示译文，不是真实模型翻译。真实翻译请参阅[翻译服务配置](#-翻译服务配置)。

**双屏使用：** 中文镜像 Tab 右键选择 `Move into New Window`，或使用插件命令「将中文镜像移至独立窗口」，然后将独立窗口移动到另一台显示器。

## 🧭 科研工作区

中文镜像顶部提供「阅读布局」和工具侧栏，保留 A/中入口。不同扩展 ID 的翻译记忆请通过 [迁移指南](MIGRATION.md) 手动备份和导入。

| 场景 | 使用方式 |
|---|---|
| 阅读与检索 | 纯中文、左右对照、上下对照；双语搜索、章节/图表导航、折叠与可见段落优先 |
| 多文件论文 | 打开主文件的论文工程，再选择连续阅读；静态 input/include/subfile 按引用位置展开。其它文件可只读浏览与精准定位，切换对应文件后安全编辑 |
| 版本比较 | 工具栏选择旧版主 .tex；只读对比新增、删除和唯一可配对的修改，重复或移动块保守列为增删 |
| 批注与术语 | 在工具侧栏保存私人批注、项目级术语；不写入 .tex，不因术语变化自动重翻既有译文 |
| 学术润色与一致性 | 对选中段落请求英文润色建议，仍须核对 Diff；静态检查同名指标、单位、统计范围和 LaTeX 结构 |
| 公式/文献定位 | 查找本地明确引用键及其标签、BibTeX 记录或可识别数学符号出现位置；不虚构引用或公式定义 |
| 冲突与恢复 | 非重叠且可验证的三方正文合并提供独立确认；重叠、结构歧义或过时基准仍保护草稿。修订历史可在精确匹配修订后文档时定向还原 |
| 英文结构富编辑 | 已验证普通段落可显式增删移公式、数据、引用；本地检查并确认整段局部补丁。含未知宏、标签或注释的复杂段落仍使用原生定位 |
| 离线及备份 | Studio 的离线模式只读取可验证的本地译文，未命中不发 API 请求；备份由用户选定本地 JSON 导出，导入合并、不覆盖已有记录 |
| 用量统计 | 显示实际 HTTP 尝试、成功/失败/取消、缓存命中及服务商明确返回的 Token，用量缺失时不估算金额 |
| 对照导出 | 生成自包含 HTML 或使用本机受支持浏览器生成 PDF；保留已验证表格和有限安全栅格图像，复杂公式/图表以转义的 LaTeX 源码为准；不执行 TeX 或加载远程资源 |

<p align="center"><img src="public-assets/research-tools.png" alt="上下双语对照、论文研究工具、术语库、历史、离线模式、版本对比及导出入口" width="98%" /></p>
<p align="center"><sub>工作台工具侧栏：阅读、当前段落、检查与对比、项目术语、记忆与导出。</sub></p>

当输入段落能安全划分为独立句子时，新版使用一次结构化句子批量请求，保存独立对齐结果。后续仅提交缺失的新句，原有段落记录仍优先使用。旧译文不会被启发式拆分；上下文依赖或无法对齐的段落仍按整段处理，显式整段重译会绕过句子缓存。大论文按可见章节派发缺失译文，滚动或保存修改优先，不因打开整个工程立即消耗所有 API 额度。

## 🖼️ 双语编辑

<p align="center"><img src="public-assets/editor-demo.png" alt="合成论文的连续中文段落与原位公式编辑演示" width="94%" /></p>
<p align="center"><sub>演示为隔离测试中的实际渲染界面，使用合成论文内容，不含真实论文或 API 凭据。</sub></p>

可以在中文镜像中直接编辑文字，同时对公式和数值进行单独修改：

1. 在英文 `.tex` 编辑器右上角点击 **A/中**，打开中文镜像。
2. 在目标中文段落点击 **编辑中文**，直接修改中文表达。
3. 双击行内公式，输入新的 LaTeX 表达式；点击数字、符号、引用键或已识别术语进入原位编辑，点击「暂存修改」。
4. 完成该段后点击 **结束编辑**（也可使用 `Ctrl+Enter`）。查看英文前后差异并确认。
5. 使用 VS Code 的 `Ctrl+S` 将英文缓冲区保存到磁盘；可使用原生 Undo 撤销。

> **区别很重要：** 只明确修改现有公式、数值或符号时，插件执行确定性的本地编辑，不需要翻译请求。中文语义也发生变化时，模型只对普通英文文字提出修订建议；受保护内容的修改由本地验证处理。

### 图表、公式和学术模板

<p align="center"><img src="public-assets/visual-demo.png" alt="合成论文中的数学公式、本地插图和三线表渲染" width="94%" /></p>
<p align="center"><sub>合成示例的本地图表。图表本体与图注保留原文；受支持的表格单元格可直接修改。</sub></p>

支持常见学术 LaTeX 模板（如 Elsevier `elsarticle`、`IEEEtran`、`acmart` 和常见 Springer 模板的已验证结构），不论英文采用单栏或双栏，中文镜像的阅读排版独立于排版源文件；可选择纯中文、左右或上下对照。

- 独立与行内数学公式使用本地 MathJax 渲染，支持受验证数学内核的修改。
- 识别常见 `tabular`、`tabularx`、`longtable`、`xltabular`、`tabulary`、`booktabs` 三线表及常用合并单元格。双击受支持的单元格可以本地修改数据。
- 支持本地 PNG、JPEG、受限 SVG 以及通过本机 Poppler 转换的 PDF 图片，识别常用 `graphicspath` 和子图结构。
- 解析较新的本地 `.aux` 中可验证的数字引用与文献标号。编译记录失效时显示原始键名，不猜测编号。
- 多文件项目支持静态 `\input` / `\include` 导航；每个子文件通过自己的源码映射写回。

## 🔄 安全同步机制

<p align="center"><img src="public-assets/workflow.png" alt="翻译记忆、API 与用户显式修改分离的双向编辑流程图" width="96%" /></p>

- **英文源文件是唯一权威。** 镜像不是第二份 TeX 文件。英文保存后按变化的内容增量同步。
- **模型不直接写文件。** 正文修订由 Host 对原始槽位和版本重新核验。公式、实验数值、引用、标签、注释与结构受保护；明确修改受支持的保护内容需要本地检验和用户确认。
- **不猜测过期位置。** 英文与中文发生冲突时保留草稿并拒绝不安全的写回；连续编辑使用原始文档和块快照核验目标。
- **避免重复写入。** 确认操作具有唯一 ID，恢复或重复确认不会执行同一补丁两次。

## ⚙️ 翻译服务配置

<p align="center"><img src="public-assets/api-settings.png" alt="固定翻译服务配置编辑页：服务类型、Base URL、模型、API Key 与最大并发数" width="88%" /></p>
<p align="center"><sub>配置界面使用示例地址、模型和未保存密钥状态，并非真实 API 配置。</sub></p>

在中文镜像点击「设置」，或运行命令 **双语 LaTeX Studio: 配置翻译模型**。固定配置页不会像临时弹窗一样在窗口切换时消失。

| 配置项 | 如何填写 |
|---|---|
| 服务模式 | `Mock` 为离线演示；真实翻译选择 OpenAI-compatible 模式 |
| Base URL | 服务提供商给出的 **API 基础地址**（例如 `https://api.openai.com/v1`，不要额外拼接 `/chat/completions`） |
| 模型名称 | 填写服务提供商支持的准确模型标识，不是任意显示名称 |
| API Key | 通过固定配置页填写，点击保存并启用；不要写入论文、README 或 Git 仓库 |
| 请求超时 | 默认 `60000` 毫秒，可根据服务商响应速度合理设置 |
| 最大并发数 | 默认 `30`，支持 `1–100` 的整数；如果服务频繁限流，先调低至适合账户的数值 |

填写真实服务参数后，请阅读数据与费用提示，确认允许向该接口发送翻译请求，再测试连接并点击「保存并启用」。

**密钥与隐私：** 详见 [隐私与数据处理](PRIVACY.md)。API Key 按服务地址隔离，保存在 VS Code SecretStorage，不写入论文、公开配置文件或翻译记忆。连接测试只使用固定合成句子。「已安全保存」和「连接成功」是不同状态。远程模式会将需要处理的论文普通文字发送到你选择的服务商；请先确认该服务符合你的论文和团队保密要求。图表本体及被保护的数学、数值和引用内容不会作为普通翻译文字提交，但普通论文文字仍可能含机密信息，不能据此认为已自动脱敏。

已针对常见 OpenAI-compatible 请求进行适配，包含 Qwen Compatible-Mode 的 JSON 响应处理。具体模型、账户额度和服务端限流由服务商决定。可以使用你自己的兼容本地服务，例如通常在 `http://localhost:11434/v1` 提供兼容端点的 Ollama 环境（实际地址和模型以你的配置为准）。

## 💾 永久翻译记忆与并发

**为什么一份论文稍作修改后，不需要全部翻译？**

翻译记录按规范化段落内容和保护标记类别匹配，而非文件名或 API 地址。对于两份均含 100 个同样分段的文件，如果其中 50 段内容已完全匹配历史记录，且记录有效，则这 50 段直接使用本地译文；其余未命中或变化的段落才需要请求。模型与服务切换不自动清空历史，Mock 与真实译文隔离。拆分或重组段落时，缓存命中率可能变化。

| 操作 | 处理方式 |
|---|---|
| 首次打开新论文 | 优先查本地记忆；未命中才排入有界并发队列 |
| 重开同一文件或相同段落 | 复用有效的历史译文，不重复请求 |
| 修改英文后保存 | 同步受影响的段落，不强制全文重译 |
| 右键选中中英文段落重译 | 仅对明确选择的内容生成新译文 |
| API 返回 429 | 根据共享冷却时间收缩并发，普通段落请求最多一次受控自动重试，仍失败则暂停相应队列 |
| 只改显式公式/表格数据 | 本地验证与确认，不触发额外模型翻译 |

多个 VS Code 窗口共享本地并发许可和内容去重。队列可暂停、恢复，历史译文不会因失败而自动覆盖。永久记忆没有自动容量淘汰；它可能包含论文文字和译文，应仅存放在受保护的本地环境。

## 📌 支持范围与限制

- **不是任意 LaTeX 编译器。** 自定义宏、复杂无障碍数学包装、TikZ 等无法安全解释或修改的内容会降级显示或定位英文源文；不会自动执行陌生 TeX 代码。复杂独立公式的精确源码编辑需要作者亲自处理。
- **不是自动科研审稿系统。** 模型可能误译或改变语义；结构保护不能证明科学论断正确，请检查 Diff，尤其数值、比较方向和结果描述。
- **缓存以精确内容为主。** 已有段落记录保持兼容；只对可严格对齐的独立句子建立新增缓存，不猜测任意相似语句的翻译，改段落或保护结构仍可能需要新的翻译请求。
- **冲突和历史边界。** 自动合并只涉及可唯一定位、非重叠的普通正文；当前文档需要精确匹配相应修订后的全文才能恢复。公式符号索引是文本提示，非数学语义推导；历史恢复原生确认弹窗未完成自动化验收。
- **平台边界。** 桌面集成主要在 Windows VS Code 环境验证；其他平台、物理双屏、真实请求额度、提供商输出及所有期刊模板组合需要按具体环境验证。
- 英文文件保存到磁盘前，外部工具只看到旧磁盘内容。插件不会自动保存其他尚未提交的源码编辑。

## 🛠️ 开发与贡献

**仅供想修改源码或开发插件的读者。** 日常安装无需执行以下命令。

- Node.js **22.13 或更高版本**（Node.js 24 已验证）及 npm。
- 可选：Poppler（PDF 插图预览）、TeX Live（本地编译与可选测试）、Edge / Chrome / Chromium（双语 PDF 导出）。

```bash
git clone https://github.com/Z-Top-01/Bilingual-LaTeX-Studio.git
cd Bilingual-LaTeX-Studio
npm ci
npm run check
npm run build
npm run package
```

构建使用锁文件与独立官方 MathJax 资源，无需导入 PaperMirror VSIX。开发者可在 VS Code 命令面板选择 **Extensions: Install from VSIX...**，或执行以下命令安装自建版本：

```bash
code --install-extension releases/bilingual-latex-studio-0.4.3.vsix
```

本地测试：

```bash
npm run check
npx playwright install chromium
npm test
```

此前 v0.2.0 通过 183 项核心测试、29 项浏览器及兼容回归与 51 项真实 Windows VS Code 隔离集成测试；v0.2.1 独立发行版另行回归验收。物理双屏、IME 联合场景未全面验证。见 [CONTRIBUTING.md](CONTRIBUTING.md)。

```text
src/core/       LaTeX 解析、局部编辑校验、翻译协议
src/host/       同步、事务、草稿、翻译记忆、并发与限流
media/          中文镜像与 API 设置 UI
examples/       合成示例论文
fixtures/       合成夹具
scripts/        固定依赖封装、构建、打包和验证
tests/          单元、浏览器与可选桌面集成测试
public-assets/  合成界面截图和流程图
```

欢迎使用合成示例报告兼容性问题，并注明 VS Code 版本、操作步骤及错误类别。**请不要**向 Issue、Pull Request 或日志上传正式未公开论文、API Key、个人路径或私有翻译记忆。

## 🙏 许可证与致谢

Studio 自主开发源码使用 MIT（[LICENSE](LICENSE)）。项目使用原创 Logo，不冒用 PaperMirror 或微软的品牌。感谢 [PaperMirror](https://github.com/yangkaixin233/PaperMirror) 对早期工作流的启发；v0.2.1 不再包含其兼容运行时或资源。早期 v0.2.0 的源码标签和授权历史仍可追溯。

感谢 MathJax 等开源贡献者。完整来源和授权见 [第三方声明](THIRD_PARTY_NOTICES.md)，问题反馈请参阅 [支持说明](SUPPORT.md)。

<p align="center"><sub>Built for researchers, with the source as the authority.</sub></p>
