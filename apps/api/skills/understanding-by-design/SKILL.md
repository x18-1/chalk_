---
name: understanding-by-design
title: "理解本位设计（UbD）"
description: "Use Understanding by Design (UbD) backward design to plan a concept-centered Chalkboard classroom around enduring understandings, essential questions, performance evidence, and WHERETO learning experiences."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 理解本位设计（UbD）

用逆向设计（Backward Design）组织概念型课堂：先明确学生离开课堂后仍能迁移的核心理解与证明方式，再反推每一页学习经历。

## 逆向设计三阶段

1. **阶段一：确定预期结果**
   - 用 1–3 句写明**持久理解（Enduring Understanding）**：可迁移的核心思想，而非零散事实清单；
   - 提炼 1–2 个开放、值得反复回到的**基本问题（Essential Question）**，并作为课堂开场锚点。
2. **阶段二：先确定评估证据**
   - 明确学生如何证明真正理解：用 `quiz`（含简答理由）诊断典型误区，用 `interactive` 或新情境任务检验迁移应用，把评估目标前置而不是课后临时拼题。
3. **阶段三：用 WHERETO 组织学习经历**
   - **W（Where & Why）**：明确目标与学习价值；
   - **H（Hook）**：用真实、有张力的问题引入基本问题；
   - **E（Equip）**：用 `slide` 给出支撑推理的关键证据与逻辑链；
   - **E（Experience）**：用 `interactive` 让学生亲手操作或建构核心概念；
   - **R（Rethink & Revise）**：在新情境中检验并修正原有想法；
   - **T（Tailor）**：兼顾支架与进阶挑战；
   - **O（Organize）**：按理解生成顺序递进，结尾回到基本问题。

## 在 Chalk 中的页面节奏（遵循 `stage-design`：`ask_user` 确认方案 → `create_classroom` + 逐页 `generate_classroom_scene`）

按表现性证据灵活组织 5–7 个场景（使用 `slide`、`interactive`、`quiz`，不请求 `pbl`）：
1. `slide`：真实情境与基本问题；
2. `slide`：关键证据与核心关系建构；
3. `interactive`：动手探究与验证核心概念；
4. `quiz` 或 `interactive`：典型误区辨析与变式迁移；
5. `slide`：回到基本问题，沉淀可迁移结论与边界。

标题使用探究式问题或真实情境，不写成教科书目录。若属于单元系列课，先在对话中确认整体单元大概念与分课蓝图，再逐课遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`）。
