# Chalk Eval 系统

> 文档状态：Accepted
> 实施状态：Partial
> 最后核验：2026-09-30

本文定义真实模型评估与确定性测试的边界、课堂评估范围，以及可作为发布证据的结果契约。

## 1. 目标与非目标

Eval 用来量化真实 Provider 下无法由普通单测稳定证明的行为，包括课堂多 Agent 路由、回答质量、课程语言约束和白板视觉可用性。单元、集成和 E2E 测试仍负责状态机、权限、数据隔离、schema 和渲染契约；eval 不能代替它们。

当前分两阶段：

1. 第一阶段接入适用于 Chalk 的课堂评估，并接到 Chalk 的实际生产路径和 Provider 层。
2. 第二阶段增加 Chalk 自身的教学法、学习闭环和长期成长评估；其量表与场景另行确认后实施。

PBL 不在 Chalk 当前产品范围，不迁移、不执行，也不计入覆盖率。不得为了通过 eval 在 Chalk 中引入 PBL 运行时代码。

## 2. 第一阶段套件

| 套件 | 来源 | Chalk 被测路径 | 核心量化指标 |
|---|---|---|---|
| `chalkboard/orchestration` | `eval/orchestration` | 当前 Classroom Discussion Prompt registry 与结构化输出 parser | 未解决问题的 END 率、Teacher 路由正确率 |
| `chalkboard/answer-content` | `eval/orchestration/answer-content` | 当前 Classroom Discussion participant Prompt 与输出 parser | 首句直接回答率、完整回答率 |
| `chalkboard/outline-language` | `eval/outline-language` | 当前 Generation Run outline；真实生成通过 owner-scoped API | language directive judge 通过率、invalid 样本率 |
| `chalkboard/whiteboard-layout` | `eval/whiteboard-layout` | 当前课堂页和实际 Chalkboard renderer；截图由 Playwright 获取 | readability、overlap、rendering correctness、content completeness、layout logic、overall |

白板 fixture 全部保留用于追溯，但 Chalk 第一批学科只做数学，因此默认门禁只选择 `math` 标签。其他学科必须显式选择，当前结果不得汇入数学发布门禁。

## 3. 真实接入边界

```text
synthetic fixture
    -> authenticated Chalk API
    -> owner-scoped product generation / discussion
    -> real Classroom UI when visual evidence is required
    -> screenshot
    -> offline judge or VLM through Chalk pi-ai Provider catalog
    -> strict parser
    -> result.json + report.md
```

- 需要数据库、课堂状态或 UI 的完整产品生成与讨论必须通过已认证 API，沿用数据访问层 owner 校验；eval 不增加绕过 owner 校验的公共端点。纯 Prompt 回归可以调用生产共享的 Prompt/parser seam 和离线 Provider adapter，但不得读取业务数据或复制一份 eval-only Prompt。
- 离线 judge/VLM 复用 `@earendil-works/pi-ai` 的 Chalk Provider catalog，并使用明确的 eval 模型配置。VLM 模型在调用前必须声明 image input 能力。
- generation、director、participant、judge、VLM 的 `providerId`、`modelId` 和 thinking level 分别记录，不用一个含混的“model”字段代替。
- fixture 只能包含合成学生输入。结果不得保存 Cookie、密钥或可识别学生的信息。
- 文本 eval 可通过显式的本地环境配置注册 OpenAI-compatible 网关；配置不读取其他 owner 的凭据。网关价格未知时，零成本 catalog 估计不代表真实费用。

## 4. 可量化结果契约

每次执行必须写入被 Git 忽略的 `evals/runs/<suite>/<timestamp>/result.json`。结果至少包含：

- schema 版本、suite、开始/完成时间和 `passed | failed | invalid | skipped` 总状态；
- 总样本、可用样本、通过、失败、invalid 数和 `passRate`；
- 每个场景、每次采样、耗时、指标、错误代码、模型和 token/cost 用量；
- 上游仓库名、固定 commit、MIT 许可证、原始路径、场景 SHA-256 和适配说明。

以下规则强制执行：

1. 模型调用、超时、解析或 schema 错误是 `invalid`，不能计为通过或普通失败。
2. 可用样本少于套件设定的最小值时，场景和整次运行都是 `invalid`，`passRate` 为 `null`；零样本不能产生 0% 并继续参与阈值判断。
3. judge/VLM 只接受一个 JSON 对象（允许单个 `json` code fence），字段、类型和数值范围必须通过严格 schema；不自动修补坏 JSON。
4. `--dry-run` 只验证配置和场景选择，状态为 `skipped`，不能作为发布通过证据。
5. 执行进程的退出码：全部通过为 0；存在 failed 或 invalid 为非 0；即使满足最少可用样本数，只要出现 invalid 样本，场景和整次运行仍标记为 invalid。dry-run 成功为 0，但报告明确标记 skipped。

## 5. Fixture provenance

第一阶段固定来源：

- Repository: 记录在每次结果的 provenance 中
- Commit: `1466a55eef9e31e229a0e2e60a0811020d7b06e2`
- Describe: `v0.3.1-8-g1466a55e`
- License: MIT

迁移 fixture 时尽量保持原始内容；适配 Chalk 数据结构、API、Prompt 或指标的变化必须写入套件 provenance。Prompt 仍以 Chalk Prompt registry 的英文/中文配对版本为准，运行时只读英文版。

## 6. 当前实施状态

已实施：四个第一阶段套件的场景、CLI、生产路径接线、公共结果契约、严格 judge 解析、文本与
image+text 模型 adapter、结果报告、独立类型检查和确定性测试。真实白板 capture 经已认证的
Generation Run、Discussion API 和实际课堂 UI 取证，不使用 eval-only 生产路由。

2026-09-01 使用 `deepseek-v4-flash` 与
`deepseek-v4-flash-vision-exp` 的定向验证结果：participant 翻页能力边界与开头直答回归均为
3/3 通过；`zh_pure_general` outline 为 3/3 通过、0 invalid；
`math-quadratic-inequality` 白板仍为 1/3 checkpoint 通过，未达到发布门禁。该白板样本的均值为
readability 8.67、overlap 10、rendering correctness 8.67、content completeness 5.67、
layout logic 7、overall 6.67。当前已解决主要重叠与坐标缩放问题，剩余失败集中在内容完整性和
函数图履约，不得将该结果描述为第一阶段全部通过。

进行中：提升白板数学内容完整性与函数图履约，随后重新执行完整第一阶段场景集。第二阶段
Chalk-native eval 尚未定义为发布门禁。
