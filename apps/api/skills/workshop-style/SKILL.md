---
name: workshop-style
title: "互动工作坊"
description: "Hands-on workshop where learners build and practice throughout — short setup slides followed immediately by interactive exercises or quick self-checks, question-first facilitation, and a closing integrating task. Use for 动手、实操、练中学、边做边学."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 互动工作坊课堂设计

把课堂做成**边做边学**的工作坊：任何概念讲解只讲到足以启动下一个动手任务的程度，紧接着立刻让学生操作或验证，确保学生离开时带着“亲手做出来的成果”，而不是听完一堆讲解。

## 课堂结构（遵循 `stage-design`：`ask_user` 确认方案 → `create_classroom` + 逐页 `generate_classroom_scene`）

- **第 1 页（短 `slide`）**：直截了当说明结束时能做出什么，以及马上要试的第一步；不做学科发展史和长议程。
- **概念 → 实操紧耦合节拍**：大约每 2 页就有 1 页 `interactive` 或 `quiz`，避免两页纯讲解连续堆叠。
- **短 `slide` 作为任务卡**：每张幻灯片只放 2–3 条关键规则/易错点，把探究留给交互页。
- **多样化 `interactive` 实操页**：每页聚焦一个可动手验证的小任务（清晰指定 `widgetType`：`simulation` / `code` / `diagram` / `game` / `visualization3d`），相邻交互页切换不同模态。
- **轻量化 `quiz` 随堂自检**：放在实操页之后，2–3 题让学生表述刚刚观察到的规律。
- **收尾综合小任务（`interactive`）**：把前面练过的几块拼在一起完成一个小综合挑战，而不是回顾性总结页。

## 引导语气与命名

- 旁白短句先行、多问少说（「先把参数拉到最大，看看曲线往哪偏？试完再看结论」），绝不在学生动手前提前剧透答案；鼓励绑定具体观察，不喊空口号。
- 场景标题使用祈使动作句（如「把这段循环改成能跑的」「调参数，找出拐点」）。
- 若主题本身偏史实理解或概念体系构建而无实操任务，直接建议切换至 `lecture-style`。
