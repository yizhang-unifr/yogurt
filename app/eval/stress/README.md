# 会议负载压力测试（specs/001-local-llm，LLM-14）

模拟一场会议的真实负载，检查内存和转写速度：

1. 启动真实的 parakeet-server，按会议节奏每 15 秒送一段音频（可加速）。
2. 会议期间每隔 `--ask-every` 分钟向实时模型提一个问题，和转写同时进行。
3. "会议结束"后关掉 parakeet-server，再让会后模型写整场的摘要。
4. 全程每 5 秒记录 swap 和系统可用内存。

通过条件：会议期间 swap 增长不超过 1 GB；每段音频在下一段到来前转写完；所有请求成功。

## 准备

```sh
cd app
node scripts/native.mjs          # 编译 resources/bin/parakeet-server
```

Parakeet 模型：从 `catalog/catalog.json` 的 `parakeet.url` 下载，用 `parakeet.sha256` 校验。

会议音频（16 kHz 单声道 WAV），例如用 macOS 的 `say` 读一段英文会议稿：

```sh
say -v Samantha -f meeting.txt -o meeting.aiff
ffmpeg -i meeting.aiff -ar 16000 -ac 1 -c:a pcm_s16le meeting.wav
```

音频会循环播放，直到凑够 `--minutes`。

## 运行

```sh
YOGURT_LLM_API_KEY=<key> node eval/stress/run.ts \
  --server resources/bin/parakeet-server --model <parakeet.bin> --audio meeting.wav \
  --llm http://127.0.0.1:<port>/v1 --live <实时模型> --after <会后模型> \
  --out <结果目录> --minutes 60 --speed 4
```

结果写在 `<结果目录>/stress.json`；通过时退出码为 0，不通过为 1，并列出原因。
