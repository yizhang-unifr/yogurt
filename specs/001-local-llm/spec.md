# 001 本地 LLM（:10310）

状态：draft

## 背景

Yogurt 默认用 node-llama-cpp 在进程内跑一个 GGUF 模型。我们改为使用本机 vMLX 提供的 OpenAI 兼容服务：

- 地址 `http://127.0.0.1:10310/v1`；key 由用户在 Yogurt 设置里填写，只存在本机的设置文件里，不进仓库
- 模型：`Qwen3.8-27B`（25 GB）、`Qwen3.8-Flash-Next`（97 GB，MoE）
- 10310 **按需切换模型**：同一时间只常驻一个，切换时要从 SSD 重新读入权重
- 机器：M4 Max，128 GB 统一内存

上层（`notes/`、`chat.ts`）只依赖 `src/main/engine.ts` 里的 `Engine` 接口，所以新写一个实现即可。

## 范围

- 新增 `openaiEngine`，实现 `Engine` 的 `load / unload / count / chat / preload`
- 设置：开关、base URL、key、实时阶段模型、会后阶段模型。key 存在本机 profile 的设置文件里；测试只用假 key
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

- **LLM-06** Given 连接被拒、401 或 5xx，Then `chat()` 抛出可区分的错误（`unreachable` / `unauthorized` / `server`），界面提示检查 vMLX，而不是"内存不足"。
- **LLM-07** Given 首 token 很慢（正在切换模型），Then 首 token 超时至少 180 s，不当作失败；首 token 之后，两个 token 间隔超过 60 s 才算卡住。

### Engine 接口的其余部分

- **LLM-08** `count(texts)` 不调用网络，返回估算的 token 数（字符数 / 3.5，向上取整），只用于切分长会议。误差宁可估多，不能估少。
- **LLM-09** `load()` 只检查 `GET {baseUrl}/models` 里有配置的模型，返回 `contextSize` 为设置值（默认 65536）。不预先加载权重。
- **LLM-10** `preload()` 不发请求，返回 0（HTTP 下无法复用 llama.cpp 的 sequence）。

### 调度与内存

- **LLM-11** Given 外部 LLM 已开启，When 正在录音，Then 不运行 `readAhead`。
- **LLM-12** 实时阶段（会议中问答）和会后阶段（摘要、标题）的模型分别配置，默认都是 `Qwen3.8-27B`。
- **LLM-13** Given 会后阶段模型是 Flash，When 会议结束，Then 等最终转写完成、whisper-server 退出后，才发出第一个摘要请求。
- **LLM-14（压力测试，`app/eval/`）** 用 fake capture 回放 60 分钟会议：每 5 秒记录 `memory_pressure` 和 swap。通过条件：swap 不持续增长，且没有出现 `live-paused`。

## 已定

- 不用思考模式（2026-11-30）

## 开放问题

1. 会后摘要最终用 27B 还是 Flash？用同一批会议对比摘要质量和耗时后再定。
2. 会议中有别的程序通过 10310 请求 Flash 时怎么办？Yogurt 管不了。先在 README 里说明，不做技术处理。
