"use client";

import { useCallback, useId, useMemo } from "react";
import katex from "katex";
import {
  SlideCanvas as RendererSlideCanvas,
  type SlideEffects,
} from "@chalk/chalkboard-renderer";
import {
  normalizeSlideCanvas,
  safeKatexOptions,
  type PPTElement,
  type PPTVideoElement,
  type SceneView,
} from "@chalk/chalkboard";

import styles from "../chalkboard.module.css";
import { sanitizeClassroomMarkup } from "../lib/safe-html";

function renderSafeLatexHtml(latex: string): string {
  return sanitizeClassroomMarkup(
    katex.renderToString(
      latex,
      safeKatexOptions({
        displayMode: true,
        output: "htmlAndMathml",
        strict: "ignore",
        throwOnError: false,
      }),
    ),
  );
}

export function SlideCanvas({
  scene,
  highlightedElementId,
  laserElementId = null,
  thumbnail = false,
  onElementClick,
}: {
  scene: SceneView;
  highlightedElementId: string | null;
  laserElementId?: string | null;
  thumbnail?: boolean;
  onElementClick?: (element: PPTElement, event: React.MouseEvent) => void;
}) {
  const slide = useMemo(
    () =>
      normalizeSlideCanvas(scene.content.canvas, {
        id: scene.id,
        geometryMode: "render",
        sanitizeHtml: sanitizeClassroomMarkup,
        renderLatexHtml: renderSafeLatexHtml,
        unsupportedElementText: (type) => `暂不支持课件元素：${type}`,
      }),
    [scene.content.canvas, scene.id],
  );

  const instanceId = useId().replace(/:/g, "");
  const elementIdPrefix = thumbnail ? `slide-thumb-${instanceId}-` : "slide-element-";

  const effects = useMemo<SlideEffects | undefined>(() => {
    if (thumbnail) return undefined;
    const next: SlideEffects = {};
    if (highlightedElementId) {
      next.spotlight = { elementId: highlightedElementId, dimness: 0.3 };
      next.highlight = {
        elementId: highlightedElementId,
        color: "#c15f3c",
        borderWidth: 3,
      };
    }
    if (laserElementId) {
      next.laser = { elementId: laserElementId, color: "#c15f3c" };
    }
    return next.spotlight || next.laser ? next : undefined;
  }, [highlightedElementId, laserElementId, thumbnail]);

  const renderVideo = useCallback(
    (element: PPTVideoElement) => {
      if (!element.src && !element.poster) return null;
      return (
        <video
          className={styles.canvasVideo}
          style={{ width: "100%", height: "100%", objectFit: "contain" }}
          {...(element.src ? { src: element.src } : {})}
          poster={element.poster}
          controls={!thumbnail}
          playsInline
          preload={thumbnail ? "metadata" : "auto"}
          data-video-element
          data-element-id={element.id}
          aria-label="课件视频"
        />
      );
    },
    [thumbnail],
  );

  const handleElementClick = useCallback(
    (element: PPTElement, event: React.MouseEvent) => {
      if (!onElementClick) return;
      // When the learner clicks a borderless/decorative card background shape with no text
      // of its own, resolve the primary text/latex element nested inside that box so "指哪问哪"
      // points at readable content instead of an anonymous empty shape ID.
      if (element.type === "shape" && !element.text?.content) {
        const boxLeft = element.left;
        const boxTop = element.top;
        const boxRight = element.left + element.width;
        const boxBottom = element.top + element.height;
        const shapeArea = element.width * element.height;
        const canvasArea = slide.viewportSize * (slide.viewportSize * slide.viewportRatio);
        if (shapeArea > 0 && shapeArea < canvasArea * 0.45) {
          const innerCandidate = slide.elements.find((candidate) => {
            if (candidate.id === element.id) return false;
            if (candidate.type !== "text" && candidate.type !== "latex") return false;
            const cx = candidate.left + candidate.width / 2;
            const cy = candidate.top + candidate.height / 2;
            return cx >= boxLeft && cx <= boxRight && cy >= boxTop && cy <= boxBottom;
          });
          if (innerCandidate) {
            onElementClick(innerCandidate, event);
            return;
          }
        }
      }
      onElementClick(element, event);
    },
    [onElementClick, slide.elements, slide.viewportRatio, slide.viewportSize],
  );

  const canvasHeight = slide.viewportSize * slide.viewportRatio;

  return (
    <div
      className={`${styles.slideCanvas} ${thumbnail ? styles.slideCanvasThumbnail : ""}`}
      style={thumbnail ? undefined : { aspectRatio: `${slide.viewportSize} / ${canvasHeight}` }}
    >
      <div className={styles.slideCanvasInner} style={{ width: "100%", height: "100%" }}>
        <RendererSlideCanvas
          slide={slide}
          canvasPercentage={100}
          chrome={false}
          elementIdPrefix={elementIdPrefix}
          effects={effects}
          renderVideo={renderVideo}
          videoInteractive={!thumbnail}
          mathPriority={thumbnail ? "background" : "normal"}
          onElementClick={thumbnail ? undefined : handleElementClick}
        />
      </div>
    </div>
  );
}
