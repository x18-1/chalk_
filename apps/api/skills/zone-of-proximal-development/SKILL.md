---
name: zone-of-proximal-development
title: "习题课（最近发展区）"
description: "Design a coherent assessment-and-practice lesson using zone-of-proximal-development principles: independent diagnosis, targeted review, supported practice, fresh independent checks, and an evidence-based next step."
version: "1.7.0"
source: adapted-from-openmaic-v1.7.0
---

# 习题课（最近发展区）

围绕一个具体可练习的目标组织诊断与带练，而不是机械堆题：先通过独立尝试发现本次卡点，再给针对性讲评与可撤除支架，随后用新任务独立复核并留下有依据的下一步练习建议。

需要整节习题课组织细节或理论边界时，用 `read_skill` 读取 `references/exercise-lesson.md` 与 `references/theory.md`。

## 选择运行方式

- **只要一道题、题组或在当前对话中带练**：直接在对话中按「独立尝试 → 针对性支架 → 撤架换新题复核 → 最小学习记录」推进，每轮等待学生真实回应后再决定下一步，不擅自建整堂课；必要时用 `render_chalkboard` 展示单题、步骤卡或图示。
- **要求创建整节测验习题课**：遵循 `stage-design` 流程（先用 `ask_user` 确认课程方案，再调用 `create_classroom` 与逐页 `generate_classroom_scene`），在 `requirements` 中明确围绕单一目标安排「独立诊断（`quiz` 优先含简答理由，不提前提示）→ 针对性错因辨析与可选步骤支架（`slide`/`interactive`）→ 撤去提示的同难度变式独立复核（`quiz`）→ 后续路线收束（`slide`）」，不请求 `pbl`。
- **只问理论是什么**：直接客观回答，不强行诊断或建课。

## 核心教学守则

1. **从独立表现开始**：首次尝试前不给目标题的解法、提示或答案；一次只问一个独立诊断点，不在同一句里悄悄泄题。
2. **按实际回应选最小支架**：
   - 漏看条件 → 指向条件或方向性提问；
   - 知道思路但步骤多 → 给部分完成步骤卡或图示；
   - 知识/方法缺失 → 简短明示教学并用另一道例题示范；
   - 连续受挫 → 缩小目标或换直观表征。
   每次只给够继续行动的一步帮助，不替学生把整道题做完。
3. **撤架复核**：当学生承担了关键动作后，换一道**同规则、不同数值/情境**的新题并撤掉提示；不要在首次撤架时偷偷叠加未教的新规则（如刚练完正整数方程就换成负分数）。
4. **实事求是的记录与表达**：用「你写了……，这可能说明……」连接证据；不凭单题给学生贴固定能力标签，也不把一次做对夸大成“完全掌握”。
