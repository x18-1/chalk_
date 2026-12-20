# 第三方集成边界

> 文档状态：Accepted
> 实施状态：Partial
> 适用范围：`apps/api`、`apps/web`、`apps/rag-sidecar`、`packages/agent-harness`、`packages/chalkboard`
> 最后核验：2026-12-20

## 1. 总原则

Provider 专指服务端对第三方远程 API 的接入。当前 Provider 能力包括 LLM、TTS、ASR、图片、视频、PDF 处理和 Web Search，统一放在：

```text
apps/api/src/providers/
├── llm/
├── tts/
├── asr/
├── image/
├── video/
├── pdf/
└── web-search/
```

除 LLM 外，同一能力下每个供应商的入口实现放在独立文件中；实现变复杂时可以增加该 Provider 私有的辅助文件。不同能力即使使用同一个供应商，也不合并成一个跨能力的供应商文件，因为它们的输入输出、错误和生命周期可能不同。

LLM 统一使用 `@earendil-works/pi-ai` 已提供的 Provider、模型目录和调用协议，不在 Chalk 中为各个 LLM 供应商重复实现文件。`apps/api/src/providers/llm/` 负责 Pi 与 Chalk 后端的装配，并向普通业务 Service 和 `packages/agent-harness` 提供同一套 LLM 能力。

```text
Route → Service → Provider → 第三方 API
```

供应商 SDK 不应直接出现在 Route。Provider 只负责第三方请求、参数转换、结果归一化以及供应商相关的超时、轮询和错误；Service 负责产品业务流程、权限、配额、存储和任务状态。当前不为这些 Provider 新增 package。

MCP、S3/MinIO、PostgreSQL 会话存储、telemetry 等属于其他基础设施或运行时集成，不属于 Provider，继续放在各自的 `apps/api` 或 `packages/agent-harness` 位置。

## 2. 当前归属

| 能力 | 实现位置 | Chalk 产品职责 |
|---|---|---|
| LLM Provider | `apps/api/src/providers/llm/` + `pi-ai` | 装配 Pi 模型目录、用户凭据、自定义 Provider 和模型选择，供 Service 与 Agent Runtime 共用 |
| LightRAG | `apps/rag-sidecar/`（Python，内部部署单元） | LightRAG 索引、图/向量检索和结构化 references；TypeScript API 负责授权、审计和业务投影 |
| 运行生命周期、Agent 循环、工具、上下文管理 | `packages/agent-harness` | 使用 API 注入的 Pi LLM 能力，不管理 Chalk 用户凭据或 Provider 配置 |
| TTS / ASR / 图片 / 视频 / PDF / Web Search | `apps/api/src/providers/<capability>/` | 对应业务 Service 负责业务编排 |
| 浏览器原生 TTS / ASR | `apps/web` 或浏览器侧运行时 | 可出现在产品能力配置中，但不能由后端调用 |
| MCP 协议与 tool 转换 | `packages/agent-harness` | MCP server CRUD、加密配置和 owner 校验在 `apps/api` |
| Session 接口与历史 JSONL 读取 | `packages/agent-harness` | 由 API 注入 `SessionRepository`。JSONL 仅作旧会话导入源和隔离测试 fixture |
| PostgreSQL 会话、执行与事件记录 | `apps/api/src/db/dal/agent-sessions.ts`、`agent-runs.ts` | API 管理 owner、conversation 映射、父子关系、运行状态、事件序号和 Tool 调用记录 |
| Agent telemetry | `packages/agent-harness` | 用户/会话属性、持久化和管理员接口在 `apps/api` |
| LLM 凭据适配 | `apps/api/src/providers/llm/` | `DrizzleCredentialStore` 对接 Pi；它是 LLM 模块的内部 adapter，不是供应商 Provider |
| S3 / MinIO / OSS | `apps/api/src/storage/` | `UploadService` 负责编排，生产 S3 adapter 与测试 fake 实现同一对象存储接口 |
| Chalk 业务工具 | runtime 只提供 Tool 接口 | 工具实现和权限策略在 `apps/api` 或业务 package |
| 课件、播放、渲染 | 无 | `packages/chalkboard`，不进入 agent-harness |

## 3. `packages/agent-harness` 可以知道什么

允许依赖或表达：

- `@earendil-works/pi-agent-core`、`pi-ai`、`pi-telemetry`、`pi-mcp`。旧版 Pi 仅用于 JSONL 兼容读取和测试。
- Pi 模型调用所需的类型和执行接口，以及通用消息、工具和运行事件；
- MCP transport、连接、工具发现和调用；
- LLM 执行、approval、session、telemetry 等注入接口；
- 与 Chalk 业务无关的超时、取消、compaction 和错误分类。

禁止知道：

- Fastify request/reply；
- `auth_users`、`conversations` 等 Drizzle 表；
- Chalk 的角色、家长或学生权限；
- 用户 API key 的数据库列和加密密钥；
- Chalk 的模型选择、自定义 Provider 和 Provider 配置；
- S3 bucket、Web 页面或 Next.js 路由；
- Chalkboard、数学、学习证据等产品语义。

## 4. `apps/api` 负责什么

API 负责把当前用户和产品策略注入 runtime：

```text
Authenticated user
    ↓
apps/api Provider 配置、CredentialStore 和模型选择
    ↓
pi-ai Models / 已解析的模型调用能力
    ↓
普通业务 Service 或 packages/agent-harness
```

API 必须拥有：

- 凭据的加密、解密和 owner 校验；
- Pi 模型目录、自定义 LLM Provider 和模型选择的应用级装配；
- 哪些工具启用、哪些操作需要审批；
- 哪个用户可访问哪个 conversation/session；
- 第三方配置的增删改查和安全投影；
- 选择哪个 Provider、何时调用以及调用结果如何进入产品流程；
- 外部调用的产品配额、审计和成本归属；
- 外部资源关闭、超时和进程退出清理。

LightRAG 调用例外：API 在完成用户认证、owner 校验、配额和审计后，才可通过内部服务身份调用 Python LightRAG sidecar。sidecar 返回的 answer 和 references 必须经过 API 的结构校验与安全投影；浏览器不得直接访问 sidecar。

## 5. Provider 与其他基础设施的实现

Provider 的接口应表达 Chalk 实际需要的能力，而不是完整复制供应商 SDK。不同 Provider 能力不共用一个 `generate` 接口：Pi LLM 的单次或流式调用、视频的异步任务、TTS 的音频结果和 PDF 的解析结果分别定义自己的输入输出。

LightRAG sidecar 不是 Chalk 业务 Provider，而是独立 Python 运行时 adapter。它只通过版本化内部 HTTP/JSON 提供索引和查询能力，不读取 Chalk 数据库、凭据表或认证上下文；浏览器不得直接访问 sidecar。

Service 通过明确的依赖调用 Provider。供应商 Provider 不创建全局数据库客户端、不读取 Fastify request、不查询用户数据，也不保存 API key。LLM 目录中的 `DrizzleCredentialStore` 是 Pi `CredentialStore` 与 Chalk 数据库之间的内部 adapter，并不负责第三方请求。需要测试时，Service 可以注入受控的 fake Provider，Provider 自身通过 HTTP mock 或协议 fixture 验证供应商请求。

S3/MinIO adapter 位于 `apps/api/src/storage`，MCP client 位于 `packages/agent-harness`。
生产 Chat 和子 Agent 的会话读写统一由 API 注入 PostgreSQL adapter。首次打开旧会话时，
DAL 在事务中锁定 conversation，校验 owner、session ID、JSONL 后端标记与已登记的路径。
导入所有条目后，将后端切换为 PostgreSQL 并清空会话文件路径。事务失败时保留原记录。
切换完成后不回退读取 JSONL，也不再双写文件。

LightRAG sidecar 同样不是 Chalk 业务 Provider：它是独立的 Python 运行时 adapter，通过版本化内部协议提供索引和查询能力。它不得读取 Chalk 数据库、凭据表或认证上下文；需要 LLM/embedding 时使用受控模型代理或短期凭据。

上传模块在 `UploadService` 与对象存储之间定义窄接口；`apps/api/src/storage/s3.ts` 提供生产 adapter，HTTP 集成测试注入 fake。该接口只表达预签名上传、读取对象元数据和生成公开 URL，不暴露完整 S3 SDK。

## 6. 凭据与敏感数据

- 原始 API key 只允许在接收、加密和发起供应商调用的最短路径中出现。
- API 响应、日志、telemetry 和错误不得包含原始 key、Cookie、authorization header 或加密密钥。
- runtime package 不读取 Chalk 数据库中的加密列；API 内的凭据 adapter 负责 owner 约束并向 Pi 提供 credential 接口。
- 更新凭据后应关闭或刷新使用旧凭据的活动 runtime。
- 外部 URL、MCP env 和自定义 Provider 配置必须经过输入校验和安全投影。

## 7. MCP 特别规则

Agent Tool 的公共契约、执行限制、审批层级和错误分类见 [Agent Tools 规范](tools.md)。本节只定义 MCP 作为一种 Tool source 时的集成归属和资源生命周期。

```text
packages/agent-harness:
  pi-mcp transport + connect + bounded discovery + proxy execute + close

apps/api:
  user-owned configuration + encrypted env + enablement + approval + audit
```

MCP 连接失败必须显式失败，不能静默返回空工具集合并继续假装连接成功。stdio 子进程和网络连接必须在 runtime 关闭时释放。

产品设置只开放 HTTPS Streamable HTTP。协议与传输使用 `@earendil-works/pi-mcp`。
旧版独立 SSE Transport 已下线，历史配置按禁用处理。底层 stdio 仅用于管理员兼容和确定性测试，
不继承宿主环境。正式开放 stdio 前必须另行设计 worker/sandbox 与命令 allowlist。

Streamable HTTP 的 MCP URL 在 API 入口拒绝 localhost、私网、loopback、link-local 和其他保留地址；
runtime 的自定义 fetch 对每次请求和 GET/HEAD 的同源 redirect 逐跳检查 DNS，禁止 POST/DELETE 重定向。该策略降低 SSRF 风险，
但当前检查结果没有固定到实际 socket，因此不宣称抵御检查与连接之间的恶意 DNS rebinding；部署
环境仍必须配置网络出口 ACL。需要完整防御时应使用保留 TLS hostname 校验的 IP-pinning connector。

MCP Tool 调用不自动重试，避免未知副作用被重复执行。底层 Resource adapter 只供显式 fixture
测试；生产 v1 不注册 `read_mcp_resource`，也不把 Resource 合并进 proxy 搜索结果。

连接初始化按 Server capabilities 发现有界的 `tools/list`，并消费 `nextCursor` 直到列表结束或达到
页数/数量上限。Resources 只有测试显式开启底层开关后才发现，不属于生产 Agent 能力面。

## 8. Chalkboard 边界

`packages/chalkboard` 不直接调用 `apps/api/src/providers/`，也不持有第三方 API key。它负责产生课堂、图片、视频或语音需求，并消费后端返回的结果或媒体引用。

`packages/chalkboard` 可以在内部使用 `manim-web` 的渲染实现，但这属于渲染能力，不是第三方 API Provider；核心约束和 DSL 不得依赖渲染器对象模型。

如果 Chalkboard 需要 Agent 能力，只能依赖 `packages/agent-harness` 的稳定公共接口；runtime 不得反向依赖 Chalkboard。

## 9. 新 Provider 检查清单

接入新的第三方 API Provider 前，必须回答：

1. 它属于哪个能力目录：`llm`、`tts`、`asr`、`image`、`video`、`pdf` 或 `web-search`？
2. 它是服务端 Provider，还是只能在浏览器运行的客户端能力？
3. 调用方真正需要的最小输入输出是什么？
4. 凭据由谁持有、加密、轮换和删除？
5. owner、角色、配额和审批在哪里强制执行？
6. 超时、取消、重试、轮询和幂等策略是什么？
7. 日志和 telemetry 如何脱敏？
8. 测试使用 fake、协议 fixture 还是真实 smoke？
9. 进程退出或配置更新时如何释放资源？
10. 供应商失败时是否 fail closed，许可证、版本和官方接口是否已核验？
