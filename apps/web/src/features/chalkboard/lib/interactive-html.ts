import { rewriteInteractiveLibraries } from "@chalk/chalkboard-generation/browser";

/**
 * Keep OpenMAIC interactive documents at the iframe's actual viewport size and
 * rewrite recognized CDN / relative `/vendor/interactive/` library URLs to the
 * deployment-hosted absolute base so sandboxed `srcDoc` frames (`null` origin)
 * load KaTeX, Three.js, Chart.js, and Tailwind without external network access.
 */
export function patchInteractiveHtml(html: string, assetOrigin?: string): string {
  const origin = (
    assetOrigin ??
    (typeof window !== "undefined" && window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : "")
  ).replace(/\/$/, "");
  const assetBase = origin ? `${origin}/vendor/interactive` : "/vendor/interactive";

  let rewritten = rewriteInteractiveLibraries(html, assetBase).html;
  if (origin) {
    rewritten = rewritten.replace(
      /(["'(])\/vendor\/interactive\//g,
      `$1${origin}/vendor/interactive/`,
    );
  }

  const css = `<style data-chalkboard-iframe-patch>
html,body{width:100%;height:100%;margin:0;padding:0;overflow-x:hidden;overflow-y:auto;}
body{min-height:100vh;}
</style>`;
  const head = rewritten.match(/<head[^>]*>/i);
  if (!head || head.index === undefined) return `${css}${rewritten}`;
  const insertionPoint = head.index + head[0].length;
  return `${rewritten.slice(0, insertionPoint)}${css}${rewritten.slice(insertionPoint)}`;
}

export type InteractiveWidgetMessage =
  | { type: "HIGHLIGHT_ELEMENT"; target: string; content?: string }
  | { type: "SET_WIDGET_STATE"; state: Record<string, unknown>; content?: string }
  | { type: "ANNOTATE_ELEMENT"; target: string; content?: string }
  | { type: "REVEAL_ELEMENT"; target: string; content?: string };

export function postInteractiveMessage(
  frame: HTMLIFrameElement | null,
  message: InteractiveWidgetMessage,
): void {
  if (!frame?.contentWindow) return;
  const targetOrigin = frame.hasAttribute("srcdoc")
    ? "*"
    : (() => {
      try {
        return new URL(frame.src, window.location.href).origin;
      } catch {
        return window.location.origin;
      }
    })();
  frame.contentWindow.postMessage({ ...message, source: "chalkboard" }, targetOrigin);
}
