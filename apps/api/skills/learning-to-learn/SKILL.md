---
name: learning-to-learn
title: "学会学习（Learning to Learn）"
description: "Infuse evidence-informed learning strategies and metacognition into a concept-centered lesson as a parallel goal: retrieval practice, self-explanation, prediction before feedback, monitoring understanding, and deliberate review."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 学会学习（Learning to Learn）

把学习策略与元认知作为**平行目标**自然嵌入学科概念教学：不取代学科主线，而是优化学生如何检索、预测、解释、检查与巩固这些概念。

## 先明确双目标

在对话引导或遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`） 前，先明确：
1. **概念目标**：本轮学生要真正理解、解释或迁移的学科核心内容；
2. **学会学习目标**：聚焦 **1–2 种** 最贴合当前任务的学习动作（检索练习、自我解释、先预测后验证、监控理解、间隔复习），不把整套学习科学术语硬塞给学生。

## 内容红线

- 规划词（`学习缝`、`元认知`、`平行目标`）只用于思考与需求规划，不作为学生可见的标题或栏目标签。
- 对学生使用清晰的可执行动作语言：
  - 检索练习 → 「别急着翻答案，先试着写出来」
  - 自我解释 → 「用自己的话说明为什么成立」
  - 先预测后验证 → 「先猜一下变化方向，再拖动滑块验证」
  - 监控理解 → 「是真能讲明白，还是只是看懂了步骤？」

## 四个嵌入点

1. **开场**：讲解前先做一次小检索或初步预测；
2. **概念建立**：得出结论后请学生用自己的话解释“为什么”；
3. **亲手实践**：在 `interactive` / `quiz` 中先作答或预测再看反馈，错答通向查漏与重试；
4. **收束**：同时收住「理解了什么」「怎么学会的」「哪里仍不确定」和「过几天如何再自测一次」。
