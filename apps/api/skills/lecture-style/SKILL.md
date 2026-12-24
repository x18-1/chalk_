---
name: lecture-style
title: "大师讲授"
description: "Masterclass lecturing — one continuous explanation carried by dense, well-argued slides, recurring real cases, long connected narration, and rare deliberate checkpoints. Use for 大师课、系统讲解、讲透."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 大师讲授型课堂设计

当学习目标是以一条严密、连贯的逻辑把主题**彻底讲透**（而非动手实操或密集刷题）时使用本风格。

## 课堂结构（遵循 `stage-design`：`ask_user` 确认方案 → `create_classroom` + 逐页 `generate_classroom_scene`）

- **开场第 1 页（`slide`）**：直接抛出本课要回答的核心大问题、为什么值得学、以及讲解路线，不写空洞目录页。
- **主体以逻辑弧（arc）推进的 `slide` 为主**：每 3–5 页构成一条完整论证弧——「核心命题 → 底层机制 → 同一真实案例反复剖析」。不要每页换一个说不清的新例子。
- **少量精准检查点（`quiz`）**：大约每 4–5 页安排 1 个 `quiz`，放在论证弧交界处，考理解迁移而非死记硬背。
- **最多 1–2 页 `interactive`**：仅放在单靠口头讲不清、必须看动态机制的关键处。若需要 3 页以上交互，应改用 `deep-interactive`。
- **以论证收束**：总结本课确立的核心判断、明确适用边界与留白，而不是罗列提纲式要点。

## 内容密度与讲解语气

- 每页承载 4–6 条**完整命题式要点**（如「底数大于 1 时指数增长最终超过任何多项式」而非「指数特点」）。
- 讲解旁白保持连贯、推进式、从容有深度（每段 4–6 句），上一句自然引出下一句；避免「这一页讲……」「太棒了」「让我们开始吧」等空话。
- 标题采用学科论证语言（如「同样加息，为什么长债跌得更狠」「三个反例与它们的共同边界」），不用「概念介绍」「案例分析」。
- 若学生其实需要动手练会一项技能，礼貌说明并切换至 `workshop-style`。
