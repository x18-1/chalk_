# ADR 0004：课堂多 Agent 讨论引擎迁移至 Pi `@chalk/agent-harness`

> 状态：Accepted（取代 [ADR 0001](0001-langgraph-for-classroom-discussion.md)）
> 决策日期：2026-12-24
> 适用范围：Chalkboard 课堂 Discussion Session（`apps/api/src/modules/classroom-discussions/`）

## 背景

[ADR 0001](0001-langgraph-for-classroom-discussion.md) 曾引入 TypeScript LangGraph 编排课堂多 Agent
讨论的 Director/Participant 路由状态图。但随着 Chalk 主工作区全面建立在 `@earendil-works/pi-agent-core`
与自研 `@chalk/agent-harness` 之上（具备统一 `ToolRegistry`、运行预算与超时控制、上下文自动压缩、
Pi Telemetry Span 采集和原生 Tool Calling），继续维护一套独立的 LangGraph 依赖栈带来三项直接成本：

1. **双套运行时维护与依赖摩擦**：需在 `pnpm-workspace.yaml` 长期锁定 `@langchain/langgraph` 传递依赖 override，升级摩擦高；
2. **弱化的白板与课堂工具边界**：旧参与者依赖标签/JSON 数组文本解析表达白板绘图动作，难以做乐观并发版本检查（`STALE_STATE`）、按需读课（`read_scene`）、精准聚光灯（`spotlight`）和 `cue_user` 建议回复；
3. **割裂的可观测性与上下文策略**：LangGraph 轮次不走 `@chalk/agent-harness` 的 `RunControl` 与 `agent_spans` 体系。

OpenMAIC v1.2–v1.7 也已将其课堂讨论完整迁移到基于 Pi `Agent` 的 Native Director + Child 工具循环架构。

## 决策

1. **统一编排引擎**：正式取代 ADR 0001，将 `classroom-discussions` 的 Director 路由与 Participant 执行迁入 Chalk 现有的 `@chalk/agent-harness`（基于锁定版本 `@earendil-works/pi-agent-core` `1.10.0`），彻底移除 `@langchain/core`、`@langchain/langgraph` 及相关 workspace override。
2. **保持持久化权威不变**：owner-scoped PostgreSQL `classroom_discussion_sessions`、`classroom_discussion_rounds`、`classroom_discussion_messages` 与白板动作账本仍是唯一恢复权威；Pi 讨论循环仅使用单轮临时内存 `RuntimeSession`，不依赖外部图 checkpoint。
3. **Director + Child 原生工具循环**：
   - Director 通过受控 Pi 工具执行决策：`call_agent`（委派指定参与 Agent，硬约束每轮最多 8 次委派与 3 次面向学生发言上限）、`read_scene`（按需读课）、`cue_user`（交还话筒并支持附带 2–4 个建议回复）、`close_discussion`（正常结束）；
   - Participant 子运行时装配原生 Live Chalkboard 工具（`wb_read`、`wb_open`、`wb_close`、`wb_clear`、`wb_delete`、`wb_draw_*`、`wb_edit_code`）及 `read_scene`、`spotlight`，由宿主维护单调递增的板书版本号，遇到过期 `expectedVersion` 返回 `STALE_STATE` 并附最新板书状态，内置零长度线段、散点图配对序列与表格边界校验。
4. **模型能力前置检查**：调用讨论前校验所选模型是否支持工具调用；若不支持，在发起推理前直接返回明确的 `400`（`CLASSROOM_DISCUSSION_MODEL_TOOLS_UNSUPPORTED`）与可读中文提示。
5. **协议向后兼容**：对外 HTTP/SSE 事件流（`round_started`、`agent_started`、`text_delta`、`action`、`message_completed`、`awaiting_student`、`round_completed`）完全兼容既有前端和 E2E 契约，并在 `awaiting_student` 上向后兼容地支持可选 `suggestions?: string[]`。

## 结果

- Chalk 后端彻底收口为单一 Pi Agent 运行时（`@chalk/agent-harness` + `@earendil-works/pi-ai`），仓库不再存在任何 `@langchain/*` 依赖；
- 课堂讨论自然获得 `ToolRegistry` 校验、有限委派预算、上下文压缩、取消/超时控制与 Pi Telemetry Span 观测能力；
- 为 Phase 5 的「指哪问哪」、交互组件状态采样、`cue_user` 快捷回复和音画切分同步提供了直接可复用的原生工具底座。

