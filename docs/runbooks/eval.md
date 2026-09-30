# Chalk Eval 运行手册

> 文档状态：Accepted
> 实施状态：Partial
> 最后核验：2026-09-30

本文说明如何验证和运行真实 Provider eval。范围和判定规则以 [`../spec/eval-system.md`](../spec/eval-system.md) 为准。

## 1. 无 Provider 验证

以下命令已在当前 `main` worktree 验证，不需要服务、账号或模型费用：

```bash
pnpm test:evals
pnpm typecheck:evals
pnpm eval:chalkboard:orchestration --dry-run
pnpm eval:chalkboard:answer-content --dry-run
pnpm eval:chalkboard:outline-language --dry-run
pnpm eval:chalkboard:whiteboard-layout --dry-run
```

`pnpm test:evals` 只扫描当前 worktree 的 `evals/`，不执行其它 worktree 中的同名测试。

默认 dry-run 应校验 premature-END、teacher-routing、answer-content、outline-language 和数学白板场景。上游白板 fixture 全部保留，但非数学场景不进入默认 Chalk 门禁。dry-run 结果为 `skipped`，不能当作真实模型通过证据。

## 2. 环境准备

使用专门的合成数据测试账号、独立预算和非生产数据库。API 和 Web 必须来自同一个待评估版本。

```bash
# 本地 .env 默认端口为 API 3001、Web 3002；独立评估部署可使用 3101/3102
CHALK_EVAL_API_URL=http://127.0.0.1:3001
CHALK_EVAL_WEB_URL=http://127.0.0.1:3002
# 账号必须存在于上述 API 所连接的同一个数据库
CHALK_EVAL_EMAIL=eval@example.com
CHALK_EVAL_PASSWORD='...'

CHALK_EVAL_DIRECTOR_MODEL=deepseek:deepseek-v4-flash
CHALK_EVAL_PARTICIPANT_MODEL=deepseek:deepseek-v4-flash
CHALK_EVAL_JUDGE_MODEL=deepseek:deepseek-v4-flash
CHALK_EVAL_VLM_MODEL=deepseek-eval:deepseek-v4-flash-vision-exp
DEEPSEEK_API_KEY='...'
```

当前 eval-only `deepseek-eval` compatibility Provider 用于接入锁定版 `pi-ai` 尚未内置的 [`deepseek-v4-flash-vision-exp`](https://api-docs.deepseek.com/guides/vision/)，不会替换生产 `deepseek` Provider。该模型同时声明 text/image input，可用于 judge 和 VLM；凭据只从 eval 进程的 `DEEPSEEK_API_KEY` 读取。其 catalog 成本采用[官方定价](https://api-docs.deepseek.com/quick_start/pricing/)的峰值费率作为保守上界，因为实际输入、cache hit 和输出价格随 UTC 峰谷时段变化，图片会按尺寸折算为输入 token。

实际模型值必须是 Chalk 当前 Provider catalog 能解析且凭据已明确配置的 `provider:model`。judge/VLM 使用进程环境中的 eval Provider 凭据；产品 Generation Run 和完整视觉 Discussion 使用测试账号自己的 Chalk 设置或部署级 fallback，纯 director/participant Prompt 回归使用明确的 eval 模型变量和同一 Chalk Provider catalog。

本地开发环境没有预置 `eval@example.com`。非 production API 只会按 `.env` 中的
`DEV_ADMIN_*` / `DEV_USER_*` 配置自动创建开发账号；若使用专门的 eval 账号，必须先在同一数据库中创建并配置模型。账号登录失败属于评估环境配置错误，不能记录为 `CLASSROOM_OUTLINE_INVALID` 或模型质量失败。

可选 thinking 变量为 `CHALK_EVAL_<PURPOSE>_THINKING`，取值 `off|minimal|low|medium|high|xhigh|max`，默认 `off`。每个结果都会记录实际选择；不要用未记录的模型替换或自动 fallback。

## 3. Orchestration

当前 director Prompt 的路由门禁：

```bash
pnpm eval:chalkboard:orchestration

# 单案例、每案例 3 次采样、至少 3 个可用样本、70% 通过阈值
pnpm eval:chalkboard:orchestration \
  --scenario=math_quadratic_axis_drift_no_frustration \
  --samples=3 --minimum-usable=3 --threshold=0.7
```

当前 participant Prompt 的首句直接回答门禁：

```bash
pnpm eval:chalkboard:answer-content
pnpm eval:chalkboard:answer-content --scenario=opening_lecture_override_math --samples=3
```

`orchestration` 对 premature-END 计算 `endRate`，对 teacher-routing 计算 `teacherRouteRate`；`answer-content` 分别记录 `leadsWithAnswerRate` 与 `answeredAnywhereRate`。生产 Prompt seam 和生产结构化输出 parser 被直接复用。

## 4. Outline language

先启动 API 及其 Generation worker，再运行：

```bash
pnpm eval:chalkboard:outline-language
pnpm eval:chalkboard:outline-language --scenario=zh_pure_general --repeat=1 --threshold=0.8
```

每个场景通过已登录、owner-scoped Generation Run API 生成真实 outline；runner 不确认 Candidate，因此不会继续生成整堂课堂。生成模型从 Run 元数据读取，judge 模型单独记录。

## 5. Whiteboard layout 与 VLM

先启动同一版本的 API、Generation worker 和 Web。截图阶段会创建真实渐进式课堂、在真实课堂 UI 逐轮发送合成追问，并截取学生实际看到的“实时黑板”区域：

```bash
pnpm eval:chalkboard:whiteboard-capture --output-dir=evals/runs/whiteboard-screenshots
```

默认只运行数学场景。调试单场景可使用 `--scenario=math-quadratic-inequality`，需要观察浏览器时增加 `--headed`。
如果生成已完成但截图进程中断，可通过 `--scenario=<id> --generation-run=<progressive-run-id>` 复用同一 owner 下 `previewReady=true` 的合成 Run 继续截图；不得用另一个账号或真实学生的 Run。

对截图执行 VLM 量化：

```bash
pnpm eval:chalkboard:whiteboard-layout \
  --screenshots-dir=evals/runs/whiteboard-screenshots \
  --overall-threshold=0.7 \
  --critical-threshold=0.6
```

当目录中存在 `<scenario-id>-turn-<N>.png` 时，每个 checkpoint 都会独立评分并计入门禁；只有没有 checkpoint 文件时才回退到 `<scenario-id>.png`。

单张截图也可运行：

```bash
pnpm eval:chalkboard:whiteboard-layout \
  --scenario=math-quadratic-inequality \
  --screenshot=evals/runs/whiteboard-screenshots/math-quadratic-inequality.png
```

`overall-threshold` 和 `critical-threshold` 使用 0–1 表示，分别映射到 VLM 的 1–10 overall、overlap 和 rendering correctness 分数。模型必须声明 image input；文本模型会在发出请求前失败。

## 6. 结果与故障判定

结果写入被忽略的 `evals/runs/<suite>/<timestamp>/`：

- `result.json`：schema-versioned 机器结果、模型、token/cost、样本状态、指标和 provenance；
- `report.md`：脱敏人读汇总；
- 白板 capture 还保存 PNG 证据。

有 `failed` 或 `invalid` 时退出码非 0。模型调用、超时、坏 JSON、schema 越界和样本不足都是 `invalid`；必须先修复评估基础设施或增加有效采样，不能把 invalid 当成模型质量失败，也不能从分母中静默删除后宣布通过。

禁止提交 Cookie、凭据、原始 Provider 内部错误和未经审阅的真实学生数据。`evals/runs/` 默认被 Git 忽略。
