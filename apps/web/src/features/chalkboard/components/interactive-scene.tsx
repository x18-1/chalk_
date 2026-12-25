"use client";

import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject } from "react";
import { AlertTriangle, Eye, RotateCcw } from "lucide-react";
import type { SceneView } from "@chalk/chalkboard";

import styles from "../chalkboard.module.css";
import { patchInteractiveHtml, postInteractiveMessage } from "../lib/interactive-html";
import {
  createChalkInteractiveBridge,
  type ChalkInteractiveBridgeSession,
  type InteractiveSelectedElement,
} from "../lib/observation-bridge";

export function InteractiveScene({
  scene,
  iframeRef,
  interactiveBridgeRef,
  highlightTarget,
  widgetState,
  widgetAnnotation,
  widgetRevealTarget,
  onMediaPlay,
  onElementSelect,
}: {
  scene: SceneView;
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  interactiveBridgeRef?: MutableRefObject<ChalkInteractiveBridgeSession | null>;
  highlightTarget: string | null;
  widgetState: Record<string, unknown> | null;
  widgetAnnotation: { target: string; content?: string } | null;
  widgetRevealTarget: string | null;
  onMediaPlay?: () => void;
  onElementSelect?: (selection: InteractiveSelectedElement) => void;
}) {
  const [frameError, setFrameError] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const rawInstanceId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const documentId = `chalk-interactive-${rawInstanceId}-${reloadNonce}`;

  const html = typeof scene.content.html === "string" ? scene.content.html : "";
  const rawUrl = typeof scene.content.url === "string" && scene.content.url ? scene.content.url : undefined;
  const url = rawUrl && (() => {
    try {
      const parsed = new URL(rawUrl, window.location.href);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
    } catch {
      return undefined;
    }
  })();

  const patchedHtml = useMemo(
    () =>
      html
        ? patchInteractiveHtml(html, {
            bridgeIdentity: { documentId, sceneId: scene.id },
          })
        : undefined,
    [documentId, html, scene.id],
  );

  const onMediaPlayRef = useRef(onMediaPlay);
  const onElementSelectRef = useRef(onElementSelect);

  useEffect(() => {
    onMediaPlayRef.current = onMediaPlay;
  }, [onMediaPlay]);

  useEffect(() => {
    onElementSelectRef.current = onElementSelect;
  }, [onElementSelect]);

  useEffect(() => {
    setRuntimeError(null);
    setFrameError(false);
  }, [scene.id, reloadNonce]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || !patchedHtml) {
      if (interactiveBridgeRef) interactiveBridgeRef.current = null;
      return;
    }
    const bridge = createChalkInteractiveBridge(
      iframe,
      { documentId, sceneId: scene.id },
      {
        onMediaPlay: () => onMediaPlayRef.current?.(),
        onRuntimeError: () => {
          setRuntimeError("互动实验运行遇到一点异常，课堂讲解与讨论不受影响。");
        },
        onElementSelect: (selection) => onElementSelectRef.current?.(selection),
      },
    );
    if (interactiveBridgeRef) interactiveBridgeRef.current = bridge;
    return () => {
      bridge.dispose();
      if (interactiveBridgeRef && interactiveBridgeRef.current === bridge) {
        interactiveBridgeRef.current = null;
      }
    };
  }, [documentId, iframeRef, interactiveBridgeRef, patchedHtml, scene.id]);

  if (!html && !url) {
    return (
      <div className={styles.sceneEmpty}>
        <Eye size={22} />
        <strong>互动内容为空</strong>
        <span>这一步没有可加载的互动课件。</span>
      </div>
    );
  }
  if (frameError) {
    return (
      <div className={styles.sceneEmpty}>
        <AlertTriangle size={22} />
        <strong>互动课件加载失败</strong>
        <span>课堂仍可继续，你可以先阅读教师讲解。</span>
        <button
          type="button"
          onClick={() => {
            setFrameError(false);
            setReloadNonce((n) => n + 1);
          }}
        >
          重新加载
        </button>
      </div>
    );
  }
  return (
    <div className={styles.interactiveFrameWrap}>
      {runtimeError ? (
        <div className={styles.interactiveErrorBanner} role="alert">
          <AlertTriangle size={14} />
          <span>{runtimeError}</span>
          <button
            type="button"
            onClick={() => {
              setRuntimeError(null);
              setReloadNonce((n) => n + 1);
            }}
          >
            <RotateCcw size={12} />
            重新加载
          </button>
        </div>
      ) : null}
      <iframe
        key={documentId}
        ref={iframeRef}
        className={styles.interactiveFrame}
        src={url}
        srcDoc={patchedHtml}
        title={scene.title}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        onLoad={() => {
          setFrameError(false);
          setRuntimeError(null);
          if (highlightTarget) postInteractiveMessage(iframeRef.current, { type: "HIGHLIGHT_ELEMENT", target: highlightTarget });
          if (widgetState) postInteractiveMessage(iframeRef.current, { type: "SET_WIDGET_STATE", state: widgetState });
          if (widgetAnnotation) postInteractiveMessage(iframeRef.current, { type: "ANNOTATE_ELEMENT", ...widgetAnnotation });
          if (widgetRevealTarget) postInteractiveMessage(iframeRef.current, { type: "REVEAL_ELEMENT", target: widgetRevealTarget });
        }}
        onError={() => setFrameError(true)}
      />
    </div>
  );
}
