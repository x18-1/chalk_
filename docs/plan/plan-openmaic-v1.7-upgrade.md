# Chalk 基于 OpenMAIC v1.7.0 的分阶段升级计划

> 文档状态：Accepted（执行中：Phase 1、Phase 2A、Phase 2B、Phase 3 已在 `feat/openmaic-v1.7-phase1-2` 完成验证）
> 适用范围：主仓库（`apps/web`、`apps/api`、`packages/chalkboard`、`packages/agent-harness`、可选 `render-service`）
> Chalk 基线：`main@64b7347`
> 参考基线：`.reference/OpenMAIC-latest`（`v1.7.0`，提交 `9cb5e31d`）
> 最后核验：2026-12-24

## 1. 升级背景与目标

Chalk 当前 Chalkboard 能力移植自 OpenMAIC `v0.3.1`（`1466a55e`），与 `v1.7.0` 之间存在 9 个版本的演进差距。与此同时，Chalk 已独立建设了强 owner 校验的 Postgres/Drizzle 后端、基于 Pi v1.10.0 的 `@chalk/agent-harness`、三层学生记忆（L1–L3）、LightRAG 知识库 sidecar、受控 GeoGebra 几何 Agent 以及评测体系。

本次升级采用**分阶段、可独立验证合入**的演进方式，核心达成以下产品与工程目标：

1. **架构边界对齐**：将课堂播放内核迁回 `apps/web`，使 `packages/chalkboard` 收拢为跨端纯契约与纯状态投影层；
2. **自维护核心底座**：将 OpenMAIC v1.7 的 `dsl`、`geometry`、`renderer`、`generation` 四个 MIT 核心包迁入仓库作为 Chalk 自主维护的 `@chalk/chalkboard-*` workspace 包（方便后续扩展 GeoGebra 原生元素、专属渲染交互和教学法定制）；Phase 6A 的格式转换包（`@openmaic/exporter`、`@openmaic/importer`）先以锁定 npm 版本按需引入；
3. **LLM-first 统一学习工作区**：将当前割裂的 `/chat` 与 `/chalkboard` 合二为一，以单一对话入口为主界面，右侧按需平滑展开 Chalkboard 舞台（同时承载即兴单页黑板与完整多 Scene 课堂），保持左侧单一对话栏按上下文在「AI 导师 Chat」与「本课多 Agent 讨论室」之间切换；
4. **统一后端 Agent 运行时**：新增 ADR 0004 取代 [ADR 0001](../adr/0001-langgraph-for-classroom-discussion.md)，将课堂多 Agent 讨论从 LangGraph 迁移至 Chalk 现有的 Pi `@chalk/agent-harness`，并落地指哪问哪、交互状态采样、建议回复与音画同步等深度互动能力；
5. **保持通用课堂底座**：课堂生成现阶段保持通用能力（直接委托 `@openmaic/generation`），小学/初中数学规范后续通过 Skills 与教学指令叠加，不在本次升级中硬编码耦合。

## 2. 边界与明确非目标

### 2.1 保留的 Chalk 核心约束（不可破坏）

- 业务后端保持 TypeScript + Fastify + Postgres + Drizzle；所有用户数据在 DAL 强制 owner 校验，认证异常 fail closed；
- 保留 `@chalk/agent-harness`（Pi v1.10.0）、三层学生记忆、LightRAG Python sidecar 与 GeoGebra 几何 Agent；
- Chalk 自有产品 Prompt（Chat 主导师、压缩、子 Agent、会话标题、记忆整理、课堂讨论等）继续留在 `apps/api/src/prompts/` 遵守英文执行 / 中文审阅双语规范；
- 通用课堂生成由 Chalk 自有 workspace 包 `packages/chalkboard-generation/`（`@chalk/chalkboard-generation`，源自 OpenMAIC `v1.7.0` / `9cb5e31d`，MIT）承载，运行记录中保留版本与 prompt revision 作为 provenance（已同步更新 [Prompt 管理规范](../architecture/prompts.md)）；
- 前端界面演进延续 Chalk 暖纸色「Warm Learning Desk」设计语言，实施时使用 `impeccable` 技能。

### 2.2 明确不纳入本次升级

- **不做 OpenMAIC Pro Agent Workbench**（面向教师的课程制作/手工改课工作台）；
- **不引入 `@openmaic/editor`**（不做用户手动拖拽/编辑幻灯片功能）；
- **不引入 `@openmaic/storage`**（保留 Chalk 自己的 Postgres/Drizzle owner DAL 与 S3/MinIO 对象存储）；
- **不做 PBL v3**（四阶段编程项目制学习与离线编程沙箱暂不纳入）。

## 3. 核心包自维护与第三方包清单

> 核验时间：2026-12-24，依据 `.reference/OpenMAIC-latest/packages/@openmaic/*/package.json` 源码核验。Phase 2 的 4 个核心包已按方案 1 迁入 `packages/chalkboard-*` 由 Chalk 自主维护（保留上游 MIT `LICENSE` 与 `PROVENANCE.md`）；Phase 6A 两个工具型格式转换包暂规划为锁定版本 npm 依赖。

| 包名 | 源版本 / 锁定版本 | 许可证 | 落位方式 | 引入阶段 | 关键说明与依赖注意事项 |
|---|---:|---|---|---|---|
| `@chalk/chalkboard-dsl` | 源自 `0.14.0` | MIT | `packages/chalkboard-dsl`（自维护源码） | Phase 2A | 零运行时依赖，Slide/Scene/Action 契约与 JSON Schema 基石 |
| `@chalk/chalkboard-geometry` | 源自 `0.1.1` | MIT | `packages/chalkboard-geometry`（自维护源码） | Phase 2A | 无 DOM 依赖，SVG 路径校验与损坏图形文本降级 |
| `@chalk/chalkboard-renderer` | 源自 `0.2.8` | MIT | `packages/chalkboard-renderer`（自维护源码） | Phase 2A | React 舞台渲染器；`apps/web` 无侵入接入 Tailwind v4（禁 preflight）并扫描其 `src/` |
| `@chalk/chalkboard-generation` | 源自 `0.3.39` | MIT | `packages/chalkboard-generation`（自维护源码） | Phase 2B | 纯生成契约、模板、JSON 修复与 `/vendor/interactive/` 库映射；浏览器工具走 `/browser` 子路径 |
| `@openmaic/exporter` | `0.1.2` | MIT（内置 `#mathml2omml` 为 **LGPL-3.0-or-later**，`#pptxgenjs` 为 MIT） | npm 锁定依赖 | Phase 6A | 离线 HTML、可编辑 PPTX（OMML + 占位页二维码）、ZIP、讲稿；再分发时需遵守内置 LGPL-3.0-or-later 子组件条款 |
| `@openmaic/importer` | `0.3.3` | MIT | npm 锁定依赖（仅客户端懒加载） | Phase 6A | **纯浏览器端**（依赖 DOM/pdf.js），禁止在 Node/`apps/api` 导入 |

净移除依赖：Phase 4 完成后移除 `apps/api` 中的 `@langchain/langgraph`、`@langchain/core` 及对应 workspace override。

## 4. 总体依赖顺序

```text
Phase 1   播放内核迁回 apps/web，收紧 packages/chalkboard 边界
   │
   ▼
Phase 2A  引入 @openmaic/dsl + geometry + renderer，升级幻灯片与白板渲染底座
   │
   ▼
Phase 2B  引入 @openmaic/generation 升级课堂生成管线 + 交互库本地托管
   │
   ▼
Phase 3   LLM-first 统一学习工作区（Chat + 右侧 Chalkboard 舞台合二为一）
   │
   ▼
Phase 4   ADR 0004：课堂多 Agent 讨论从 LangGraph 迁移至 Pi agent-harness
   │
   ▼
Phase 5   深度互动升级（指哪问哪 + 交互状态采样 + 建议回复 + 音画同步）
   │
   ▼
Phase 6A  导入导出升级（@openmaic/exporter + @openmaic/importer + 服务端 PPTX 文本抽取）
   │
   ▼
Phase 6B  可选独立 render-service（MP4 导出 + 交互真机预检 + 白板视觉闭环）
```

每个阶段必须在独立功能分支与 worktree（按 [worktree 开发手册](../runbooks/worktree-development.md)）中完成，通过本阶段验收门禁并合入 `main` 后，再从最新 `main` 拉起下一阶段。

---

## 5. 分阶段详细设计

### Phase 1：架构解耦 — 播放内核迁回 `apps/web`

- **状态**：Completed（`feat/openmaic-v1.7-phase1-2`）
- **目标**：纯内部架构整理，零新增第三方依赖；将强前端耦合的课堂播放状态机与异步控制器迁出 `packages/chalkboard`，为后续渲染器替换和统一分栏学习壳扫清边界阻力。
- **范围与改动**：
  1. 在 `packages/chalkboard` 抽出纯函数 `createInitialCursor(document)` 和 `validateCursorForDocument(cursor, document)`；改造 `apps/api/src/modules/learning-sessions/services/learning-session.service.ts`，解除后端对 `createChalkboardRuntime` 的唯一引用；
  2. 将 `playback.ts`、`runtime.ts`、浏览器侧游标存储助手及 `executeAction` / `toActionEffect` 迁入 `apps/web/src/features/chalkboard/playback/`；
  3. `packages/chalkboard` 精简为双端共享纯契约与纯投影层：`schema.ts`、`cursor` schema 与纯校验、`import/classroom-package.ts`、文档归一化、`live-chalkboard.ts`、`presentation-state.ts`；
  4. 为 `apps/web` 增加 Vitest `test:unit` 脚本并纳入 root `turbo` 流水线，迁入 `playback.test.ts`、`runtime.test.ts`、`restore.test.ts`；
  5. 同步更新 [docs/architecture/repository-boundaries.md](../architecture/repository-boundaries.md)。
- **主要风险与规避**：
  - `apps/api` 与 `apps/web` 游标校验语义漂移 → 通过共享 `validateCursorForDocument` 单测固定边界用例。
- **验收门禁**：
  - `pnpm lint`、`pnpm typecheck`、`pnpm test:unit`（含新增的 `@chalk/web` 播放单测）、`pnpm test:integration`、`pnpm test:e2e:chalkboard`、`pnpm build` 全部通过。

---

### Phase 2A：课件数据契约与渲染底座升级（`dsl` + `geometry` + `renderer`）

- **状态**：Completed（`feat/openmaic-v1.7-phase1-2`）
- **目标**：以锁定版本引入 `@openmaic/dsl@0.14.0`、`@openmaic/geometry@0.1.1`、`@openmaic/renderer@0.2.8`，淘汰手写 `slide-renderer.tsx`，让 Chalkboard 舞台成为独立、高保真、可嵌入任意容器的组件。
- **范围与改动**：
  1. **契约与几何校验（`packages/chalkboard` + `apps/api`）**：
     - 接入 `@openmaic/dsl` 的 Slide / Scene / Action 类型、元素数值边界规则与 `safeKatexOptions`（禁止公式宏展开 DoS）；
     - 接入 `@openmaic/geometry`，对生成与 Chat 工具写入的 SVG 图形执行 `INPUT_PATH_LIMITS` 校验，损坏图形通过 `shapeToTextFallback` 安全降级为文本；
     - 保留读取归一化适配层，确保已有数据库 Artifact、`.chalk.zip`、`.maic.zip` 和测试 fixture 100% 向后兼容。
  2. **无侵入接入 Tailwind v4（`apps/web`）**：
     - 安装 `@tailwindcss/postcss` 与锁定版本 `tailwindcss`（>= 4）；
     - 仅引入 `theme.css` + `utilities.css` 并配置 `@source` 扫描 `@openmaic/renderer`，**不引入 preflight reset**，确保不破坏 Chalk 现有 CSS Modules 与暖纸色全局样式；
     - 锁定安装 peer 依赖：`motion`、`echarts`、`shiki`。
  3. **统一幻灯片与白板渲染（`apps/web`）**：
     - 用 `<SlideCanvas>` 替换 `apps/web/src/features/chalkboard/components/slide-renderer.tsx`，同时服务 Chalkboard 课堂与 Chat 内联黑板；
     - 通过 `renderImage` / `renderVideo` 回调对接 Chalk 现有 owner-scoped 私有媒体 URL；
     - 升级 `live-chalkboard-surface.tsx` 复用 `@openmaic/renderer` 元素渲染能力（完整图表、安全公式、Shiki 代码高亮、表格），保留 Chalk 黑板主题与动效。
- **主要风险与规避**：
  - Tailwind v4 样式冲突或扫描遗漏 → 禁用 preflight + 全页面 Playwright 截图与样式核验；
  - 历史课件数据结构不满足严格 DSL → 读取层归一化 + 覆盖既有全部 fixture 与种子课堂的单测。
- **验收门禁**：
  - 新增 DSL 校验、SVG 几何校验与历史兼容单测；
  - `pnpm lint`、`pnpm typecheck`、`pnpm test:unit`、`pnpm test:integration`、`pnpm test:e2e:chalkboard`、Chat 内联黑板 E2E、`pnpm build` 全部通过；
  - 运行 `pnpm eval:chalkboard:whiteboard-layout`（dry-run / 截图核对无渲染回归）。

---

### Phase 2B：通用课堂生成管线升级 + 交互库本地化（`@openmaic/generation`）

- **状态**：Completed（`feat/openmaic-v1.7-phase1-2`）
- **目标**：将 `apps/api/src/modules/classroom-generation/` 切换至 `@openmaic/generation@0.3.39`，统一生成契约与新版渲染器，并落地交互式课件第三方库本地化与媒体前置校验。
- **范围与改动**：
  1. **生成管线适配（`apps/api`）**：
     - 封装 `ClassroomGenerationModel` 到 `@openmaic/generation` 的 `AICallFn` 回调，沿用 Chalk 现有 `pi-ai` Provider、加密用户凭据、AbortSignal 与 Postgres 租约 Worker；
     - **保留流式大纲审阅体验**：使用 `buildOutlinePrompt`、`applyOutlineFallbacks`、`OUTLINE_ASPECT_RATIOS` 配合 Chalk 现有 SSE 大纲流式解析与用户审阅确认流程；
     - Scene 内容、动作与组装迁移至 `generateSceneContent`、`generateWidgetContent`、`generateSceneActions`、`buildCompleteScene` 与 `withGenerationRetry`；
     - 清理被 `@openmaic/generation` 替代的旧版 0.3.1 课堂生成 Prompt 模板，保留 Chalk 自有业务 Prompt；在 Generation Run 持久化中记录 `@openmaic/generation@0.3.39` 版本与 prompt 标识；
     - 更新 [docs/architecture/prompts.md](../architecture/prompts.md) 明确第三方生成 SDK 的边界与 provenance 规则。
  2. **交互库本地化托管（`apps/web` + `apps/api`）**：
     - 新增构建前同步脚本，依据 `INTERACTIVE_LIBRARIES` 清单将 KaTeX、Three.js、Chart.js 等版本锁定资源同步至 `apps/web/public/vendor/interactive/`；
     - 生成与导入交互式 HTML 时统一调用 `postProcessInteractiveHtml` / `rewriteInteractiveLibraries`，重写公网 CDN 链接至本地路径并按需注入 KaTeX。
  3. **媒体前置校验（`apps/api`）**：
     - 补齐图片尺寸/比例、视频分辨率/比例/时长的按模型本地前置校验，非法参数在请求上游前直接拒绝并给出明确错误码。
- **主要风险与规避**：
  - `esbuild` 打包 `apps/api` 时需正确解析 `@openmaic/generation` 内置 Markdown Prompt 资产 → 保持 `@openmaic/generation` 为 `--packages=external`（不打进单文件 bundle），并用 `node dist/server.js` 在非仓库 `cwd` 下做打包烟雾测试。
- **验收门禁**：
  - 生成单测/集成测试全绿；
  - 浏览器离线/屏蔽外网 CDN 验证交互式课件可正常加载；
  - 打包后独立启动 API 验证生成 Prompt 加载正常；
  - `pnpm eval:chalkboard:outline-language`（及按需真实 Provider smoke）回归通过。

---

### Phase 3：LLM-first 统一学习工作区（Chat + 右侧 Chalkboard 舞台合二为一）

- **状态**：Completed（`feat/openmaic-v1.7-phase1-2`，待提交）
- **目标**：重塑 Chalk 核心学习体验——以对话为唯一一等入口（`/`），右侧按需展开 Chalkboard 舞台，实现 ChatGPT 桌面版 + Canvas 式的 LLM-first 交互（无手动幻灯片编辑器）。
- **已落地要点**：
  - `apps/web`：`/` 与 `/chat` 统一渲染 `UnifiedLearningWorkspace`（默认居中 AI 导师对话 + 可折叠导航栏，桌面端 `<= 1600px` 展开右侧舞台时自动收起导航栏，默认对话占比 28% 把超 70% 宽度留给右侧课堂 + 可拖拽分栏手柄、全屏沉浸切换、精简可点击历史舞台卡片）；右侧支持形态 A（即兴单页 `render_chalkboard`）与形态 B（与独立 `/chalkboard` 统一的左侧竖排缩略图 `SceneRail` + 中间主课件区 + 右侧并排停靠讲义栏，第 1 页生成中展示干净加载态而非假封面画布）；左侧消息流支持 OpenMAIC 同款 **`ask_user` 课程方案交互确认卡片**（含教学 Skill 标签、可展开计划详情、推荐选项、自定义修改与自动确认开关）以及单行可展开的折叠工具步骤组；`/chalkboard?id=...` 独立路由完整保留。
  - `apps/api`：清理 6 个历史/自造 Skill，完整补齐 OpenMAIC 官方 `stage-design`（课堂设计）与 `slide-craft`（页面设计），合计 13 个零诊断教学 Skill；提供 owner-scoped 工具链 `ask_user`、`create_classroom`（支持按学科定制 `roster` 角色人设）、`generate_classroom_scene`（支持 `slide` 视觉设计简报 `design`、页级修订 `instruction`，底层直接接入 `@chalk/chalkboard-generation` 的 `generateSceneContent` 几何校验与 KaTeX 渲染管线）、`start_classroom_generation`（按需草稿大纲编辑器）与 `open_classroom`。
- **范围与改动**：
  1. **单一主入口与响应式分栏壳（`apps/web`，使用 `impeccable` 技能设计实现）**：
     - 默认无黑板状态：左侧可折叠极简导航栏（新对话、历史对话、我的课程、知识库、学习记忆、设置）+ 居中对话列；
     - 展开黑板/课堂状态：平滑切换为 **左对话栏 + 右 Chalkboard 舞台**，支持拖拽分栏宽度、收起右侧、以及全屏沉浸上课（`⛶`）；
     - **左侧单一对话区（已确认方案 1）**：平时为「AI 导师 Chat」；当右侧进入完整多 Scene 课堂播放时，左侧顶部支持一键切换（或随进入讨论自动切到）「本课多 Agent 讨论室（老师 + 同学 + 白板）」，屏幕上不并存两个割裂对话区；
     - 保留 `/chalkboard?id=...` 独立路由兼容既有链接与直达进入，底层复用同一套舞台组件。
  2. **右侧舞台双形态承载（`apps/web`）**：
     - **形态 A — 即兴单页黑板**：`render_chalkboard` 不再把整页课件挤在窄聊天气泡中，消息流中改为展示精简可点击卡片，右侧舞台大屏展示单页 Slide / Quiz / 交互实验，点击历史消息卡片可自由切回任意单页；
     - **形态 B — 完整 Chalkboard 课堂**：右侧舞台采用与独立 `/chalkboard` 一致的左侧竖排缩略图 `SceneRail`（默认展开、可折叠）+ 右侧主课件区，无缝承接 Agent 实时逐页建课（原地热同步新版 Artifact，不打断播放）与草稿大纲审阅（修复确认大纲后回跳 `409` 问题）、渐进生成、测验与发布。
  3. **Chat 实时建课工具链与生成容错加固（`apps/api`）**：
     - 在 `@chalk/agent-harness` 内置工具中提供 owner-scoped `create_classroom` / `generate_classroom_scene` / `open_classroom`，遵守 `ToolRegistry` 审批/权限与 DAL owner 边界，每页落库不可变 Artifact；
     - 引入 `@chalk/chalkboard-generation` 容错解析、场景级自动重试与优雅目标净化，显著提升 DeepSeek 等模型的课堂生成稳定性。
- **主要风险与规避**：
  - 多会话后台运行状态与右侧舞台切换串台 → 明确会话状态与右侧打开舞台的独立绑定模型，切走会话不中止后台 Agent Run 或课堂 Generation Run；
  - 既有 E2E 选择器变更 → 保留语义 `aria-label` / 路由兼容并同步升级 E2E 用例。
- **验收门禁**：
  - 新增 Playwright E2E 覆盖：默认居中对话、触发 `render_chalkboard` 自动展开右侧舞台与历史卡片切换、对话中唤起完整课堂并渐进播放、全屏切换与左侧「AI 导师 / 课堂讨论」切换；
  - 既有全部 `tests/e2e/chat-*.spec.ts` 与 `tests/e2e/chalkboard*.spec.ts` 全绿；
  - `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全部通过。

---

### Phase 4：ADR 0004 — 课堂多 Agent 讨论引擎迁移至 Pi `agent-harness`

- **状态**：Pending
- **目标**：消除双套 Agent 编排栈，将课堂多 Agent 讨论从 LangGraph 迁移到 Chalk 现有的 Pi `@chalk/agent-harness`，对齐 OpenMAIC v1.2+ 的 Native 讨论架构并彻底移除 `@langchain/*` 依赖。
- **范围与改动**：
  1. **架构决策与文档**：
     - 编写 `docs/adr/0004-pi-agent-harness-for-classroom-discussion.md`，正式标注取代 [ADR 0001](../adr/0001-langgraph-for-classroom-discussion.md)；
     - 同步更新 `AGENTS.md` 中的项目约束与 `docs/README.md`。
  2. **Pi Director + Child 讨论编排（`apps/api/src/modules/classroom-discussions/`）**：
     - 保持 owner-scoped PostgreSQL `Discussion Session / Round / Message / Whiteboard Action Ledger` 作为唯一恢复权威；保持对外 SSE 协议兼容；
     - 以 `@chalk/agent-harness` 驱动 Director 循环 + `call_agent` 子委派工具，替代 `classroom-discussion.graph.ts`；引入有限委派预算（如单轮最多 8 次委派 / 3 次面向学生发言上限）、上下文自动压缩、取消/超时控制，并自然接入 `agent_spans` 可观测 Trace；
     - 新增模型能力前置检查：讨论槽位选用不支持 tool calling 的模型时在推理前返回明确 400 错误码与可读提示。
  3. **课堂 Native 工具与白板并发防错**：
     - 将标签解析式白板动作升级为受控 Pi Native 工具（`wb_read`、`wb_draw_*`、`wb_delete`、`wb_clear`、`wb_open`、`wb_close`），宿主自动注入当前板书版本（防覆盖返回 `STALE_STATE`），内置零长度线段、散点图配对坐标、表格边界等校验与纠错提示；
     - 为教师/助教 Child 提供按需工具：`read_scene`（按需读课，节省上下文）、`spotlight`、课堂讲解 Skill（按中英配对规范放入 `apps/api/src/prompts/` 或内置 Skill），以及按需复用 Chalk 的 `knowledge_base_search` 与学生 Memory。
  4. **依赖清理**：
     - 移除 `apps/api/package.json` 中的 `@langchain/langgraph`、`@langchain/core` 与根 workspace 里的相关 checkpoint/sdk override。
- **主要风险与规避**：
  - 切换编排后多角色对话轮次、打断或白板遵循度退化 → 先过确定性 mock 集成与 E2E，再执行 `eval:chalkboard:orchestration` 和 `eval:chalkboard:answer-content` 真实模型回归对比。
- **验收门禁**：
  - `classroom-discussion*.test.ts` 单测与集成全绿；
  - `pnpm test:e2e:chalkboard` 全绿；
  - `pnpm eval:chalkboard:orchestration` 与 `pnpm eval:chalkboard:answer-content` 达标；
  - `pnpm-lock.yaml` 与 `apps/api/package.json` 确认已彻底移除 `@langchain/*`。

---

### Phase 5：课堂深度互动升级

- **状态**：Pending
- **目标**：依托 Phase 2A 的标准 `<SlideCanvas>`、Phase 3 的统一学习壳和 Phase 4 的 Pi 讨论工具循环，补齐 OpenMAIC v1.1–v1.7 最核心的学生互动体验。
- **范围与改动**：
  1. **指哪问哪（Element Reference）**：
     - 利用 `<SlideCanvas onElementClick>`、白板元素和交互组件，允许学生点选页面任意元素，自动以结构化引用芯片填入左侧对话输入框（同时兼容对「右侧单页黑板 → AI 导师」和「右侧完整课堂 → 课堂讨论室」发问）；
     - 服务端解析元素快照作为瞬时参考数据喂给模型。
  2. **交互组件实时状态采样（Observation Bridge）**：
     - 在交互式 iframe 与宿主之间建立受控 postMessage 状态观测桥（参考 OpenMAIC `lib/interactive/observation-bridge.ts`），学生提问瞬间采样当前模拟实验/可视化状态，使老师看到学生当前调出的真实画面参数。
  3. **`cue_user` 建议回复**：
     - Pi 讨论循环新增 `cue_user` 工具支持附带 2–4 个建议回复；左侧对话区在当前回复下方渲染快捷选项按钮（点击即发，也支持自由输入）。
  4. **音画精准同步与交互媒体协调**：
     - 讨论语音输出在白板绘图动作处自动切分，保证讲解与板书节奏对齐；
     - 发送消息或启用麦克风手势时执行浏览器音频预热（audio priming），避免首句播报被浏览器自动播放策略拦截；
     - 交互页内 `<audio>`/`<video>` 与课堂旁白自动互斥暂停；交互页未捕获运行时异常在沙箱内兜底隔离，不向学生暴露裸错误堆栈。
- **主要风险与规避**：
  - 交互 iframe 跨域/安全边界 → 严格校验 postMessage 来源与结构 schema，不放宽 sandbox 权限。
- **验收门禁**：
  - 新增元素引用序列化、Observation Bridge 状态采样、`cue_user` 解析与音频切分单测；
  - Playwright E2E 覆盖：点击幻灯片/白板元素发起指哪问哪、点选建议回复、交互状态采集传参、全仓测试与构建通过。

---

### Phase 6A：多格式导出与 PPTX 导入（`@openmaic/exporter` + `@openmaic/importer`）

- **状态**：Pending
- **目标**：补齐课堂离线复用与外部课件导入能力，同时保持 `.chalk.zip` 原生归档与 owner 权限边界。
- **范围与改动**：
  1. **多格式导出（`@openmaic/exporter@0.1.2`）**：
     - 支持导出 **单文件离线 HTML**（含旁白、字幕、聚光灯、激光笔、交互组件，超过阈值如 400 MB 自动降级打包为 `classroom.html` + 媒体目录 ZIP）；
     - 支持导出 **可编辑 `.pptx`**（公式经 Temml + `#mathml2omml` 转 OMML；Quiz/Interactive 场景可选保留原位占位页 + 二维码/在线打开链接）；
     - 支持导出 **旁白讲稿**（Markdown / DOCX）；
     - 所有导出媒体拉取严格经 owner 鉴权的 Chalk 服务端端点获取，不泄露跨账号资产或内网地址。
  2. **PPTX 导入（`@openmaic/importer@0.3.3` + 服务端本地文本抽取）**：
     - 在 `apps/web` 以**客户端动态懒加载**引入 `@openmaic/importer`（绝不进入 Node/`apps/api` bundle），将用户上传的 `.pptx` 解析为标准 Slide JSON，经 Chalk 服务端校验与媒体上传持久化为不可变 Classroom Artifact；
     - 服务端文档上传解析链路按需补充轻量本地 PPTX 文本/表格/公式/备注抽取（无外部 OCR 服务时也能作为课堂生成参考材料）。
  3. **许可证合规记录**：
     - 在仓库第三方许可证说明中记录 `@openmaic/exporter` 内置 `mathml2omml`（LGPL-3.0-or-later）的合规信息。
- **主要风险与规避**：
  - `@openmaic/importer` 误被 Next.js SSR 导入导致构建/运行时报错 → 使用 `next/dynamic` / 事件触发动态 `import()` + `ssr: false`，并用 `pnpm build` 与服务端测试强制验证。
- **验收门禁**：
  - 导出产物结构校验单测（PPTX XML/OMML 合法性、HTML 自包含无公网 CDN 校验、大包 ZIP 切分）；
  - `.pptx` 导入 → 持久化 → 导出往返集成测试；
  - Playwright 验证离线打开导出 HTML 可完整播放；`pnpm build` 通过。

---

### Phase 6B：独立可选渲染服务（`render-service`）

- **状态**：Pending
- **目标**：以**严格可选、优雅降级**的独立容器服务接入 Chromium + FFmpeg 渲染能力，一次性解锁 MP4 视频导出、交互页保存前真机预检和白板视觉自检闭环。
- **范围与改动**：
  1. **部署与安全架构**：
     - 在 `docker-compose.deploy.yml` / `docker-compose.yml` 新增可选 `render` profile 运行 `render-service` 容器；
     - 遵循 OpenMAIC v1.7 安全加固标准：任务命名空间强绑定 owner、内部鉴权 token、资源并发上限、优雅停机（`SIGTERM` 停止接收新任务）、出网锁死且 IPv6 规则不可用时 fail closed；
     - 未配置或未启动 `render-service` 时，Chalk 主站 100% 正常运行，仅隐藏 MP4 导出入口并回退至纯文本白板状态。
  2. **三项解锁能力**：
     - **MP4 视频导出**：Postgres 新增 owner-scoped 持久化视频渲染任务表与队列状态查询/下载接口；
     - **交互页保存前真机预检**：课堂生成交互式页面后先调用 `/preview` 做无头真机运行时检查，捕获报错自动回喂给生成重试修复；
     - **白板视觉自检（可选）**：当课堂讨论选用声明支持视觉的模型且 `render-service` 健康时，将当前白板渲染成单张 PNG 作为瞬时上下文喂给老师（带单请求缓存、5 秒超时与失败即时降级）。
  3. **运维文档同步**：
     - 更新 [docs/runbooks/docker-deployment.md](../runbooks/docker-deployment.md) 补充 `render-service` 启动、资源预算、安全与升级说明。
- **验收门禁**：
  - 渲染任务 owner 越权拒绝与配额集成测试；
  - `render-service` 关闭/超时时的优雅降级集成测试；
  - Compose 配置校验（`pnpm infra:config`）与容器化冒烟测试通过。

---

## 6. 进度跟踪与治理规则

| 阶段 | 状态 | 分支 / Worktree | 合入提交 |
|---|---|---|---|
| Phase 1：播放内核迁回 `apps/web` | Completed | `feat/openmaic-v1.7-phase1-2` | 待提交 |
| Phase 2A：自维护 `chalkboard-dsl` + `geometry` + `renderer` | Completed | `feat/openmaic-v1.7-phase1-2` | 待提交 |
| Phase 2B：自维护 `chalkboard-generation` + 本地交互库 | Completed | `feat/openmaic-v1.7-phase1-2` | 待提交 |
| Phase 3：LLM-first 统一学习工作区 | Completed | `feat/openmaic-v1.7-phase1-2` | 待提交 |
| Phase 4：ADR 0004（讨论迁 Pi） | Pending | 待创建 | — |
| Phase 5：课堂深度互动升级 | Pending | 待创建 | — |
| Phase 6A：多格式导出 + PPTX 导入 | Pending | 待创建 | — |
| Phase 6B：可选 `render-service` | Pending | 待创建 | — |

治理要求：
1. 每阶段开发完成后更新上表状态与提交哈希，并同步对应架构文档（`repository-boundaries.md`、`prompts.md`、`AGENTS.md`、ADR 与 runbooks）；
2. 所有阶段完成并稳定后，将本计划状态改为 `Historical`，稳定约束沉淀到 `docs/architecture/` 与 `docs/spec/`；
3. 任意阶段若发现第三方 SDK 行为与源码核验存在偏差，优先更新本计划记录事实后再动代码。
