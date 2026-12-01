# 001 本地 LLM（:10310）

状态：approved

## 背景

Yogurt 默认用 node-llama-cpp 在进程内跑一个 GGUF 模型。我们改为使用本机 vMLX 提供的 OpenAI 兼容服务：

- 地址 `http://127.0.0.1:10310/v1`；key 由用户在 Yogurt 设置里填写，只存在本机的设置文件里，不进仓库
- 模型：`Qwen3.8-27B`（25 GB）、`Qwen3.8-Flash-Next`（97 GB，MoE）
- 10310 **按需切换模型**：同一时间只常驻一个，切换时要从 SSD 重新读入权重
- 机器：M4 Max，128 GB 统一内存

上层（`notes/`、`chat.ts`）只依赖 `src/main/engine.ts` 里的 `Engine` 接口，所以新写一个实现即可。

## 范围

- 新增 `openaiEngine`，实现 `Engine` 的 `load / unload / count / chat / preload`
- 设置界面（LLM-16 至 LLM-20），保存在 `settings.json` 的 `externalLlm`：开关、base URL、key、实时阶段模型、会后阶段模型、上下文长度。key 也可以用环境变量 `YOGURT_LLM_API_KEY` 提供。都只存在本机；测试只用假 key。改设置后重启 Yogurt 生效
- 内存与调度：保证 Flash 不和会议中的转写同时驻留

## 非范围

- 语义搜索的 embedding：继续用内置的 EmbeddingGemma（node-llama-cpp）。10310 没有提供 embedding 模型
- 改动摘要和问答的提示词

## 验收标准

### 请求

- **LLM-01** Given 外部 LLM 已开启，When 生成摘要，Then 向 `{baseUrl}/chat/completions` 发出 `stream: true` 的请求，带 `Authorization: Bearer <设置中的 key>`，`model` 为该阶段配置的模型名。
- **LLM-02** Given 服务返回 SSE 流，When 逐块到达，Then 每块文字依次传给 `onToken`，`chat()` 最终返回完整文本。
- **LLM-03** Given `ChatRequest` 里有 `maxTokens` / `temperature`，Then 分别映射为 `max_tokens` / `temperature`。
- **LLM-04** 每个请求都关闭思考模式（`chat_template_kwargs: {enable_thinking: false}`）。Given 模型仍然输出 `<think>…</think>` 或 `reasoning_content`，Then 这些内容不进入 `onToken`，也不进入返回值和笔记（兜底）。
- **LLM-05** Given 调用方触发 `AbortSignal`，Then HTTP 请求被取消，`chat()` 以 AbortError 结束。

### 错误

- **LLM-06** Given 连接被拒、401/403、5xx 或配置的模型不存在，Then 抛出 `RemoteLlmError`，`kind` 分别为 `unreachable` / `unauthorized` / `server` / `model-missing`；日志写明是外部 LLM 的问题（不含 key 和会议内容）。界面上的提示文字随设置界面一起做（见开放问题）。
- **LLM-07** Given 首 token 很慢（正在切换模型），Then 首 token 超时至少 180 s，不当作失败；首 token 之后，两个 token 间隔超过 60 s 才算卡住。

### Engine 接口的其余部分

- **LLM-08** `count(texts)` 不调用网络，返回估算的 token 数（字符数 / 3.5，向上取整），只用于切分长会议。误差宁可估多，不能估少。
- **LLM-09** `load()` 只检查 `GET {baseUrl}/models` 里有配置的模型，返回 `contextSize` 为设置值（默认 65536）。不预先加载权重。
- **LLM-10** `preload()` 不发请求，返回 0（HTTP 下无法复用 llama.cpp 的 sequence）。

### 调度与内存

- **LLM-11** Given 外部 LLM 已开启，When 正在录音，Then 不运行 `readAhead`。
- **LLM-12** 实时阶段（录音期间：问答等）和会后阶段（摘要、标题、问答）的模型分别配置；会后模型未设置时用实时模型。代码里不写死任何模型名。
- **LLM-13** Given 外部 LLM 已开启，When 切换到另一个模型（例如从实时模型换到会后模型）前，Then 先释放空闲的语音服务器（`releaseIdleSpeech`；仍在转写时它什么都不做）。摘要排在转写之后由现有队列保证。
- **LLM-15** base URL 只接受本机回环地址（`127.0.0.1`、`localhost`、`::1`）。其他地址不启用外部 LLM，并在日志里说明原因：会议内容不离开这台电脑。`remoteEngine.ts` 登记在网络访问白名单里（`catalog.test.ts`）。
### 设置界面（Settings → Recording & notes）

- **LLM-16** 有一个"Local AI server"区块：开关、服务器地址、API key（密码框）、录音期间的模型、会后的模型（下拉框，选项来自服务器的模型列表；会后模型可选"和录音期间相同"）、"Test connection"按钮、"Save"按钮。界面上的所有文字在每种界面语言里都有翻译。
- **LLM-17** 点"Test connection"后，主进程向 `{地址}/models` 请求模型列表，界面显示结果：已连接（并填充两个下拉框）、连不上、key 被拒、服务器出错、不是本机地址。没有输入新 key 时用已保存的 key 测试。
- **LLM-18** key 永远不传给界面：界面只知道"已保存了一个 key"或"key 来自环境变量 `YOGURT_LLM_API_KEY`"。保存时 key 输入框为空表示保留原来的 key；"Remove"清除已保存的 key。
- **LLM-19** 保存时由主进程校验（不信任界面）：地址必须是本机回环地址，开启时必须选了录音期间的模型；不合格时不写入，界面显示原因。保存的设置和正在使用的不同时，界面提示需要重启，并提供"Restart Yogurt"按钮；正在录音时不能重启，界面说明原因。
- **LLM-20** 区块里显示最近一次外部 LLM 请求失败的原因和时间（例如"连不上服务器"），之后有一次成功的请求就清除。

### 首次启动与模型下载

- **LLM-21** Given 启动时外部 LLM 已开启，Then 不下载内置的摘要模型（入门版和升级版都不下），检查磁盘空间时也不为它们预留，界面不出现摘要模型的下载进度和升级提示。语音模型和 embedding 模型照常下载。
- **LLM-22** Given 启动时外部 LLM 已开启，Then 设置就绪后立即通知"摘要模型可用"，排队中的摘要不等本地模型。之后关掉外部 LLM 并重启，内置摘要模型按原流程下载。已经下载过的本地模型文件不删除。

- **LLM-23（评测，`app/eval/notes/`）** 用 App 真实的摘要提示词（`enhancePrompt`，`maxTokens` 2048，`tidyNotes`），对同一批会议分别用两个模型生成摘要。记录：切换模型的加载时间、首字时间、总耗时；按每个样本预先列好的要点打分（关键事实覆盖率、`## Next steps` 里的待办覆盖率、不该出现的内容，如闲聊）。输出并排对照的报告，质量最终由人判断。结论写回开放问题 1。

- **LLM-14（压力测试，`app/eval/stress/`）** 模拟一场会议的真实负载（假数据模式用的是假转写、也不启用外部 LLM，所以不用它）：启动真实的 parakeet-server，按会议节奏每 15 秒送一段音频；会议期间每隔一段时间向实时模型提问；"会议结束"后关掉语音服务器，再让会后模型写整场摘要。全程每 5 秒记录 swap 和可用内存。通过条件：会议期间 swap 增长不超过 1 GB；每段音频在下一段到来前转写完（落后不超过一段）；所有请求成功。可以加速回放（例如 4 倍速），加速后对转写速度的要求更严。

## 已定

- 不用思考模式（2026-11-30）

## 评测结果

LLM-23，2026-12-01，合成样本 `synthetic-logistics-pilot`（15 分钟），M4 Max 128 GB：

| 模型 | 切换进来 | 首字 | 总耗时 | 事实 | 待办 | 闲聊混入 |
|---|---|---|---|---|---|---|
| Qwen3.8-27B | 36 s | 7.7 s | 37 s | 10/10 | 4/4 | 无 |
| Qwen3.8-Flash-Next | 208 s | 7.4 s | 16 s | 10/10 | 4/4 | 无 |

- 两个模型在这个样本上都满分，样本太容易，区分不出质量。
- Flash 生成快一倍多，但从别的模型切换过来要 3.5 分钟；加载期间系统可用内存从 72% 降到 24%，swap 峰值 43.7 GB（开始时 32.8 GB）。

LLM-14，2026-12-01，60 分钟会议按 4 倍速回放（合成英语音频），实时模型 27B、会后模型 Flash：**通过**。

- 转写：240 段全部按时完成，最多落后 1.15 秒（上限 3.75 秒）；大多数段在音频到达后 0.1 秒内返回。
- 会议期间：swap 从 30.5 GB 到 30.8 GB（+0.26 GB，上限 1 GB），可用内存最低 32%。5 次会中提问全部成功，第一次 51 秒（包含从 Flash 切换到 27B），之后 22–27 秒。
- 会后：parakeet-server 关掉后切到 Flash 写摘要，用时 211 秒（大部分是加载）；swap 峰值 42.8 GB，可用内存最低 26%。

## 开放问题

1. 会后摘要最终用 27B 还是 Flash？初步结果见下表；要等真实会议再定。
2. 会议中有别的程序通过 10310 请求 Flash 时怎么办？Yogurt 管不了。先在 README 里说明，不做技术处理。
