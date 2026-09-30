# Chalkboard 教学评估

本目录包含 Chalkboard 的四项真实模型评估：

- `orchestration`：课堂编排
- `orchestration/answer-content`：课堂 Agent 回答
- `outline-language`：课程大纲语言
- `whiteboard-layout`：白板布局与视觉质量

fixture 由各套件 Schema 校验；执行路径、模型 adapter、严格解析和结果格式使用 Chalk 实现。

迁移 fixture 遵循上游项目的 MIT 许可证，来源信息记录在评估结果 provenance 中。

默认真实运行只使用合成输入，经 owner-scoped Chalk API 生成。judge/VLM 使用 Chalk pi-ai Provider catalog，结果写入被忽略的 `evals/runs/`。

## Commands

```bash
pnpm eval:chalkboard:orchestration --dry-run
pnpm eval:chalkboard:answer-content --dry-run
pnpm eval:chalkboard:outline-language --dry-run
pnpm eval:chalkboard:whiteboard-layout --dry-run
```

真实执行的环境、截图流程、阈值与结果解释见 [`docs/runbooks/eval.md`](../../docs/runbooks/eval.md)。
