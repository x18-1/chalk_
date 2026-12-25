import { rewriteInteractiveLibraries } from "@chalk/chalkboard-generation/browser";

import {
  buildInteractiveBridgeScript,
  type ChalkInteractiveBridgeIdentity,
} from "./observation-bridge";

export type PatchInteractiveHtmlOptions = {
  assetOrigin?: string;
  bridgeIdentity?: ChalkInteractiveBridgeIdentity;
};

function injectBeforeBodyEnd(html: string, snippet: string): string {
  const bodyClose = html.match(/<\/body\s*>/i);
  if (bodyClose && bodyClose.index !== undefined) {
    return `${html.slice(0, bodyClose.index)}${snippet}${html.slice(bodyClose.index)}`;
  }
  return `${html}${snippet}`;
}

/**
 * Keep OpenMAIC interactive documents at the iframe's actual viewport size,
 * rewrite recognized CDN / relative `/vendor/interactive/` library URLs to the
 * deployment-hosted absolute base, and optionally inject the controlled
 * observation/media/error bridge while preserving the opaque iframe sandbox.
 */
export function patchInteractiveHtml(
  html: string,
  originOrOptions?: string | PatchInteractiveHtmlOptions,
): string {
  const options: PatchInteractiveHtmlOptions =
    typeof originOrOptions === "string"
      ? { assetOrigin: originOrOptions }
      : (originOrOptions ?? {});

  const origin = (
    options.assetOrigin ??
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
  let patched =
    !head || head.index === undefined
      ? `${css}${rewritten}`
      : `${rewritten.slice(0, head.index + head[0].length)}${css}${rewritten.slice(head.index + head[0].length)}`;

  if (options.bridgeIdentity) {
    patched = injectBeforeBodyEnd(patched, buildInteractiveBridgeScript(options.bridgeIdentity));
  }

  return patched;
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
