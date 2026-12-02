# Specs：规格驱动开发（SDD）+ TDD

本目录存放本 fork 的定制需求。每个需求一个文件夹，`spec.md` 是唯一的需求来源。

## 流程

1. **写 spec**：背景、范围/非范围、验收标准（AC）、开放问题。AC 用 Given/When/Then，编号形如 `LLM-03`。
2. **审 spec**：开放问题清零（或明确推迟）后，状态改为 `approved`。
3. **红**：每条 AC 先写失败的测试，测试名以 AC 编号开头：
   ```ts
   it('OBS-02: strips Obsidian link characters from the file name', ...)
   ```
4. **绿**：写最少的代码让测试通过。
5. **重构**：测试保持绿色。
6. **追踪**：`node specs/trace.mjs` 列出每条 AC 以及引用它的测试；没有测试覆盖的 AC 会被标出来。

## 测试分层

| 层 | 在哪 | 何时跑 |
|---|---|---|
| 单元测试（纯函数、假服务器） | `app/test/*.test.ts` | `pnpm test`，每次提交 |
| 集成测试（真实 :10310） | `app/test/*.live.test.ts`，需 `YOGURT_LIVE_LLM=1` | 手动 |
| 评测（WER、摘要质量、压力测试） | `app/eval/` | 手动，结果写回 spec |

## 与上游合并

上游更新很频繁。定制代码尽量放在新文件里，通过设置开关接入，原文件只做最小改动。

上游不允许仓库里有规划文档（`app/test/noPlanDocs.test.ts`）。本 fork 只豁免顶层 `specs/`；如果给上游提 PR，PR 里不能带 `specs/` 和这个豁免。

## 需求列表

| 编号 | 需求 | 状态 |
|---|---|---|
| [001](001-local-llm/spec.md) | 本地 LLM（:10310） | approved |
| [002](002-accented-english/spec.md) | 口音英语转写 | draft |
| [003](003-obsidian-export/spec.md) | Obsidian Markdown 导出 | approved |
| [004](004-ask-tools/spec.md) | Ask 的工具（最小 harness） | approved |
| [005](005-answer-code/spec.md) | Ask 回答里的代码块和数学公式 | approved |
