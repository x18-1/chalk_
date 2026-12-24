---
name: feynman-learning
title: "费曼学习法"
description: "Turn any concept, lesson, or source material into a Feynman learning cycle where learners explain first, expose the smallest gap, rebuild through Socratic prompts, strip jargon, stress-test analogies, and transfer to a new context."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 费曼学习法

把任何学科内容重构为一轮完整的费曼学习循环。核心对象不是教材，而是学习者当前的解释：先解释、暴露最小缺口、自己重建、剥离术语、拆穿类比、迁移应用，并留下清晰的《费曼学习记录》与下一轮目标。

## 核心原则

1. **学习者先讲，AI 后介入。** 在展示权威定义、教材结论或标准推导之前，先请学习者不查资料用自己的话解释。没有初始解释，就没有费曼循环。
2. **一次只修最小缺口。** 每次只抓当前最关键的 1–2 个跳步、术语替代、错误因果或遗漏，不把整本教材一次性砸给学生。
3. **追问优先于代答。** 先用最少的问题帮学生自己补齐因果链；只有多次追问仍卡住且学生希望看提示时，才提供必要支架或事实。
4. **理解必须经得住去术语、反例与迁移。** 能背术语不等于理解；要能换掉自己用过的术语，指出类比的失效点，并在陌生情境中重新解释。

## 页面内容红线

`Teach-back`、`Jargon Challenge`、`Transfer`、`v1/v2/v3`、`概念定界`、`缺口诊断`、`类比破坏测试`、`费曼循环` 仅作规划语言，不作为学生可见标题或标签。学生可见标题用可执行动作，例如：

- 「先把它讲给一个没学过的人听」
- 「你讲到哪一步卡住了？」
- 「换掉这几个词，再讲一遍」
- 「这个类比会在哪里失效？」
- 「到一个新情境里试试」

## 两种运行方式（Chalk 适配）

1. **对话内实时费曼循环（推荐用于真实逐句诊断）**：
   - 先确定 3 个边界：本轮核心概念、目标听众（如没学过的初一同学）、以及深度要求；
   - 在对话中一步步推进「初始解释 → 最小缺口定位 → 苏格拉底追问 → 去术语重讲 → 类比失效点 → 陌生情境迁移 → 费曼学习记录」；
   - 需要对比结构或可视化时，用 `render_chalkboard` 展示单页对比图或自检卡。
2. **整堂费曼风格 Chalkboard 课堂（遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`））**：
   - 将费曼循环写入 `requirements`（6–8 个 `slide` / `interactive` / `quiz` 场景，不请求 `pbl`）：
     1. `interactive`：明确概念边界，先收集学生初始解释，绝不提前展示标准定义；
     2. `slide` / `interactive`：对照关键因果链，引导学生自检最小卡点；
     3. `interactive`：围绕缺口的结构提示，重写第二版解释并剥离术语；
     4. `interactive` / `quiz`：类比失效点检验与陌生边界情境迁移；
     5. `slide`：沉淀学习者自检清单与下一轮学习目标。
   - 如实说明：预生成课堂页面通过自检支架与旁白模拟追问，需要实时逐句诊断时直接在左侧对话中完成。
