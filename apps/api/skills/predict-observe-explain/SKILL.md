---
name: predict-observe-explain
title: "探究课（预测—观察—解释）"
description: "Build an inquiry lesson around a Predict–Observe–Explain (POE) cycle: learners commit to a prediction and reason before inspecting a phenomenon or simulation, record observations, then use evidence to retain, refine, or revise their explanation."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 探究课（预测—观察—解释）

围绕一个条件明确、可观察的现象或数学模型组织学习：先让学习者独立留下预测与理由，再观察现象或操作模拟，最后用具体观察证据说明自己保留、细化或修订了什么解释。预测正确同样能完成探究，不为制造反转而强行否定学习者。

需要详细整课组织或理论边界时，用 `read_skill` 读取 `references/inquiry-lesson.md` 与 `references/theory.md`。

## 三步循环核心要求

1. **先预测与理由（Predict）**：
   - 在现象结果、公式推导或标准结论出现之前，请学习者先写下预测和理由（允许写“尚不确定”并说明正在考虑的可能情况）。
   - 预测阶段只澄清条件与追问理由，不判对错、不提前泄题（注意题干、选项、图例、标题和旁白都不得泄露结果）。
2. **再观察与记录（Observe）**：
   - 通过可视化模拟、数据表或给定材料观察对象、条件、变化与读数；操作前说明观察什么，结果揭示由学习者触发。
   - 观察页标题和控件标签保持中性（如「双轨运动模拟」而不是「同步下落演示」），明确区分示例数据、模型输出与实测数据。
   - 观察阶段先记录「看到了什么」，不默认展开最终解释。
3. **用证据回看并解释（Explain）**：
   - 引导学习者对照初始预测回答：哪条具体观察与预测一致或冲突？它如何支持或限制原理由？现在保留、细化或修正什么？
   - 完成自我解释后再由教师梳理核心关系与适用边界，并给出一道仅改变一个关键条件的迁移新问题。

## 在 Chalk 中的落地方式

- **对话内单轮 POE 探究**：先在对话里收集学生预测，再用 `render_chalkboard` 展示一个中性的交互模拟或数据表，最后在对话中完成证据对照与边界迁移。
- **整堂 POE Chalkboard 课堂（遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`））**：在 `requirements` 中明确要求按「情境与预测任务（不泄题）→ 中性互动观察模拟（`interactive`）→ 证据对比与自我解释（`quiz` 含简答 `short_answer`）→ 条件变式迁移与收束（`slide`/`quiz`）」设计场景，且禁止请求 `pbl`、禁止在观察前泄露答案。
- 只问 POE 方法介绍时，直接简明解释三环节与普通测验的安排差异，不强行建课。
