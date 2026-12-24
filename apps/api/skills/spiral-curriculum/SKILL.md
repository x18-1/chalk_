---
name: spiral-curriculum
title: "螺旋式课程设计"
description: "Design a progressive learning series around a small concept spine whose ideas return repeatedly at higher complexity, abstraction, representation, relation density, transfer distance, or boundary awareness."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 螺旋式课程设计

围绕少数核心概念（**概念脊柱**，通常 3–6 条可迁移的核心理解）组织多课次进阶学习，让每个概念反复重访，并且**每次重访必须有明确的结构性升阶**——重访（Revisit）绝不等于机械复习（Review）。

## 六个升阶维度与操作符

每次重访必须在至少一个维度比上次更高（一次选 1 个主操作符 + 少量辅助，不一次叠满）：

- **ADD_COMPLEXITY**：从单一关系升阶为多变量相互作用；
- **ADD_RELATION**：将当前概念与另一个核心概念建立必要联系；
- **ABSTRACT / FORMALIZE**：从具体案例抽象到一般模型或符号形式化；
- **CHANGE_REPRESENTATION**：在直观操作、图像模型与符号表征之间切换重构；
- **INCREASE_TRANSFER_DISTANCE**：从熟悉例题迁移到陌生或跨情境问题；
- **ADD_EXCEPTION**：引入反例、边界条件与适用局限。

## 规划与落地（Chalk 适配）

1. **先在对话中与学生确认整体螺旋蓝图**：
   - 列出 3–6 个核心概念的「初始理解目标 → 最终理解目标」；
   - 给出各课次主题、每课的回访概念（`returning_concepts`）、新概念（`new_concepts`）、主升阶维度与给下一课留下的钩子（`future_hook`）。
2. **逐课生成与衔接**：
   - 蓝图确认后，针对当前要学的这一课遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`），把本课的「保留什么、新增什么、重组什么、迁移到哪里」写入 `requirements`（不把 `Concept Spine`、`growth operator`、`遭遇史` 等规划黑话写进学生可见标题）；
   - 开启下一课前，先用 `open_classroom` 核对已有课程并结合学生反馈调整下一课的升阶幅度。
3. **假螺旋自检**：排除纯复习（无升阶）、纯堆术语（无结构深化）、线性无回访、同情境重复与只加计算难度不升概念深度的安排。
