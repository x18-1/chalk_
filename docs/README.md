# Chalk 文档索引与治理规则

> 文档状态：Accepted
> 适用范围：主仓库（不含 `agents/` 实验目录）
> 最后核验：2026-08-31

本文定义 Chalk 文档的分类、权威顺序和维护方式。文档描述与代码不一致时，不能静默选择其中一份：先确认代码的真实行为，再更新相应的权威文档或明确记录偏差。

## 1. 文档状态

每篇长期文档应在标题后标明以下状态之一：

| 状态 | 含义 |
|---|---|
| `Draft` | 正在讨论，不能作为实现约束 |
| `Accepted` | 已确认的当前约束，新代码必须遵守 |
| `Historical` | 历史计划、迁移快照或交接记录，仅用于追溯 |
| `Deprecated` | 已废弃，保留用于解释历史，不得作为新实现依据 |

架构和运行手册还应标明实施状态：

| 实施状态 | 含义 |
|---|---|
| `Documented` | 规则已记录，但尚未由脚本或 CI 验证 |
| `Partial` | 部分代码或工具已经遵守，仍有已知缺口 |
| `Enforced` | 已由类型、测试、脚本或 CI 强制执行 |

`Accepted` 不等于 `Enforced`。规则已确认但工具尚未落地时，必须明确写成 `Accepted + Documented/Partial`。

## 2. 权威文档

| 主题 | 权威来源 | 当前状态 |
|---|---|---|
| 产品功能 | [spec/functional-spec.md](spec/functional-spec.md) | Draft |
| Chalkboard V1 范围 | [spec/chalkboard-v1-scope.md](spec/chalkboard-v1-scope.md) | Accepted |
| Chalkboard V1 Provider | [spec/chalkboard-v1-providers.md](spec/chalkboard-v1-providers.md) | Accepted |
| Chalkboard V1 Provider 适配结构 | [spec/chalkboard-v1-provider-architecture.md](spec/chalkboard-v1-provider-architecture.md) | Accepted |
| Chalkboard V1 课堂运行时 | [spec/chalkboard-v1-runtime.md](spec/chalkboard-v1-runtime.md) | Accepted |
| Chalkboard V1 内容生成 | [spec/chalkboard-v1-generation.md](spec/chalkboard-v1-generation.md) | Accepted |
| Chalkboard V3 渐进式课堂生成 | [spec/chalkboard-v3-generation.md](spec/chalkboard-v3-generation.md) | Accepted；稳定 Classroom 入口、最多 10 个课堂 Run 并发、单课堂逐 Scene、媒体门禁与显式发布；不含 PBL |
| Chalkboard V3 课堂讨论 | [spec/chalkboard-v3-discussion.md](spec/chalkboard-v3-discussion.md) | Accepted；V3 第二个纵向切片 |
| 课堂讨论 LangGraph 决策 | [adr/0001-langgraph-for-classroom-discussion.md](adr/0001-langgraph-for-classroom-discussion.md) | Superseded by ADR 0004；已由 Pi `@chalk/agent-harness` 取代 |
| 课堂讨论迁至 Pi Agent Harness | [adr/0004-pi-agent-harness-for-classroom-discussion.md](adr/0004-pi-agent-harness-for-classroom-discussion.md) | Accepted；取代 ADR 0001，课堂多 Agent 讨论统一使用 Pi `@chalk/agent-harness` 与原生白板/课堂工具，移除 `@langchain/*` |
| Chalkboard 教学内核与领域插件边界 | [adr/0002-chalkboard-teaching-kernel-and-domain-plugins.md](adr/0002-chalkboard-teaching-kernel-and-domain-plugins.md) | Accepted；保持 `Scene -> Action`，Beat/Checkpoint 暂不引入 |
| DeepTutor 风格学习记忆 | [adr/0003-deeptutor-style-memory.md](adr/0003-deeptutor-style-memory.md) | Accepted + Partial；L1/L2/L3、owner DAL、读写工具、受限 consolidation、后台 worker 和 memory 集成测试已实现；完整对象存储集成与运行审计仍有缺口 |
| Python LightRAG 在线检索 sidecar | [adr/0003-python-lightrag-retrieval-sidecar.md](adr/0003-python-lightrag-retrieval-sidecar.md) | Accepted；LightRAG-only，Python 仅负责受控内部索引/查询，TS 负责业务与授权 |
| Chalkboard V3–V6 路线 | [plan/chalkboard-roadmap.md](plan/chalkboard-roadmap.md) | Accepted；V4 可观测性/安全，V5 数学插件，V6 单课学习闭环；均等待主分支 Memory/Tools/Chat 生成 Scene 合并 |
| OpenMAIC v1.7 分阶段升级计划 | [plan/plan-openmaic-v1.7-upgrade.md](plan/plan-openmaic-v1.7-upgrade.md) | Accepted；播放内核迁回 Web、按需锁定引入 `@openmaic/*`、LLM-first 统一学习工作区、ADR 0004 讨论迁 Pi、深度互动、导入导出与可选 `render-service`；不含 Workbench/Editor/PBL v3 |
| 技术选型 | [architecture/tech-stack.md](architecture/tech-stack.md) | Draft；其中 `AGENTS.md` 已确认的约束优先 |
| 仓库与 package 边界 | [architecture/repository-boundaries.md](architecture/repository-boundaries.md) | Accepted |
| API 后端分层 | [architecture/backend-layers.md](architecture/backend-layers.md) | Accepted |
| Prompt 管理 | [architecture/prompts.md](architecture/prompts.md) | Accepted + Documented；新 Prompt 立即遵守，既有内联 Prompt 随所属能力迁移 |
| 第三方集成边界 | [architecture/third-party-integrations.md](architecture/third-party-integrations.md) | Accepted |
| 第三方开源许可证合规声明 | [compliance/third-party-licenses.md](compliance/third-party-licenses.md) | Accepted；记录 `@openmaic/exporter` 内置 `mathml2omml`（LGPL-3.0-or-later）、`@openmaic/importer` 与 `docx` 合规信息 |
| Chat Agent 运行时 | [architecture/agent-harness.md](architecture/agent-harness.md) | Accepted + Partial，覆盖运行生命周期、上下文管理、跨端重连和中断检测，尚未支持进程崩溃后接续执行 |
| Agent Tools 契约 | [architecture/tools.md](architecture/tools.md) | Draft；基础层、上传 `read_resource`、MCP 专用 `read_mcp_resource`、Skill Read tool 已实现，知识库/Web adapter 待后续阶段 |
| Tools 基础能力 | [spec/tools-foundation-spec.md](spec/tools-foundation-spec.md) | Draft；核心 runtime、统一 Read facade 和 MinIO 集成验证已实现，更多资源 adapter 待后续阶段 |
| Chat Inline Chalkboard Scene | [spec/chat-inline-blackboard-spec.md](spec/chat-inline-blackboard-spec.md) | Draft + Partial；Chat 只读 Scene 工具和 slide 展示已实现，非 slide 只读视图待后续完善 |
| Agent Tools 设计规格 | [spec/agent-tools-design-spec.md](spec/agent-tools-design-spec.md) | Accepted + Partial；Registry、显式装配、默认串行、显式并行与 Chat 工具执行记录已实现；动态加载、复杂调度、output schema 与跨进程恢复不属于首期门禁 |
| Agent Skills 设计规格 | [spec/agent-skills-design-spec.md](spec/agent-skills-design-spec.md) | Accepted + Partial；builtin、owner-scoped user store、metadata-only 和 references 读取已实现，对象存储迁移待后续 |
| Agent MCP 设计规格 | [spec/agent-mcp-context7-design-spec.md](spec/agent-mcp-context7-design-spec.md) | Accepted + Implemented；HTTPS proxy-only v1 已收敛 |
| Agent Subagent 设计规格 | [spec/agent-subagent-design-spec.md](spec/agent-subagent-design-spec.md) | Accepted + Implemented；单一前台 child、固定限制和审批已实现 |
| Tools 实施计划 | [plan/plan-tools-foundation.md](plan/plan-tools-foundation.md) | Draft；实现中 |
| Agent 平台首批集成计划 | [plan/plan-agent-platform-integration.md](plan/plan-agent-platform-integration.md) | Historical；Context7、Skills 和 Subagent 首批接线已完成，最终边界见各 Accepted Spec |
| Agent Tools 测试 | [runbooks/tools-testing.md](runbooks/tools-testing.md) | Accepted + Partial；单测、API 集成和 MinIO Read 集成已覆盖，质量 CI 已定义、远端首次执行待确认 |
| Chalkboard V3 发布验证 | [runbooks/chalkboard-v3-release-validation.md](runbooks/chalkboard-v3-release-validation.md) | Accepted + Partial；确定性、API 集成和 Chromium 门禁已定义，真实 Provider eval 保持人工发布门禁 |
| Chalk 教学评估系统 | [spec/eval-system.md](spec/eval-system.md) | Accepted + Partial；课堂编排、回答、大纲语言和白板评估已接入，真实 Provider 评估按需运行 |
| Chalk 教学评估运行 | [runbooks/eval.md](runbooks/eval.md) | Accepted + Partial；本地 dry-run、真实 Provider 运行和白板截图流程已定义 |
| Memory 系统分支现场 | [handoff/memory-system.md](handoff/memory-system.md) | Ready for review / merge；DeepTutor 风格三层记忆、后台 consolidation worker、工具和 Workbench 已实现 |
| 主分支最新交接 | [handoff/handoff_8-28.md](handoff/handoff_8-28.md) | Accepted；V3 合并后的 `main` 基线、平台先决工作与接手入口 |
| Tools → MCP 交接 | [handoff/tools-foundation-to-mcp.md](handoff/tools-foundation-to-mcp.md) | Ready for next phase；记录当前 Tools/Read 状态和 MCP 接手边界 |
| Chalkboard V3 分支现场 | [handoff/chalkboard-v3.md](handoff/chalkboard-v3.md) | Historical；V3 课堂运行时、渐进式生成、多 Agent 讨论、AI Live Chalkboard 与 Chromium 门禁已完成 |
| worktree 开发 | [runbooks/worktree-development.md](runbooks/worktree-development.md) | Accepted |
| 数据库变更 | [runbooks/database-development.md](runbooks/database-development.md) | Accepted |
| RAG MVP 运行 | [runbooks/rag-mvp.md](runbooks/rag-mvp.md) | Accepted + Partial；sidecar、API/Web 启动、异步索引和当前限制 |
| Docker 部署 | [runbooks/docker-deployment.md](runbooks/docker-deployment.md) | Accepted + Documented；单机 Web/API/sidecar/Postgres/MinIO Compose 部署 |
| Chalkboard V1 OpenMAIC 迁移计划 | [plan/plan-chalkboard-v1.md](plan/plan-chalkboard-v1.md) | Historical |
| Chalkboard V2 工程迁移计划 | [plan/plan-chalkboard-v2.md](plan/plan-chalkboard-v2.md) | Historical；已通过 GitHub PR #6 合并到 `main` |

当规则冲突时，优先级为：

```text
AGENTS.md 中已确认的项目约束
    > Accepted 架构决策
    > Accepted runbook
    > Draft 技术设计
    > Historical 计划和交接记录
```

## 3. 文档目录

```text
docs/
├── README.md                 # 本索引
├── architecture/            # 已接受的长期模块与依赖规则
├── agent/                    # Agent / 学科实验资料
├── spec/                     # 产品功能定义
├── plan/                     # 阶段性实施计划
├── handoff/                 # 功能分支的工作现场与交接记录
├── runbooks/                # 可执行的开发、迁移和恢复流程
├── researsh/                # 既有调研资料；保留历史拼写，暂不迁移路径
└── ...                      # 其他按主题归档的资料
```

新的分支交接记录统一放在 [handoff/](handoff/README.md)，它们不是主分支架构规范。仓库根目录的 `CHALKBOARD_OPENMAIC_HANDOFF.md` 是旧迁移分支的历史快照；`CONTEXT.md` 是产品与运行术语表，二者都不替代架构或运行手册。

## 3.1 近期调研资料

| 主题 | 文档 | 状态 |
|---|---|---|
| Agent 长期记忆（OpenClaw、Hermes、DeepTutor、TencentDB） | [researsh/agent-memory-systems-research.md](researsh/agent-memory-systems-research.md) | Draft；基于固定版本的一手源码/文档 |
| DeepTutor 三层记忆系统（本地 v1.6.2 快照） | [researsh/2026-08-31-deeptutor-memory-system-research.md](researsh/2026-08-31-deeptutor-memory-system-research.md) | Draft；源码、README 与许可证核验，含 Chalk Postgres/Drizzle 应用蓝图 |
| DeepTutor LightRAG 与 Chalk Python worker 集成 | [researsh/rag-deeptutor.md](researsh/rag-deeptutor.md) | Draft；基于本地源码、依赖和 README，含 LightRAG-only 集成与评估后置说明 |
| OpenMAIC v1.0.0 与本地参考快照功能对比 | [researsh/openmaic-v1.0.0-vs-local.md](researsh/openmaic-v1.0.0-vs-local.md) | Draft；基于官方 v1.0.0 README/CHANGELOG 与本地 Git 快照 |
| OpenMAIC v1 Tools、Skills、Pi Agent 与 MCP 对照 | [researsh/openmaic-v1-workbench-skills-pi-agent-research.md](researsh/openmaic-v1-workbench-skills-pi-agent-research.md) | Draft；基于本地正式版本源码、测试与文档 |

## 4. 更新规则

1. 新增长期约束时，更新对应的权威文档，不在多个计划文件中复制同一规则。
2. 行为变化和文档变化应在同一变更中完成；无法同时完成时，在文档中记录明确缺口。
3. runbook 中的命令必须在当前仓库验证。尚未实现的命令只能放在“目标状态”，不能写成可直接执行。
4. 阶段计划完成后改为 `Historical`，并链接到最终架构或 runbook。
5. 第三方版本、许可证和接口事实必须注明核验时间；升级时重新验证。
6. 不在文档中记录密钥、Cookie、令牌、真实学生数据或可恢复这些数据的信息。
7. 修改数据库、worktree、测试或发布流程时，同时检查本索引中的权威链接是否仍然有效。

## 5. 当前已知缺口

以下规则已经接受，但尚未全部由工具强制：

- 质量 CI workflow 已在当前远端 `main` 完整运行通过；仍无 formatter 门禁和自动 package 依赖方向检查。
- worktree 配置已经参数化，但尚无跨 worktree 端口/路径占用检测和完整应用栈编排。
- 集成测试会校验、创建并 migrate 专用数据库，但尚不自动重建或销毁测试数据库。
- Chromium E2E 的隔离 Web/API、数据库和对象存储流程已在远端 `main` 运行通过；Firefox/WebKit 矩阵暂不属于 V3 门禁。
- 既有 API route 中仍有 schema、业务编排和 adapter 调用混在同一文件的情况。

这些缺口按各 runbook 的目标状态和实际开发需要逐步收敛。
