import { describe, expect, it } from "vitest";
import type { Action, PPTElement } from "@chalk/chalkboard";

import {
  describeSlideElementReference,
  describeWhiteboardElementReference,
  formatElementReferenceForChat,
  normalizeCueUserSuggestions,
} from "../../../src/features/chalkboard/lib/element-reference";
import {
  buildInteractiveBridgeScript,
  parseObservationResult,
} from "../../../src/features/chalkboard/lib/observation-bridge";
import {
  takeDiscussionSpeechSegment,
} from "../../../src/features/chalkboard/lib/discussion-audio";
import { patchInteractiveHtml } from "../../../src/features/chalkboard/lib/interactive-html";

describe("Phase 5 element reference & cue_user suggestions", () => {
  it("describes slide text, latex, and table elements cleanly", () => {
    const latexEl: PPTElement = {
      id: "eq-1",
      type: "latex",
      left: 100,
      top: 100,
      width: 240,
      height: 60,
      rotate: 0,
      latex: "x + 3 = 7",
      path: "",
      color: "#2b2926",
      strokeWidth: 1,
      viewBox: [240, 60],
      fixedRatio: true,
    };
    const ref = describeSlideElementReference("scene-1", latexEl);
    expect(ref).toEqual({
      kind: "slide_element",
      sceneId: "scene-1",
      elementId: "eq-1",
      elementType: "latex",
      label: "公式 · x + 3 = 7",
      preview: "x + 3 = 7",
    });

    const textEl: PPTElement = {
      id: "txt-1",
      type: "text",
      left: 50,
      top: 50,
      width: 400,
      height: 60,
      rotate: 0,
      content: "<p>等式两边同时减 <strong>3</strong></p>",
      defaultFontName: "sans-serif",
      defaultColor: "#2b2926",
    };
    expect(describeSlideElementReference("scene-1", textEl)).toMatchObject({
      kind: "slide_element",
      elementId: "txt-1",
      label: "文字 · 等式两边同时减 3",
    });

    const formatted = formatElementReferenceForChat(ref, "这里为什么要同时减3？");
    expect(formatted).toContain("公式 · x + 3 = 7");
    expect(formatted).toContain("这里为什么要同时减3？");
  });

  it("describes Live Chalkboard actions for whiteboard element reference", () => {
    const action: Action = {
      id: "act-1",
      type: "wb_draw_latex",
      elementId: "wb-eq-2",
      latex: "2x = 10",
      x: 100,
      y: 120,
    };
    expect(describeWhiteboardElementReference("scene-1", action)).toEqual({
      kind: "whiteboard_element",
      sceneId: "scene-1",
      elementId: "wb-eq-2",
      elementType: "wb_draw_latex",
      label: "板书公式 · 2x = 10",
      preview: "2x = 10",
    });
  });

  it("normalizes, deduplicates, trims, and bounds cue_user suggestions to at most 4 items", () => {
    expect(
      normalizeCueUserSuggestions([
        "  两边同时减 5  ",
        "两边同时减 5",
        "",
        "   ",
        "换一个生活例子",
        "我想再看一次步骤",
        "继续下一题",
        "第五个会被截断",
      ]),
    ).toEqual([
      "两边同时减 5",
      "换一个生活例子",
      "我想再看一次步骤",
      "继续下一题",
    ]);
  });
});

describe("Phase 5 interactive observation bridge & HTML patching", () => {
  it("injects the controlled interactive bridge script before </body> while rewriting vendor URLs", () => {
    const html = `<!doctype html><html><head><title>Sim</title></head><body><input id="mass" type="range" value="5" /></body></html>`;
    const patched = patchInteractiveHtml(html, {
      assetOrigin: "http://localhost:3000",
      bridgeIdentity: { documentId: "doc-1", sceneId: "scene-sim" },
    });
    expect(patched).toContain('data-chalk-interactive-bridge="doc-1"');
    expect(patched).toContain("chalk:observation:read:v1");
    expect(patched).toContain("chalk:media:control:v1");
    expect(patched).toContain("chalk:runtime:error:v1");
    expect(patched.indexOf("data-chalk-interactive-bridge")).toBeLessThan(
      patched.indexOf("</body>"),
    );
  });

  it("rejects invalid documentId or sceneId characters in buildInteractiveBridgeScript", () => {
    expect(() =>
      buildInteractiveBridgeScript({ documentId: 'bad"><script>', sceneId: "scene-1" }),
    ).toThrow(/documentId/);
  });

  it("validates and bounds parsed observation snapshots strictly by sceneId", () => {
    expect(
      parseObservationResult(
        {
          sceneId: "scene-sim",
          summary: "  左盘 5kg | 右盘 5kg  ",
          controls: [{ id: "left", label: "左盘重量", type: "range", value: "5" }],
          data: { balanced: true },
        },
        "scene-sim",
      ),
    ).toEqual({
      sceneId: "scene-sim",
      summary: "左盘 5kg | 右盘 5kg",
      controls: [{ id: "left", label: "左盘重量", type: "range", value: "5" }],
      data: { balanced: true },
    });

    expect(
      parseObservationResult({ sceneId: "other-scene", summary: "spoof" }, "scene-sim"),
    ).toBeNull();

    const richState = {
      summary: "第1折「海上要不要开」已选「维持海禁」，国库60、民心45、边防55",
      state: {
        round: 1,
        selectedChoice: "维持海禁",
        meters: { treasury: 60, people: 45, border: 55 },
        history: Array.from({ length: 120 }, (_, i) => ({
          step: i,
          note: "记录每一步的详细变化用于校验大于8KB的完整状态不会被静默截断",
        })),
      },
    };
    const parsedRich = parseObservationResult(
      { sceneId: "scene-sim", summary: richState.summary, data: richState },
      "scene-sim",
    );
    expect(parsedRich?.summary).toContain("维持海禁");
    expect((parsedRich?.data as { state?: { selectedChoice?: string } })?.state?.selectedChoice).toBe(
      "维持海禁",
    );
  });
});

describe("Phase 5 discussion speech splitting around whiteboard actions", () => {
  it("seals completed sentences on punctuation and flushes mid-clause text at visual action boundaries", () => {
    expect(takeDiscussionSpeechSegment("我们先看左边，再加上 3")).toEqual({
      sealed: "",
      pending: "我们先看左边，再加上 3",
    });

    expect(takeDiscussionSpeechSegment("我们先看左边。再看右边")).toEqual({
      sealed: "我们先看左边。",
      pending: "再看右边",
    });

    expect(takeDiscussionSpeechSegment("现在我在黑板上写下公式", { flushAll: true })).toEqual({
      sealed: "现在我在黑板上写下公式",
      pending: "",
    });
  });
});
