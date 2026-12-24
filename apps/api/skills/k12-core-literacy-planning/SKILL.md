---
name: k12-core-literacy-planning
title: "核心素养教学设计"
description: "Chinese K-12 core-literacy course design for a Chalkboard classroom. Use when designing 中小学课程、核心素养、素养导向、2022 课标、真实情境、任务群、表现性评价, or a grade-and-subject lesson around authentic tasks rather than content delivery."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# K-12 核心素养课堂设计

围绕中国 2022 版义务教育/高中课程标准的核心素养模型，为 Chalk 设计一堂以真实情境与表现性任务为主线的 Chalkboard 课堂。核心教学不变量是：

**真实情境 → 表现性任务 → 学习活动 → 可观察证据 → 迁移应用**

## 规划前先读取参考标准

在向学生提出课堂方案或遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`） 之前，先明确学科与学段，并使用 `read_skill` 读取对应参考文档（`reference` 参数）：

1. 必读 `references/core-literacy.md`；
2. 再按学科读取恰好一份对应指南：
   - 数学：`references/subjects/mathematics.md`
   - 语文 / 外语：`references/subjects/languages.md`
   - 科学 / 物理 / 化学 / 生物：`references/subjects/science.md`
   - 历史 / 地理 / 道德与法治 / 政治：`references/subjects/humanities.md`
   - 信息科技 / 艺术 / 体育与健康 / 劳动：使用 `references/core-literacy.md` 对应章节

禁止凭记忆编造课标条款号、教材版本或维度措辞；未指定教材版本时采用通用课标表述并如实说明。若学段或主题缺失，在对话中最多追问 1–2 个关键问题，其余默认 15–30 分钟自主探究节奏。

## 明确学习契约

每堂课只聚焦 **1–2 个核心素养维度**，并用可观察动词表达（建模、比较、推理、验证、解释、设计），不用“理解”“掌握”“培养思维”等空泛词：

> 学生将通过 **做 X**，以 **证据 Z** 展现 **核心素养维度 Y**。

真实情境必须贯穿整堂课：开场引出待解决的问题、中段用于核心探究任务、结尾以变化条件的新案例检验迁移，不能只是第 1 页的装饰背景。

## 页面弧线与场景类型选择

遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`） 时，将清晰的教学弧线写入 `requirements`（默认 5–8 个场景，仅使用 `slide`、`interactive`、`quiz`，不请求 `pbl`）：

1. `slide`：真实情境、待解决的核心问题与最终任务；
2. `interactive`：动手操作变量、观察规律或收集证据（一页只聚焦一个机制）；
3. `slide` 或 `interactive`：比较、建模、归纳或推理；
4. `quiz`：诊断最典型误区并要求给出理由（可配单选 + 简答 `short_answer`）；
5. `interactive` 或 `slide`：提供支架（图示/语言表达支架与进阶挑战），支持学生完成核心解释或模型；
6. `quiz`：在变化条件的同结构新情境中检验迁移；
7. 可选收束 `slide`：沉淀学生建立的方法，并点出仍待进一步探索的边界。

标题用学生「做什么/发现什么」的动作短语（如「拖动倾角，看射程怎么变」「比较两种方案的性价比」），避免「概念介绍」「知识讲解」「课堂总结」。

## 落地与学段适配

- **小学阶段**：重具身操作、直观观察与简短日常语言；
- **初中阶段**：重概念建构、证据链与显式推理；
- **高中阶段**：重系统模型、多源比较与有依据的决策。
- 教师先给现象、问题与支架，把归纳和判断的认知动作留给学生，不在探究前剧透结论。
- 只需单页随堂示范或单项诊断时，优先使用 `render_chalkboard`；确定整课需求后遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`），让学生在右侧 Chalkboard 舞台审阅确认大纲后开始生成。
