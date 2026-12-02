# 口音英语评测（specs/002-accented-english，ASR-06）

## 1. 准备评测集

数据放在 `app/eval/asr/data/`（已 gitignore，里面是会议内容，不要提交）。

从保留的录音里截片段。对方的声音在 `them.m4a`：

```sh
ffmpeg -ss 00:12:30 -t 45 -i "~/Library/Application Support/Yogurt/meetings/<id>/them.m4a" \
  -ar 16000 -ac 1 -c:a pcm_s16le app/eval/asr/data/m1-03.wav
```

每个片段在 `data/clips.jsonl` 里写一行，`reference` 是人工校对后的文本：

```json
{"id": "m1-03", "audio": "m1-03.wav", "accent": "greek", "reference": "..."}
```

目标：15–20 段，每段 30–60 秒，每种口音至少 3–4 段，并且来自不同的说话人。

## 2. 启动候选服务器

每个候选模型各起一个服务器，用不同的端口（服务器由 `app/scripts/native.sh` 编译出来）：

```sh
whisper-server  -m ggml-large-v3.bin               --host 127.0.0.1 --port 8182
whisper-server  -m ggml-large-v3-turbo-q5_0.bin    --host 127.0.0.1 --port 8181
parakeet-server -m ggml-parakeet-tdt-0.6b-v3-q8_0.bin --host 127.0.0.1 --port 8180
```

## 3. 运行

```sh
cd app
node eval/asr/run.ts --data eval/asr/data \
  --engine parakeet=http://127.0.0.1:8180 \
  --engine turbo=http://127.0.0.1:8181 \
  --engine large-v3=http://127.0.0.1:8182 \
  --prompt "Names: Giorgos Papadopoulos, Giulia Rossi. Terms: ..."
```

脚本会输出各模型的总 WER、按口音分组的 WER 和实时倍率，结果存为 `data/results-<时间>.json`。选型结论写回 spec 的"评测结果"一节。
