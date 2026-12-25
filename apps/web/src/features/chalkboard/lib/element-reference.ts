import type { Action, PPTElement } from "@chalk/chalkboard";

export type StageElementReferenceKind =
  | "slide_element"
  | "whiteboard_element"
  | "interactive_component";

export type StageElementReference = {
  kind: StageElementReferenceKind;
  sceneId: string;
  elementId: string;
  elementType?: string;
  label: string;
  tagName?: string;
  preview?: string;
};

function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim();
}

function truncate(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxLength - 1))}…`;
}

export function describeSlideElementReference(
  sceneId: string,
  element: PPTElement,
): StageElementReference {
  let rawPreview: string;
  let kindLabel: string;

  switch (element.type) {
    case "text":
      kindLabel = "文字";
      rawPreview = stripHtml(element.content);
      break;
    case "latex":
      kindLabel = "公式";
      rawPreview = element.latex.trim();
      break;
    case "shape":
      kindLabel = "图形";
      rawPreview = element.text?.content ? stripHtml(element.text.content) : (element.name ?? "");
      break;
    case "table": {
      kindLabel = "表格";
      const rows = element.data.length;
      const cols = element.data[0]?.length ?? 0;
      rawPreview = rows > 0 && cols > 0 ? `${rows}×${cols} 表格` : "表格";
      break;
    }
    case "chart":
      kindLabel = "图表";
      rawPreview = element.data.legends[0] ?? element.chartType;
      break;
    case "code":
      kindLabel = "代码";
      rawPreview = element.fileName ?? element.language;
      break;
    case "image":
      kindLabel = "图片";
      rawPreview = element.name ?? "课件图片";
      break;
    case "video":
      kindLabel = "视频";
      rawPreview = element.name ?? "课件视频";
      break;
    case "audio":
      kindLabel = "音频";
      rawPreview = element.name ?? "课件音频";
      break;
    case "line":
      kindLabel = "连线";
      rawPreview = element.name ?? "箭头/连线";
      break;
    default:
      kindLabel = "元素";
      rawPreview = "";
  }

  const preview = rawPreview ? truncate(rawPreview, 120) : undefined;
  const label = preview ? `${kindLabel} · ${truncate(preview, 28)}` : `${kindLabel} (${element.id})`;

  return {
    kind: "slide_element",
    sceneId,
    elementId: element.id,
    elementType: element.type,
    label,
    ...(preview ? { preview } : {}),
  };
}

export function describeWhiteboardElementReference(
  sceneId: string,
  action: Action,
): StageElementReference {
  const record = action as unknown as Record<string, unknown>;
  const elementId =
    typeof record.elementId === "string" && record.elementId.trim()
      ? record.elementId.trim()
      : action.id;

  let kindLabel = "板书";
  let rawPreview = "";

  if (action.type === "wb_draw_latex" && typeof record.latex === "string") {
    kindLabel = "板书公式";
    rawPreview = record.latex;
  } else if (action.type === "wb_draw_text" && typeof record.content === "string") {
    kindLabel = "板书文字";
    rawPreview = stripHtml(record.content);
  } else if (action.type === "wb_draw_shape" && typeof record.shape === "string") {
    kindLabel = "板书图形";
    rawPreview = record.shape;
  } else if (action.type === "wb_draw_chart" && typeof record.chartType === "string") {
    kindLabel = "板书图表";
    rawPreview = record.chartType;
  } else if (action.type === "wb_draw_table") {
    kindLabel = "板书表格";
  } else if (action.type === "wb_draw_code") {
    kindLabel = "板书代码";
    rawPreview = typeof record.language === "string" ? record.language : "";
  } else if (action.type === "wb_draw_line") {
    kindLabel = "板书连线";
  }

  const preview = rawPreview ? truncate(rawPreview, 120) : undefined;
  const label = preview ? `${kindLabel} · ${truncate(preview, 28)}` : `${kindLabel} (${elementId})`;

  return {
    kind: "whiteboard_element",
    sceneId,
    elementId,
    elementType: action.type,
    label,
    ...(preview ? { preview } : {}),
  };
}

export function formatElementReferenceForChat(
  reference: StageElementReference,
  question: string,
): string {
  const detail = reference.preview
    ? `「${reference.label}」（内容：${reference.preview}）`
    : `「${reference.label}」`;
  return `关于右侧黑板上的${detail}：${question.trim()}`;
}

export function normalizeCueUserSuggestions(options?: readonly string[]): string[] {
  if (!Array.isArray(options)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of options) {
    if (typeof raw !== "string") continue;
    const label = raw.trim().slice(0, 60);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    normalized.push(label);
    if (normalized.length >= 4) break;
  }
  return normalized;
}
