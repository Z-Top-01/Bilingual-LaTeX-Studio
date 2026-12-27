# 从本地 VSIX 迁移到 Marketplace 版本 / Migrating from a local VSIX

> 安全原则 / Safety principle: **不自动跨扩展读取或复制数据。No automatic cross-extension data copy.**

本文适用于此前安装了本地开发版 `local-research.bilingual-latex-studio`，现在希望切换到使用其他 Publisher ID 的正式发布版的用户。请先核对 Marketplace 扩展页面的 Publisher 和完整扩展 ID，而不只是显示名称。

## 中文：推荐切换步骤

1. **在旧版中确认并保存需要保留的工作。** 核对英文修改，保存已经确认的源码；对于未确认的中文草稿、公式/表格修改、注释、术语或修订记录，如有必要，请由你手动复制到自己控制的私有文件中。不要为了迁移强行确认尚未审阅的修改。
2. **使用旧版自己的备份功能。** 在中文镜像的研究工具侧栏找到“导出翻译记忆”（Translation memory export），选择只有你可访问的本地 JSON 文件。等待导出完成。这份文件可能含有未公开论文的译文；不要上传至公开仓库、Issue、聊天群或第三方服务。
3. 为避免迁移期间产生新请求，切换至 Studio 的离线模式，并关闭自动写回。关闭旧版中文镜像及浮动窗口，在 VS Code 扩展列表中禁用旧版（全局/当前 Profile，而非仅一个工作区）。如果其他 Profile 或窗口仍启用了旧版，也应关闭或禁用；随后重载相关窗口。**不要卸载旧版，也不要删除旧版存储或清空翻译记忆。** 
4. 安装 Marketplace 中经核实的正式扩展。在打开正式论文前，检查新版本是否仍处于离线模式、自动写回是否关闭。由于部分配置项名称保持兼容，新版本可能看到旧版在 VS Code 用户或工作区设置中保存的非密钥配置；这些设置不等于密钥已经迁移。
5. 在一个合成示例或经授权的本地文件中打开新版本的中文镜像，在研究工具侧栏选择“导入翻译记忆备份（保留已有记录）”（Translation memory import），选择步骤 2 **由你自己导出**的文件。导入只补充缺失的缓存记录，不覆盖新版本已有的译文。导入以后，在保持离线模式的情况下刷新镜像，核对已有译文是否命中。只有与当前内容和缓存格式兼容的记录才能复用；缺失译文不代表迁移已丢失或损坏源文件。
6. 如果今后需要联网翻译，请先核实服务地址和模型，再通过新版本的固定“配置翻译模型”页面重新安全输入 API Key。**不同扩展 ID 的 VS Code SecretStorage 相互隔离**；新版本不会读取或复制旧版 API Key。不要将密钥填入备份 JSON、配置文件、论文或日志。离线模式下无需重新配置密钥；只有你明确需要调用模型时，才关闭离线模式。

## 备份包含及不包含的内容

| 内容 | 是否由翻译记忆备份迁移 |
| --- | --- |
| 已保存、可导出的内容寻址翻译记忆（缓存键与译文） | 是；新版本在精确匹配时复用 |
| 旧版原始源码、论文、图片、PDF、实验数据 | 否；原始文件仍在原有位置 |
| API Key、登录凭据、SecretStorage | 否；须在新版本独立配置 |
| 旧版工作区草稿、待确认建议、历史修订、批注、术语表及统计 | 否；请保留旧版并按需要手动复制 |
| 未保存的内存状态、早期未迁移的历史条目 | 不保证；导出只涵盖功能所能读取的已保存翻译记忆 |

备份 JSON 使用 `bls-translation-memory` 格式，包含本地译文；**不要将它当作加密文件或完整工作区快照**。建议只导入你自己从可信本地扩展导出的文件。文件上限及条目数限制不变，无法通过人工拼接未知记录来恢复译文。

同一 VS Code 用户配置/工作区中，两版的部分命令 ID、配置项名称、Webview 类型相同，所以**不支持同时启用并操作同一论文**。若需要回退，先保存新版本已确认的修改并备份新版本翻译记忆，再关闭并禁用新版本，重载 VS Code 后重新启用旧版。不同 ID 的安装及其扩展专属存储保留独立；但如果 Marketplace 版本的 Publisher 和扩展名称与旧版完全相同，VS Code 会将其视为同一扩展的升级，而不是独立安装。需要保留两个独立安装时，请勿在这种情形下直接覆盖安装。

---

## English: recommended migration steps

These steps assume you previously installed the local development extension `local-research.bilingual-latex-studio` and the Marketplace edition uses a different publisher/extension ID. Verify the Marketplace listing's full extension ID before installing.

1. In the old extension, review and save intentionally accepted source changes. Manually preserve any unconfirmed Chinese or LaTeX drafts, notes, glossary entries, or revision records you still need. Do not accept unreviewed edits merely to prepare for migration.
2. From the old mirror's research tools sidebar, use **Export translation memory** and save the JSON in a private local location. It can contain unpublished translations. Do not upload it to a public issue, repository, or third-party service.
3. Enable Studio's offline mode and turn off automatic writeback. Close the old mirror and floating windows. Disable the old extension globally in the relevant VS Code profile(s), rather than only disabling it in one workspace, then reload the relevant windows. Do not uninstall the old extension, delete its storage, or clear its cache.
4. Install the verified Marketplace edition. Before opening a manuscript, verify that offline mode remains enabled and automatic writeback is disabled. Compatible VS Code user/workspace configuration may be visible to the new edition; this does not migrate the API key.
5. Open the new mirror on a synthetic or otherwise authorized local document. Use **Import translation memory backup (preserve existing records)**, select your own export, and refresh in offline mode to verify matches. Missing or incompatible records are not recovered by guessing; the manuscript remains unchanged. The import adds missing cache records and does not replace existing values.
6. If you want online translation later, verify the endpoint and model, and enter the API key again in the new extension's fixed settings page. Different extension IDs have separate VS Code SecretStorage; the new edition does not read or copy the old extension's API key. Do not include credentials in backups, source files, logs, or configuration files. Only disable offline mode when you intend to send requests.

The translation-memory backup contains saved content-addressed cache keys and translated values, not source files, images, credentials, pending drafts, revision history, project notes, glossary, or usage statistics. Earlier historical records not available to the export are not guaranteed to migrate. The file is private plaintext translation data, not an encrypted or complete workspace backup. Import only a file you generated from your trusted local extension.

**Do not enable the old and the new editions concurrently.** They share command/configuration namespaces and a mirror Webview type, even if the Publisher IDs differ. For rollback, close and disable the Marketplace edition first; reload VS Code and re-enable the old edition. Different extension IDs have independent installation and extension-owned storage. If the full extension ID is identical, VS Code treats the Marketplace edition as an update of that same extension, not a parallel installation. Do not overwrite the old installation if you need two independent installations.


### 宏兼容记录（0.3.0） / Macro compatibility records

兼容规则与用户输入的宏参数草稿独立保存在扩展本地存储中，按项目和源身份进行校验，不写入论文或翻译记忆文件。变更声明或参数结构后，请重新确认规则；发生身份冲突的旧草稿仍可复制、核对和明确放弃，不能自动绑定新目标。迁移现有安装时保留扩展的原有本地存储，不需要清空翻译记录。

Macro compatibility rules and parameter drafts are local, separate from manuscript and translation-memory files. Changed declarations or signatures require reconfirmation; stale drafts remain available for copying or explicit discard, not automatic rebinding. Preserve the existing extension storage when upgrading.

### 0.3.2 翻译方向及人工校正 / Translation direction and author correction

旧版未记录方向的草稿、作者译文及永久缓存仍解释为 English source → Chinese mirror。新中文原稿方向拥有独立的语义缓存与持久草稿绑定。升级保留旧记录不清空；独立人工译文与其源身份保存在工作区扩展状态，不等同于全局模型翻译记忆备份。

Legacy records without a direction remain English-source to Chinese-mirror. Reverse translation has a separate cache identity and draft binding. Preserve workspace extension storage for local correction history; ordinary translation-memory exports do not substitute for that storage.
