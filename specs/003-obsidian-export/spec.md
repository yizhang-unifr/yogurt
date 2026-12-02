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
- **OBS-06** ~~正文依次是：摘要、`## My notes`、`## Transcript`~~（2026-12-02 改为分成三个文件，见 OBS-11 起）。每个文件的正文开头都是标题、日期、参会人；`_summary` 接着是摘要，`_my_notes` 是用户自己的笔记，`_transcript` 是完整转写稿（每段带说话人和时间）。
- **OBS-08** `attendees` 合并三个来源并去重（不区分大小写）：日历事件的参会人、通话窗口里看到的人（Zoom/Teams/Meet）、用户在 Yogurt 里手动添加的人。没有任何来源时写空列表 `attendees: []`。
- **OBS-09** `attendees` 中每个人写成带引号的链接 `"[[人名]]"`（Obsidian 属性里的链接必须加引号）。人名里 Obsidian 链接不允许的字符（`# ^ [ ] |`）被去掉。正文转写稿中的说话人名字保持纯文本，不加链接。
- **OBS-10** front matter 包含 `source` 和 `folders`。`source` 是 Yogurt 检测到的通话 App 名的小写（`zoom`、`teams`、`webex`；Meet 在浏览器里开，记录的是浏览器名，如 `chrome`）；手动开始的录音为 `manual`，上传的音频为 `audio-file`。`folders` 是会议在 Yogurt 里所在的文件夹名列表（一个会议可以在多个文件夹里），不在任何文件夹里时不写这个字段。
- **OBS-11** 每场会议导出为最多三个文件：`<名字>_summary.md`、`<名字>_my_notes.md`、`<名字>_transcript.md`。`<名字>` 同原来的文件名（"YYYY-MM-DD HHmm 标题"，重名时加 " (2)"）。`_summary` 总是写（它是这场会议在 Obsidian 里的主页，带属性和到另外两个文件的链接；还没有摘要时只有标题、日期和参会人）；`_my_notes` 和 `_transcript` 只在有内容时写。（2026-12-02 用户要求）
- **OBS-12** 三个文件都有完整的 front matter（`yogurt-id` 仍在第一行），另加 `part`：`summary`、`my_notes` 或 `transcript`。每个文件末尾有一行链接到同一场会议的其他文件（`[[名字_summary]]` 等，只链接存在的）。
- **OBS-13** 三个文件共用同一个 `<名字>`：选名字时，三个文件名都不能被别的会议占用，也不能是别人放在文件夹里的文件。
- **OBS-14** 标题改了，三个文件一起改名（移动原文件，链接和同步记录跟着走）。
- **OBS-15** 某部分变空（比如删光了自己的笔记）：它的文件只在 Yogurt 写下之后没被改过时才删除；改过就留着，不再更新。
- **OBS-16** 以前导出的单个文件（`<名字>.md`）：写好新的三个文件后，只在它自 Yogurt 写下之后没被改过时才删除；改过就留着。上游的原则是"文件是用户的副本，从不删除"，这里只删 Yogurt 自己写的、没人改过的旧文件和空文件。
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
