# 仓库与模块边界

> 文档状态：Accepted
> 实施状态：Partial
> 适用范围：`apps/`、`packages/`、根级测试与运行配置；不含 `agents/`
> 最后核验：2026-12-24

## 1. 目标结构

```text
apps/
├── api/                  # Fastify 后端部署单元和组合根
├── web/                  # Next.js 前端部署单元
└── rag-sidecar/          # Python LightRAG 内部部署单元；不属于 pnpm workspace package

packages/
├── agent-harness/        # 通用 Agent 执行、MCP、session 与 telemetry 能力
├── chalkboard/           # Chalk 跨端课堂契约、游标校验、归档规范化与确定性状态投影
├── chalkboard-dsl/       # 课件 Slide/Scene/Action DSL 契约与 JSON Schema（自维护）
├── chalkboard-geometry/  # SVG 路径与几何校验、损坏图形文本降级（自维护）
├── chalkboard-renderer/  # React 幻灯片与元素渲染引擎（自维护，仅限浏览器端使用）
└── chalkboard-generation/ # 通用课堂生成管线、JSON 修复、交互库映射与生成模板（自维护）

tests/e2e/                # 跨 Web/API 的浏览器测试
```

`agents/` 是新 Agent 能力的独立开发和验证目录，不属于主 pnpm workspace，也不纳入本文的根级构建、测试和 package 边界治理。

## 2. 依赖方向

允许的默认依赖方向：

```text
apps/web  ──HTTP/SSE──> apps/api
apps/api  ────────────> packages/agent-harness
apps/api  ────────────> packages/chalkboard / packages/chalkboard-generation
apps/web  ────────────> packages/chalkboard / packages/chalkboard-renderer / packages/chalkboard-generation（/browser）
apps/api  ──internal HTTP──> apps/rag-sidecar（LightRAG query/index）

packages/chalkboard            ──> packages/chalkboard-dsl, packages/chalkboard-geometry
packages/chalkboard-geometry   ──> packages/chalkboard-dsl
packages/chalkboard-renderer   ──> packages/chalkboard-dsl, packages/chalkboard-geometry
packages/chalkboard-generation ──> packages/chalkboard-dsl, packages/chalkboard-geometry
packages/chalkboard ──> packages/agent-harness 的稳定公共接口（仅有真实需要时）
```

禁止：

```text
packages/* ──X──> apps/*
packages/agent-harness ──X──> packages/chalkboard
apps/web ──X──> Drizzle / Postgres / Fastify / 服务端凭据
循环 package 依赖
apps/rag-sidecar ──X──> apps/api 源码（只能使用版本化内部协议）
```

`apps/*` 是部署单元和组合根，可以选择具体 adapter。`packages/*` 是可复用模块，只能通过稳定接口接收应用依赖，不能导入应用内部文件。

`apps/rag-sidecar` 是 Python 部署单元而非 TypeScript package。它只实现 LightRAG 的索引与查询 adapter，通过版本化 JSON/HTTP 接口与 `apps/api` 通信，不承载 Chalk 认证、owner 授权、业务状态机或证据账本。

## 3. 各模块职责

### `apps/api`

负责：

- HTTP/SSE 接口、认证、授权和错误映射；
- 业务用例编排和事务；
- Postgres、Drizzle、DAL 和 migration；
- 用户凭据、owner 校验和产品权限策略；
- `pi-ai` LLM Provider、模型目录、自定义 Provider 和模型选择的应用级装配；
- Agent runtime 的应用级装配与生命周期；
- Chalk 产品 Prompt 的集中资产、双语镜像、装配、revision 和 provenance；
- S3/MinIO、外部 Provider 配置及其他基础设施 adapter。

不负责提供可被其他 workspace 模块导入的通用业务实现。确有两个真实调用方时，再把稳定接口下沉到 package。

### `apps/web`

负责：

- 页面、浏览器状态、表单和交互；
- HTTP/SSE 客户端；
- 加载、错误、空状态和可访问性；
- 浏览器侧 Chalkboard 展示与播放内核（`apps/web/src/features/chalkboard/playback/`，负责播放状态机、异步动作编排、动作执行器与浏览器游标缓存）。

不负责：

- 数据库访问和 owner 校验；
- 保存 API key 或业务密钥；
- 复制后端业务规则；
- 从模型自然语言文本猜测本应结构化的系统状态。

### `apps/rag-sidecar`

负责：

- LightRAG workspace 的索引、增量更新和原生查询；
- 解析、embedding、图/向量检索与结构化 references；
- 超时、取消、依赖探测和 provider 错误分类。

不负责：

- Chalk 用户认证、owner 校验、配额和产品权限；
- 读取 Chalk 数据库或凭据表；
- 直接写入学生证据账本、掌握度或其他业务数据；
- 对浏览器或公网暴露接口。

### `packages/agent-harness`

负责通用 Agent 执行能力，包括运行生命周期、Pi Agent 循环、工具接口、MCP 协议适配、会话接口、上下文管理和 Trace。
[上下文管理器](agent-harness.md#教学上下文) 统一执行预算、去重、历史压缩与模型输入组装。教学记忆的读取授权、相关性和优先级由 API 的 `ContextProvider` 提供。
它使用调用方注入的 Pi LLM 能力和已装配的 system Prompt，不负责 Chalk 产品 Prompt、模型目录装配、用户模型选择或 Provider 配置。

它不知道 Chalk 的 Fastify route、Drizzle schema、用户表、产品权限或对象存储。应用能力通过接口注入，例如已装配的 Pi LLM 能力、approval port、session repository 和工具集合。

### `packages/chalkboard` 及 `packages/chalkboard-*`

- `packages/chalkboard`：Chalk 跨端复用的课堂数据契约、解析和校验（`schema.ts`、`cursor.ts`、`slide-dsl.ts`）、归档 manifest 规范化（`import/classroom-package.ts`）、文档归一化（`document.ts`）以及确定性演示/白板状态投影（`presentation-state.ts`、`live-chalkboard.ts`）。可以被 API、Web 或未来 worker 使用，不依赖任何 `apps/*` 路径、React 或浏览器运行时。
- `packages/chalkboard-dsl`、`packages/chalkboard-geometry`、`packages/chalkboard-renderer`、`packages/chalkboard-generation`：从 OpenMAIC `v1.7.0`（`9cb5e31d`，MIT）迁入并由 Chalk 自主维护的四层基础包（保留上游 `LICENSE` 与 `PROVENANCE.md`），分别承担 Slide/Action DSL、SVG 几何校验、React 舞台渲染器（仅 `apps/web` 消费）和通用课堂生成底座（`apps/api` 消费主入口，`apps/web` 仅消费 `/browser` 子路径）。

交互式课堂播放状态机、异步动作编排控制器与浏览器动作执行器位于 `apps/web/src/features/chalkboard/playback/`，通过 `@chalk/chalkboard` 消费跨端契约与游标校验规则。

当 Node 和浏览器入口产生真实差异时，优先通过 package subpath exports 隔离；在接口稳定和真实调用方出现前，不为目录整齐提前拆分新 package。

## 4. 导入规则

- App 内部可以使用相对路径或该 app 自己约定的 alias，但不能通过源码路径导入另一个 app。
- Package 调用方只从 package 的 `exports` 入口导入，不依赖其 `src/internal`。
- Package 内部实现默认不导出；只有调用方确实需要的接口进入公开入口。
- 数据库表类型不得成为 `packages/*` 的公开接口。
- Fastify、Next.js、Drizzle 和供应商 SDK 类型不得泄露到与其无关的模块接口。
- 产品 Prompt 的文件与 loader 留在 `apps/api/src/prompts/`；package 只接收稳定接口参数，不导入
  Prompt 资产或 API 源码路径。具体双语和例外规则见 [Prompt 管理规范](./prompts.md)。

## 5. 当前状态

当前符合项：

- pnpm workspace 只包含 `apps/*` 和 `packages/*`；
- `packages/*` 未导入 `apps/*`；
- Web 通过 HTTP/SSE 调用独立 API；
- API 组合 `@chalk/agent-harness`，产品凭据 adapter 位于 API；
- Pi `ModelCatalog`、Provider 创建和模型选择已位于 `apps/api/src/providers/llm/`，runtime 只接收 API 注入的已解析 LLM 能力；
- `agents/` 已处于 workspace 之外。

当前缺口：

- package 入口目前尚未统一区分 Node 与浏览器子路径；
- 尚无自动化 dependency-boundary 检查，当前主要依靠评审和 TypeScript 构建。
