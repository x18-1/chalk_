import { describe, expect, it } from "vitest";

import {
  extractAskUserFromToolDetails,
  presentToolActivity,
  skillDisplayName,
  summarizeToolGroup,
} from "../../../src/features/workspace/tool-presentation";

describe("tool presentation", () => {
  it("renders readable Chinese skill titles and reference chips for read_skill and extracts ask_user cards", () => {
    expect(skillDisplayName("stage-design")).toBe("课堂设计");
    expect(skillDisplayName("slide-craft")).toBe("页面设计");
    expect(skillDisplayName("lecture-style")).toBe("大师讲授");
    expect(skillDisplayName("predict-observe-explain")).toBe("预测-观察-解释 (POE)");

    const askCard = extractAskUserFromToolDetails({
      type: "ask_user",
      question: "按这份 10 页明朝课堂方案开建吗？",
      details: "1. 开篇\n2. 洪武废相",
      options: [
        { id: "proceed", label: "就按这个建", recommended: true },
        { id: "compact", label: "做成 6 页精简版" },
      ],
    });
    expect(askCard).toEqual({
      question: "按这份 10 页明朝课堂方案开建吗？",
      details: "1. 开篇\n2. 洪武废相",
      options: [
        { id: "proceed", label: "就按这个建", recommended: true },
        { id: "compact", label: "做成 6 页精简版" },
      ],
    });

    const running = presentToolActivity({
      toolName: "read_skill",
      label: "读取教学技能",
      state: "running",
      args: { name: "predict-observe-explain", reference: "references/inquiry-lesson.md" },
    });
    expect(running.kind).toBe("skill");
    expect(running.label).toBe("读取教学技能");
    expect(running.subject).toBe("预测-观察-解释 (POE)");
    expect(running.chips).toContain("predict-observe-explain");
    expect(running.chips).toContain("参考 · inquiry-lesson.md");
    expect(running.detail).toContain("正在加载");
  });

  it("renders live phase progress and completion chips for create_classroom and generate_classroom_scene", () => {
    const created = presentToolActivity({
      toolName: "create_classroom",
      label: "创建 Chalkboard 课堂",
      state: "complete",
      details: {
        type: "classroom_created",
        title: "勾股定理入门",
        plannedScenes: [
          { order: 1, title: "引入", type: "slide" },
          { order: 2, title: "互动", type: "interactive" },
          { order: 3, title: "小测", type: "quiz" },
        ],
      },
    });
    expect(created.label).toBe("创建课堂");
    expect(created.subject).toBe("勾股定理入门");
    expect(created.chips).toEqual(["规划 3 页"]);

    const runningScene = presentToolActivity({
      toolName: "generate_classroom_scene",
      label: "生成课堂页面",
      state: "running",
      args: { order: 2, title: "面积拼接互动", type: "interactive" },
      progressMessage: "正在生成第 2 页互动实验内容…",
    });
    expect(runningScene.label).toBe("生成第 2 页");
    expect(runningScene.subject).toBe("面积拼接互动");
    expect(runningScene.chips).toEqual(["互动实验"]);
    expect(runningScene.detail).toBe("正在生成第 2 页互动实验内容…");

    const doneScene = presentToolActivity({
      toolName: "generate_classroom_scene",
      label: "生成课堂页面",
      state: "complete",
      details: {
        type: "classroom_scene_added",
        order: 2,
        sceneTitle: "面积拼接互动",
        sceneType: "interactive",
        actionCount: 5,
        sceneCount: 2,
        plannedCount: 3,
      },
    });
    expect(doneScene.chips).toEqual(["互动实验", "5 条讲解动作", "2/3 页就绪"]);
  });

  it("preserves exact generic and MCP label/detail contracts and summarizes collapsible tool groups", () => {
    const generic = presentToolActivity({
      toolName: "fixture_inspection_tool",
      label: "fixture inspection tool",
      state: "complete",
    });
    expect(generic.label).toBe("fixture inspection tool");
    expect(generic.detail).toBe("fixture inspection tool已完成。");

    const outline = presentToolActivity({
      toolName: "start_classroom_generation",
      label: "生成课堂大纲",
      state: "complete",
      details: { type: "classroom_generation", title: "明朝历史入门" },
    });
    expect(outline.label).toBe("生成课堂大纲");
    expect(outline.subject).toBe("明朝历史入门");
    expect(outline.chips).toEqual(["可视化大纲"]);

    const runningGroup = summarizeToolGroup([
      { toolName: "read_skill", label: "读取教学技能", state: "complete", details: { skillName: "predict-observe-explain" } },
      { toolName: "start_classroom_generation", label: "生成课堂大纲", state: "running", args: { title: "明朝历史入门" } },
    ]);
    expect(runningGroup.status).toBe("running");
    expect(runningGroup.liveLine).toContain("生成课堂大纲");

    const settledGroup = summarizeToolGroup([
      { toolName: "read_skill", label: "读取教学技能", state: "complete", details: { skillName: "predict-observe-explain" } },
      { toolName: "start_classroom_generation", label: "生成课堂大纲", state: "complete", details: { title: "明朝历史入门" } },
    ]);
    expect(settledGroup.status).toBe("done");
    expect(settledGroup.settledLine).toBe("已完成 2 个步骤");
    expect(settledGroup.previewLabels).toHaveLength(2);
  });
});
