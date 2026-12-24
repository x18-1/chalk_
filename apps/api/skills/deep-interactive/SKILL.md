---
name: deep-interactive
title: "深度交互"
description: "Deep Interactive courses where learners manipulate simulations, interactive diagrams, runnable code, games, or 3D visualizations on most pages, with slides reserved for framing and consolidation."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 深度交互课堂设计

默认以**动手操作**而非静态阅读为核心：只有当一页确实没有可操纵对象时才使用 `slide`。

## 课程结构（遵循 `stage-design`：`ask_user` 确认方案 → `create_classroom` + 逐页 `generate_classroom_scene`）

- **第 1 幕（`slide`）**：简短提出本课核心问题，并预告学生即将动手探索什么（仅 1 页）。
- **主体（`interactive` 为主）**：每个交互场景只聚焦**一个机制、一个变量或一个结构**，让学生改变输入即可立刻看到结果变化。
- **收束（`slide` 或 `quiz`）**：汇总并检验操作得出的规律。
- **避免连续同类型交互**：相邻两个 `interactive` 场景不要重复使用同一种 `widgetType`，在「观察（`simulation`）→ 追踪结构（`diagram`/`code`/`visualization3d`）→ 预测决策（`game`）」之间合理切换。

## 交互组件选型

| `widgetType` | 适用学习动作 | 需在需求中写清的要素 |
| --- | --- | --- |
| `simulation` | 调节滑块/参数，实时观察系统或图像响应 | `concept`、具体滑块变量（`keyVariables`） |
| `diagram` | 展开、点击、追踪结构、流程或层级关系 | `diagramType`、关键节点与关系 |
| `code` | 阅读、改动并运行体现核心思想的短代码 | `language`、`concept` |
| `game` | 在规则下连续决策并获得即时反馈 | `gameType`、挑战目标与操作方式 |
| `visualization3d` | 从多角度观察二维幻灯片讲不清的空间结构 | `visualizationType`、对象与观察交互 |

## 命名与单页即兴场景

- 场景标题写学生做什么/发现什么（如「拖动倾角，看射程怎么变」「调参找出拐点」），不写「概念介绍」「知识回顾」。
- 只需一个交互演示就能讲清单个疑问时，直接结合 `slide-craft` 调用 `render_chalkboard`（`type: "interactive"`）在右侧舞台展示；需要多场景系统探究时遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`）。
