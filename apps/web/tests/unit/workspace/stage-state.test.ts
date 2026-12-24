import { describe, expect, it } from "vitest";

import {
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  clampSplitRatio,
  collectConversationScenes,
  extractStageCardFromToolDetails,
  isCardActiveOnStage,
  latestStageStateFromCards,
  stageStateFromCard,
  type ChatStageCardItem,
} from "../../../src/features/workspace/stage-state";

describe("workspace stage state", () => {
  it("extracts render_chalkboard scene details into a stage card", () => {
    const card = extractStageCardFromToolDetails("tool-1", {
      type: "scene",
      scene: {
        id: "scene-1",
        title: "勾股定理示意图",
        order: 0,
        type: "slide",
        content: {
          type: "slide",
          canvas: { elements: [] },
        },
      },
    });

    expect(card).toEqual({
      kind: "scene",
      toolCallId: "tool-1",
      scene: {
        id: "scene-1",
        title: "勾股定理示意图",
        order: 0,
        type: "slide",
        actionCount: 0,
        content: {
          type: "slide",
          canvas: { elements: [] },
        },
      },
    });
  });

  it("extracts start_classroom_generation and open_classroom details while ignoring classroom_list", () => {
    const generation = extractStageCardFromToolDetails("tool-gen", {
      type: "classroom_generation",
      runId: "run-42",
      classroomId: "cls-42",
      title: "二次函数顶点式",
      status: "running",
    });
    expect(generation).toEqual({
      kind: "classroom_generation",
      toolCallId: "tool-gen",
      runId: "run-42",
      classroomId: "cls-42",
      title: "二次函数顶点式",
      status: "running",
    });

    const opened = extractStageCardFromToolDetails("tool-open", {
      type: "classroom_open",
      classroomId: "cls-7",
      title: "三角形全等",
      artifactId: "art-7",
      sceneCount: 4,
    });
    expect(opened).toEqual({
      kind: "classroom_open",
      toolCallId: "tool-open",
      classroomId: "cls-7",
      artifactId: "art-7",
      title: "三角形全等",
      sceneCount: 4,
    });

    expect(
      extractStageCardFromToolDetails("tool-list", {
        type: "classroom_list",
        classrooms: [{ id: "cls-7", title: "三角形全等", updatedAt: "2026-01-01T00:00:00Z" }],
      }),
    ).toBeNull();

    const created = extractStageCardFromToolDetails("tool-create", {
      type: "classroom_created",
      classroomId: "cls-9",
      artifactId: "art-1",
      title: "勾股定理入门",
      plannedScenes: [
        { order: 1, title: "引入", type: "slide" },
        { order: 2, title: "实验", type: "interactive" },
      ],
    });
    expect(created).toEqual({
      kind: "classroom_created",
      toolCallId: "tool-create",
      classroomId: "cls-9",
      artifactId: "art-1",
      title: "勾股定理入门",
      plannedCount: 2,
    });

    const added = extractStageCardFromToolDetails("tool-scene-add", {
      type: "classroom_scene_added",
      classroomId: "cls-9",
      artifactId: "art-2",
      title: "勾股定理入门",
      sceneId: "scene_p1",
      sceneTitle: "引入",
      sceneType: "slide",
      order: 1,
      sceneCount: 1,
      plannedCount: 2,
      actionCount: 3,
    });
    expect(added).toMatchObject({
      kind: "classroom_scene_added",
      classroomId: "cls-9",
      artifactId: "art-2",
      sceneId: "scene_p1",
      order: 1,
    });
    expect(stageStateFromCard(added!)).toEqual({
      kind: "classroom",
      classroomId: "cls-9",
      draftRunId: null,
      artifactId: "art-2",
      focusSceneId: "scene_p1",
      title: "勾股定理入门",
    });
  });

  it("maps stage cards to stage state, tracks active match, and picks latest history stage", () => {
    const sceneCard = extractStageCardFromToolDetails("tool-scene-1", {
      type: "scene",
      scene: {
        id: "s-1",
        title: "面积拼接",
        type: "slide",
        content: { type: "slide", canvas: { elements: [] } },
      },
    })!;
    const classroomCard = extractStageCardFromToolDetails("tool-cls-1", {
      type: "classroom_generation",
      runId: "run-99",
      classroomId: null,
      title: "勾股定理入门",
      status: "queued",
    })!;

    const cards: ChatStageCardItem[] = [sceneCard, classroomCard];
    const latest = latestStageStateFromCards(cards);
    expect(latest).toEqual({
      kind: "classroom",
      classroomId: null,
      draftRunId: "run-99",
      title: "勾股定理入门",
    });

    expect(isCardActiveOnStage(classroomCard, latest)).toBe(true);
    expect(isCardActiveOnStage(sceneCard, latest)).toBe(false);
    expect(isCardActiveOnStage(sceneCard, stageStateFromCard(sceneCard))).toBe(true);
    expect(collectConversationScenes(cards)).toHaveLength(1);
    expect(latestStageStateFromCards([])).toEqual({ kind: "closed" });
  });

  it("clamps split ratio within safe bounds", () => {
    expect(clampSplitRatio(0.1)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(0.9)).toBe(MAX_SPLIT_RATIO);
    expect(clampSplitRatio(0.42)).toBe(0.42);
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO);
  });
});
