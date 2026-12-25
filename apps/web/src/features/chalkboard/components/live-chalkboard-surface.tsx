"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import katex from "katex";
import { Minimize2, Presentation } from "lucide-react";
import {
  SLIDE_RENDERER_STYLES,
  SlideElement,
  SlideRendererProvider,
} from "@chalk/chalkboard-renderer";
import {
  liveChalkboardActionToElement,
  safeKatexOptions,
  type Action,
  type PPTElement,
  type Slide,
} from "@chalk/chalkboard";

import { sanitizeClassroomMarkup } from "../lib/safe-html";
import styles from "../chalkboard.module.css";

const BOARD_WIDTH = 1000;
const BOARD_HEIGHT = 562.5;
const BOARD_THEME = {
  backgroundColor: "#fffdf9",
  themeColors: ["#b85c3b", "#3f7b77", "#d49a43", "#6f668c", "#79955a", "#b86c84"],
  fontColor: "#2b2926",
  fontName: '"Noto Sans SC Variable", "Noto Sans SC", "Microsoft YaHei", sans-serif',
};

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

function elementKey(action: Action) {
  return typeof action.elementId === "string" && action.elementId ? action.elementId : action.id;
}

export function LiveChalkboardSurface({
  elements,
  onClose,
  onElementClick,
}: {
  elements: readonly Action[];
  onClose: () => void;
  onElementClick?: (action: Action) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const update = () => {
      if (node.clientWidth > 0 && node.clientHeight > 0) {
        setScale(Math.min(node.clientWidth / BOARD_WIDTH, node.clientHeight / BOARD_HEIGHT));
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const mapped = useMemo(() => {
    const entries: Array<{ key: string; action: Action; actionType: string; element: PPTElement }> = [];
    for (const action of elements) {
      const element = liveChalkboardActionToElement(action, {
        defaultTextColor: BOARD_THEME.fontColor,
        sanitizeHtml: sanitizeClassroomMarkup,
        renderLatexHtml: renderSafeLatexHtml,
      });
      if (element) {
        entries.push({ key: elementKey(action), action, actionType: action.type, element });
      }
    }
    return entries;
  }, [elements]);

  const syntheticSlide = useMemo<Slide>(
    () => ({
      id: "chalk-live-whiteboard",
      viewportSize: BOARD_WIDTH,
      viewportRatio: BOARD_HEIGHT / BOARD_WIDTH,
      theme: BOARD_THEME,
      background: { type: "solid", color: BOARD_THEME.backgroundColor },
      elements: mapped.map((entry) => entry.element),
    }),
    [mapped],
  );

  return (
    <section className={styles.liveChalkboardSurface} aria-label="实时黑板">
      <header className={styles.liveChalkboardHeader}>
        <div className={styles.liveChalkboardTitle}>
          <span className={styles.liveChalkboardMark}>
            <Presentation size={14} />
          </span>
          <strong>实时黑板</strong>
          <span>课堂 Agent 正在板书 · {elements.length} 项内容</span>
        </div>
        <div className={styles.liveChalkboardActions}>
          <button
            type="button"
            aria-label="收起实时黑板"
            title="收起实时黑板"
            onClick={onClose}
          >
            <Minimize2 size={15} />
          </button>
        </div>
      </header>
      <div className={styles.liveChalkboardCanvas}>
        <div ref={stageRef} className={styles.liveChalkboardStage}>
          <style dangerouslySetInnerHTML={{ __html: SLIDE_RENDERER_STYLES }} />
          {!elements.length ? (
            <div className={styles.liveChalkboardEmpty}>
              <span>实时黑板已打开</span>
              <p>课堂 Agent 正在准备板书。</p>
            </div>
          ) : null}
          <div
            className={styles.liveChalkboardAuthoredLayer}
            aria-label="实时黑板内容"
            style={{
              top: 0,
              left: 0,
              right: "auto",
              bottom: "auto",
              width: BOARD_WIDTH,
              height: BOARD_HEIGHT,
              transform: `scale(${scale})`,
              transformOrigin: "top left",
            }}
          >
            <SlideRendererProvider slide={syntheticSlide} scale={scale} classroomSizing>
              {mapped.map((entry, index) => (
                <div
                  key={entry.key}
                  data-chalkboard-type={entry.actionType}
                  data-chalkboard-element-id={entry.key}
                  role={entry.element.type === "latex" && entry.element.latex ? "img" : undefined}
                  aria-label={
                    entry.element.type === "latex" && entry.element.latex
                      ? `数学公式：${entry.element.latex}`
                      : undefined
                  }
                  style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
                >
                  <SlideElement
                    elementInfo={entry.element}
                    elementIndex={index + 1}
                    theme={BOARD_THEME}
                    animate
                    selectable={entry.element.type === "text" || entry.element.type === "code"}
                    idPrefix="live-chalkboard-element-"
                  />
                  {onElementClick ? (
                    <button
                      type="button"
                      className={styles.liveChalkboardHitTarget}
                      aria-label={`针对板书元素“${entry.key}”提问`}
                      title="点击针对此板书内容提问"
                      style={{
                        left: entry.element.left,
                        top: entry.element.top,
                        width: Math.max(entry.element.width ?? 120, 40),
                        height: Math.max(
                          "height" in entry.element && typeof entry.element.height === "number"
                            ? entry.element.height
                            : 44,
                          32,
                        ),
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        onElementClick(entry.action);
                      }}
                    />
                  ) : null}
                </div>
              ))}
            </SlideRendererProvider>
          </div>
        </div>
      </div>
    </section>
  );
}
