"use client";

import DOMPurify from "dompurify";

function fallbackStripUnsafeMarkup(markup: string): string {
  return markup
    .replace(/<(script|iframe|object|embed|form)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "")
    .replace(/<(script|iframe|object|embed|form)\b[^>]*\/?>/giu, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/giu, "")
    .replace(/\s(href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/giu, "");
}

/** Imported classroom markup is authored content, not trusted application UI. */
export function sanitizeClassroomMarkup(markup: string): string {
  if (typeof DOMPurify?.sanitize === "function") {
    return DOMPurify.sanitize(markup, {
      USE_PROFILES: { html: true, svg: true, svgFilters: false, mathMl: true },
      FORBID_TAGS: ["form", "iframe", "object", "embed"],
      FORBID_ATTR: ["autofocus"],
    });
  }
  return fallbackStripUnsafeMarkup(markup);
}
