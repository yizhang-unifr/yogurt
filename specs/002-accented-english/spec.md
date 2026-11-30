# 002 口音英语转写

状态：draft

## 背景

会议语言主要是英语，但很多人口音较重（希腊、意大利等欧洲国家）。现状（English only 模式）：

- 实时：Apple SpeechAnalyzer 出即时文字，Parakeet TDT 0.6B v3 做稳定转写
- 后备：Whisper large-v3-turbo q5_0
- 录音保留在 `<profile>/meetings/<id>/me.m4a` 和 `them.m4a`（两条音轨分开）。已开启"保留录音"

机器是 M4 Max、128 GB，算力不是约束，按准确率选模型。

## 范围

- 语言固定为英语，不做语种检测
- 会后用更准的模型对保存的录音再转写一遍，替换实时版本
- 评测集和 WER 评测脚本，用数据来选模型

## 非范围

- 实时阶段换模型
- 说话人分离（现在按 me/them 音轨和通话软件显示的名字区分）

## 验收标准

- **ASR-01** Given 语言设置为 English，When 转写任何片段，Then 请求带 `language=en`，不调用语种检测（LID）服务器。
- **ASR-02** Given Apple Silicon 且内存 ≥ 64 GB，When 会后转写保存的录音，Then 使用评测胜出的模型（预期是 `whisper-large-v3` f16），catalog 中有该模型的条目，并固定 sha256。
- **ASR-03** 实时阶段仍用 Parakeet。会后转写完成后，会议的转写片段整体替换为会后版本；摘要基于会后版本生成。
- **ASR-04** Whisper 的提示词包含参会人名字、邮箱推出的公司名，以及 Settings → Jargon 中的词。
- **ASR-05** 会后转写失败时，保留实时版本，界面提示，不丢数据。
- **ASR-06（评测，`app/eval/asr/`）** 在评测集上按口音分组计算语料级 WER。选型结论和各组 WER 写回本文件的"评测结果"一节，作为基线。之后的改动不得让任何一组比基线差 2 个百分点以上。

## 评测设计

- **评测集**：从真实会议的 `them.m4a` 里截 15–20 段，每段 30–60 秒，覆盖不同口音的说话人；人工校对出参考文本。音频和文本含会议内容，**不入库**，放在 `app/eval/asr/data/`（已 gitignore）。
- **清单格式** `clips.jsonl`，每行一个片段：
  ```json
  {"id": "m1-03", "audio": "m1-03.wav", "accent": "greek", "reference": "..."}
  ```
- **候选**：Parakeet v3、whisper large-v3-turbo q5_0、whisper large-v3 f16，可选 large-v2。
- **WER**：小写、去掉标点（保留词内撇号）后按词计算编辑距离。分组 WER = 该组错误数之和 / 参考词数之和，不是各片段 WER 的平均。
- 同时记录每个模型的实时倍率（音频时长 / 转写耗时）。

## 评测结果

（待测）

## 开放问题

1. 评测片段由谁截、谁校对？截取可以用 `ffmpeg -ss <start> -t <dur> -i them.m4a -ar 16000 -ac 1 clip.wav`。
2. 会后再转写要不要等到"电脑空闲时"才跑，以免和别的工作抢 GPU？
