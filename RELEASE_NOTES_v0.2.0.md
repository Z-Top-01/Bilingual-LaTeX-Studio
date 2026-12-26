# Bilingual LaTeX Studio v0.2.0

## 科研双语工作区 / Research Workspace

这是一个源码版本，保留既有扩展 ID；已配置的 API、历史翻译记录和草稿不需要重新建立。

### 新功能

- **阅读与检索：** 纯中文 / 左右对照 / 上下对照，双语搜索、章节与图表大纲、私人批注；大文件可见章节优先。
- **内容复用：** 保留原段落翻译记忆，对可严格对齐的独立句子增加批量增量翻译；共享并发上限、离线读取、备份与合并导入、真实 HTTP / 已知 Token 用量统计。
- **论文工程：** 静态多文件连续阅读、多版本只读对比、文献与公式索引及源码定位。
- **科研编辑：** 项目术语、选段学术润色、数据一致性风险提示、LaTeX 静态检查、更多安全公式和表格编辑、用户显式 LaTeX 富编辑。
- **保护与恢复：** 保守的三方正文冲突合并，局部补丁确认前重新检查源码与草稿，修订历史及精确基准恢复。
- **导出与品牌：** 本地双语 HTML/PDF（表格和有限安全栅格图，复杂公式保留转义源文），新独立 Logo 与可复现界面演示图。

### 验证

183 项核心测试（其中包含本机 PDF smoke test）、29 项浏览器及兼容回归；最终候选包另通过 51 项隔离 Windows VS Code 集成测试。真实物理双屏/IME 场景及历史恢复弹窗的实际人工确认未完成自动化验证。全部测试使用合成数据、Mock 或本机模拟服务，没有向真实翻译服务发送论文。

### 取得与使用

本 Release 只提供源码。请依 [README](README.md) 导入经过固定 SHA-256 核验的官方 PaperMirror v1.0.3 本地兼容基线、构建并安装。**未公开发布 VSIX，也未上架 VS Code Marketplace。** 第三方资源授权范围见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

### English

A research-oriented upgrade with three reading layouts, an outline, bilingual search and private notes; verified sentence-level incremental translation, offline memory, import/export and usage statistics; project-wide navigation, read-only version comparison, references/formula lookup, glossary, academic polishing and static checks; conservative three-way conflict handling, explicit rich LaTeX edits, revision history, and local HTML/PDF export. This release contains source only. See the [English guide](README.en.md) for setup, privacy and limitations.
