# 003 Obsidian Markdown 导出

状态：approved

## 背景

`src/main/autoExport.ts` 已经实现：选一个文件夹，每个会议写一个 `.md`，变更后重写；原子写入（先写临时文件再 rename）；front matter 里只有 `yogurt-id`。文件名形如 `2026-11-30 1400 Title.md`。

要做的是让这些文件在 Obsidian 里好用：文件名能被 `[[链接]]` 引用、属性（Properties）齐全。

## 范围

- 文件名对 Obsidian 安全
- 更丰富的 YAML front matter
- 正文放全部内容：摘要、我的笔记、完整转写稿

## 非范围

- 从 Obsidian 往回同步（导出是单向的）
- 删除文件（现有设计：文件属于用户，永不删除）

## 验收标准

- **OBS-01** front matter 是合法 YAML，能被标准解析器解析，`yogurt-id` 仍在第一行（`idInFile` 依赖它）。
- **OBS-02** Given 标题含 `# ^ [ ] |`，When 导出，Then 文件名中不含这些字符，`[[文件名]]` 在 Obsidian 中可解析。
- **OBS-03** front matter 包含：`title`、`date`（ISO 8601，本地时区）、`duration`（分钟）、`attendees`（列表）、`tags`（默认 `[meeting]`，可配置）。
- **OBS-04** 含 `:`、`#`、引号、换行或前导 `-` 的标题和人名，在 YAML 里正确转义，解析后与原文一致。
- **OBS-05** 自动导出的文件不写"Recorded with Yogurt"字样，不受复制时 `includeRecordingCredit` 设置的影响。
- **OBS-06** 正文依次是：摘要、`## My notes`（有内容时）、`## Transcript`（完整转写稿，每段带说话人和时间）。
- **OBS-08** `attendees` 合并三个来源并去重（不区分大小写）：日历事件的参会人、通话窗口里看到的人（Zoom/Teams/Meet）、用户在 Yogurt 里手动添加的人。没有任何来源时写空列表 `attendees: []`。
- **OBS-09** `attendees` 中每个人写成带引号的链接 `"[[人名]]"`（Obsidian 属性里的链接必须加引号）。人名里 Obsidian 链接不允许的字符（`# ^ [ ] |`）被去掉。正文转写稿中的说话人名字保持纯文本，不加链接。
- **OBS-10** front matter 包含 `source` 和 `folders`。`source` 是 Yogurt 检测到的通话 App 名的小写（`zoom`、`teams`、`webex`；Meet 在浏览器里开，记录的是浏览器名，如 `chrome`）；手动开始的录音为 `manual`，上传的音频为 `audio-file`。`folders` 是会议在 Yogurt 里所在的文件夹名列表（一个会议可以在多个文件夹里），不在任何文件夹里时不写这个字段。
- **OBS-07（集成）** 导出到临时 vault 目录：文件存在，再次导出内容不变时文件 mtime 不变（避免 Obsidian 和同步工具反复刷新）。

## 已定（2026-11-30）

- 导出文件夹由用户在设置里选择（vault 下的一个子文件夹），路径只存在本机设置里，不进仓库
- 正文放全部内容，包括完整转写稿
- 参会人的来源（现有代码）：
  1. **日历**：开始录音时匹配到的日历事件，取其参会人（`meeting.ts`）。日历来自 macOS 日历 App（含其中的 Exchange/Outlook 账户）或 ICS 订阅链接
  2. **通话窗口**：录音期间每秒约两次通过辅助功能读取 Zoom、Teams、Meet 窗口。会后把出现过的人加入参会人（`callNames/index.ts`）。需要给 Yogurt 辅助功能权限
  3. **手动**：在 Yogurt 里编辑参会人
- 参会人写成 `[[人名]]` 链接（OBS-09）
- 增加 `source` 和 `folders` 属性（OBS-10）

## 开放问题

（无）
