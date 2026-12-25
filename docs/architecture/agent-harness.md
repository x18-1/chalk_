# Chat Agent 运行时

> 状态为 Accepted，实施范围为 Partial。适用于主工作区的通用 Chat。

## 依赖和职责

以 [Pi v1.10.0](https://github.com/earendil-works/pi/tree/v1.10.0/packages) 为对照。
参考 coding-agent 的 [会话装配](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/agent-session.ts)
和[压缩边界](https://github.com/earendil-works/pi/tree/v1.10.0/packages/coding-agent/src/core/compaction)。
Chalk 无需启动 CLI。模型目录、密钥、owner、学生审批和教学 Prompt 由 API 管理。
`packages/agent-harness` 实现 Pi 循环、会话接口、上下文策略和工具执行。Drizzle 只在 API 中使用。
[Pi MCP 适配](../spec/agent-mcp-context7-design-spec.md) 保留网络策略和权限门，旧独立 SSE Transport 停用。
Chat 与课堂多 Agent 讨论均用 SSE 并统一遵守 [ADR 0004](../adr/0004-pi-agent-harness-for-classroom-discussion.md)。

## 一次请求经过哪些模块

| 位置 | 职责 |
|---|---|
| `apps/api/src/agent/runtime-manager.ts` | 打开会话，维护当前进程的实例，关闭资源 |
| `apps/api/src/agent/create-harness.ts` | 装配主教师与子 Agent。分别从 `user-models.ts`、`user-tools.ts`、`approval-broker.ts` 获取用户模型、工具与审批能力 |
| `packages/agent-harness/src/execution/` | `submitRun` 处理受理结果、准备、续租、取消和结束，`run-events.ts` 合并相邻增量 |
| `packages/agent-harness/src/runtime/` | 驱动 Pi Agent 循环，处理消息、取消和用量 |
| `packages/agent-harness/src/context/` | 按请求计算预算、选择参考资料、压缩历史、构建模型输入 |
| `apps/api/src/agent/context/teaching-context.ts` | 从已授权的 Memory 服务读取教学记忆，按学生本轮问题筛选并排序 |
| `apps/api/src/db/dal/` | 在 PostgreSQL 内执行 owner 校验、事务、租约隔离和持久化 |

`execution/run-scope.ts` 通过 AsyncLocalStorage 传递运行、用户和会话三个标识，供异步工具、存储和 Trace 关联使用。
它不授予权限，也不会把这些标识发送给模型。模型输入由 `context/context-manager.ts` 管理。

## 学生离线时发生什么

1. Web 向 `POST /chat/:id/stream` 提交消息及本次发送的 UUID `requestId`。服务端先授权，
   按会话串行受理。同 ID 同输入只订阅已有结果。改动输入或在同一会话提交另一个活动请求返回 409。
   兼容不传 ID 的旧客户端，但它们无法安全重试 POST。
2. API 执行模型和工具，向 `agent_run_events` 写入单调递增的序号。相邻的同类文本增量按时间和长度合并。
   每个订阅独立读取，关页只释放订阅。工具审批有超时，离线不会自动同意。显式停止走 `POST /chat/:id/abort`。
   审批与停止携带页面当前的 `runId`，旧页面不能操作新一轮。旧客户端未传标识时兼容当前活动轮次。
3. 重新进入时，`GET /chat/:id/messages` 返回已开始的这一轮之前的历史和可选 `activeRun.id`。
   新页面从头读取本轮事件。保留了当前显示状态的页面可向 `GET /chat/:id/runs/:runId/events`
   提供 `Last-Event-ID`，仅接收后续事件。订阅和审批每次都重新检查 owner。
4. 最后一条 `result` 或 `error` 与终态同事务提交。已结束的会话直接加载原始消息历史。
   运行事件包含教学内容，按会话权限处理，随会话删除。上线前需按数据保留规则评估历史事件容量。

## 数据一致性与恢复范围

| 数据 | 约束 |
|---|---|
| `agent_sessions`、`agent_entries` | 会话绑定 owner，父子会话同 owner，追加条目时事务递增序号。一个 conversation 最多一个根会话 |
| `agent_runs` | 每个 conversation 同时只有一条未结束记录。保存请求摘要、历史起点、事件游标与租约 |
| `tool_approvals` | 以运行和工具调用标识区分审批。API 实例可从数据库读取另一实例提交的决定 |
| `agent_tool_calls` | 工具获批后先写执行意图。同一运行内重复调用 ID 无法再次派发 |
| `agent_spans` | 管理员按运行 ID 查询 Trace，保留父子关系、时间、状态和白名单属性。禁止存放题面、原始参数和上游报错正文 |

执行进程每 3 秒续约并检查取消，租约 60 秒。启动时和每 15 秒回收过期运行。
失去租约后禁止旧进程追加消息、派发新工具或提交终态。未完成的工具标记为 `unknown`，
运行以 `RUN_INTERRUPTED` 结束。最近一轮中断时，历史响应附带 `interruptedRun.id`。需核对外部结果后再决定是否重试。
数据库事务无法保证第三方调用恰好执行一次。Trace 在运行结束时写入，进程异常退出可能丢失本次 Trace。

本阶段沿用 API 进程执行，不接入 pi-durable。要求跨进程续跑、数小时等待或可靠工作队列时，
以故障注入验证候选方案的外部调用去重、租约隔离、审批重放、版本兼容和运维成本。
现有 PostgreSQL 日志支持重新订阅，不能据此推断中途重启后模型能从断点继续生成。

## 运行保护与扩展机制

`createAgentRuntime` 的 `limits` 可逐项覆盖以下默认值。

| 字段 | 默认值 | 行为 |
|---|---:|---|
| `maxTurns` | 32 | 每次 Pi 循环请求模型时计一轮，达到上限且还需继续时返回 `max_turns` |
| `maxDurationMs` | 600000 | 超时向 Pi 和扩展发出取消信号，等待协作式清理，返回 `run_timeout` |
| `maxRepeatedToolTurns` | 3 | 连续多轮工具名称、参数、模型可见结果及错误状态完全相同时返回 `repeated_tool_call` |
| `maxModelRetries` | 1 | 支持重试的 Pi Provider 在建立请求阶段使用，取值 0 至 3 |

重复检查比较整个已完成的工具批次，忽略调用 ID 和并发顺序。同一轮并行调用只计一次。
新的用户消息会重置重复计数。超出输出长度的回复以 `output_truncated` 失败，保留原始消息。
Harness 不重新执行工具，也不重放已开始输出的模型调用。模型请求的认证、限流、超时、
服务不可用和上下文超限使用固定错误码，原始错误响应不进入持久化诊断。

`hooks` 为有序的 `RuntimeHooks[]`，提供 `beforeRun`、`beforeRequest` 和 `afterRun`。
各回调接收会话 ID、轮次和取消信号，结束回调还接收状态和可选错误码。
回调仅供观察运行生命周期，每个回调最多等待 1 秒。异常或超时在 Run 上记录
`hook_failed`，扩展需主动响应取消。审批、授权和持久化仍由专用接口负责。

### 请求重试的边界

Pi 1.10.0 的 OpenAI Completions（含 DeepSeek）、OpenAI Responses、Anthropic 和 Google
流式适配器在建立模型请求时处理重试，成功开始读取流之后不会重新发起本轮请求。
`openai-codex-responses` 的 WebSocket 适配器有独立的续接恢复逻辑。Harness 为此 API
选择 Pi 的 HTTP SSE 模型传输，让重试在首个流事件前完成。这个选择独立于 MCP 和 Chat 的传输。
每个 Provider 决定哪些请求错误可重试。支持 `maxRetryDelayMs` 的 Provider 使用最长 10 秒的
服务端退避等待上限，且不超过该轮时长预算。接入新 Provider 时需核对其内部重试行为。

## 教学上下文

### 持久历史与压缩

Pi 的 `prepareRequest` 在每次推理前检查历史。预算取本地估计与可用的上次模型用量加后续消息估计中的较大值。
系统指令、工具声明、图片和对话优先占用空间。默认预留窗口的四分之一，近期消息预算也取四分之一。
本地估算按 4 个 ASCII 字符或 1 个非 ASCII 码点折合 1 个 token，图片每张估算 1,200 个 token。
分词器差异和上一轮的临时内容都会影响精度。
一次工具调用及整组结果共同保留或共同总结。摘要保留学习目标、当前任务和学科相关细节（如原文、论据、实验条件或公式），以及学生尝试、已验证结论、
误解证据和下一步，详见 [Prompt 管理](prompts.md)。只有完整摘要才能提交检查点。
模型读取最新摘要、保留的尾部及后续条目，学生历史仍读取全部原始消息。
切换小窗口时，摘要请求单独计算系统模板、JSON 编码、前段摘要和输出的预算。按时间顺序滚动总结，
每次压缩最多 32 段，单段最多输出 4,096 个 token，并受模型上限、输出预留和保留消息大小限制。
各段用量均计入本轮。写入单一检查点之前重新核算摘要、系统声明和保留消息，推理前再检查临时参考资料。
若系统与最新消息或完整工具组放不下、分段次数超限、摘要超出输出预算，返回 `context_overflow`。
压缩失败保留原始记录。估算不能替代供应商的实际分词，服务端仍可能报超限。
更小窗口或多次摘要可能损失信息，需从原始对话或授权工具核实关键细节。

### 每次推理的临时参考资料

1. 主教师在本轮第一次有预算时读取当前 owner 的记忆开关。开启后，读取活动 L3，按本轮问题选择候选。
   偏好和画像始终可候选，学习范围及近期记录需要命中主题词。当前使用中文双字和英文单词匹配，
   按匹配数量、槽位和更新时间排序，可能漏掉同义表达。Memory 模块继续负责保存、整理和显式读写。
2. 同一轮且问题未变时复用 Memory 候选。Pi 实际接收学生引导或追问且问题变化时，清空候选并重新检索。
   下轮独立读取。其他来源可声明 `refresh: "request"`。
   子 Agent 默认不继承主教师的记忆源。知识库和附件仍通过各自的授权及工具流程访问。
3. `transformContext` 在每次推理前重新计算剩余空间，包括工具返回之后。
   自动补充上限为 2,000 个估算 token，包含 JSON 转义和标签。按来源与 ID、相同正文和已有工具结果中的相同行去重。
   优先使用当前问题。若工具执行期间问题被压入摘要且尾部已没有用户发言，可按预算补回当前问题原文。
   以下各项在总预算内依次分配，超限条目整条跳过。可选来源失败会略过该来源，运行取消会终止请求。

   | 优先级从高到低 | 单项来源上限（估算 token） |
   |---|---|
   | 当前任务原文（仅当已进入摘要） | 800 |
   | 命中问题的近期记录和学习范围 | 1,100 |
   | 长期偏好 | 600 |
   | 学生画像 | 300 |

   这些来源只引用学生问题和已有记录，不自动产生掌握度判断。
4. `convertToLlm` 负责把检查点映射为模型消息。参考资料只进入请求副本的用户级 `reference_data`，
   不追加到原始对话、压缩检查点或事件流。模型回复、显式工具输出仍可能包含相关信息。
   `chalk.agent.context` 只记录基础用量、可用与已用补充预算、来源及失败数、入选和丢弃数量。

旧会话导入及回退参见[数据库手册](../runbooks/database-development.md)。
