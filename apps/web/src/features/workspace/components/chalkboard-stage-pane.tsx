"use client";

import { useEffect } from "react";
import { Maximize2, Minimize2, X } from "lucide-react";
import type { SceneView } from "@chalk/chalkboard";

import type { SidebarClassroom } from "../../../components/app-sidebar";
import { SlideCanvas } from "../../chalkboard/components/slide-renderer";
import {
  describeSlideElementReference,
  type StageElementReference,
} from "../../chalkboard/lib/element-reference";
import { patchInteractiveHtml } from "../../chalkboard/lib/interactive-html";
import chatStyles from "../../../app/chat/chat.module.css";
import type { ConversationStageScene, WorkspaceStageState } from "../stage-state";
import { ClassroomStageHost, type ClassroomStageMeta } from "./classroom-stage-host";
import styles from "../workspace-stage.module.css";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function StageQuiz({ scene }: { scene: SceneView }) {
  const questions = Array.isArray(scene.content.questions) ? scene.content.questions : [];
  return (
    <div className={styles.sceneStageQuiz}>
      <div className={chatStyles.inlineSceneIntro}>
        <span>CHECKPOINT</span>
        <strong>{questions.length ? `${questions.length} 道练习题` : "知识检查"}</strong>
        <small>即兴练习仅展示题目，不提交作答</small>
      </div>
      {questions.map((rawQuestion, index) => {
        const question = asRecord(rawQuestion);
        const options = Array.isArray(question.options) ? question.options : [];
        const prompt =
          typeof question.question === "string"
            ? question.question
            : typeof question.prompt === "string"
              ? question.prompt
              : "未提供题干";
        return (
          <section
            className={chatStyles.inlineQuestion}
            key={typeof question.id === "string" ? question.id : index}
          >
            <div className={chatStyles.inlineQuestionNumber}>
              QUESTION {String(index + 1).padStart(2, "0")}
            </div>
            <p>{prompt}</p>
            {options.length ? (
              <ul>
                {options.map((rawOption, optionIndex) => {
                  const option = asRecord(rawOption);
                  const label =
                    typeof rawOption === "string"
                      ? rawOption
                      : typeof option.label === "string"
                        ? option.label
                        : String(option.value ?? "");
                  return (
                    <li key={optionIndex}>
                      <span>{String.fromCharCode(65 + optionIndex)}</span>
                      {label}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function StageInteractive({ scene }: { scene: SceneView }) {
  const html = typeof scene.content.html === "string" ? scene.content.html : undefined;
  const rawUrl = typeof scene.content.url === "string" ? scene.content.url : undefined;
  const url = rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : undefined;
  const patchedHtml = html ? patchInteractiveHtml(html) : undefined;
  if (!patchedHtml && !url) {
    return (
      <div className={chatStyles.inlineSceneUnsupported}>互动 Scene 没有可展示的内容。</div>
    );
  }
  return (
    <div className={styles.sceneStageInteractive}>
      <iframe
        title={scene.title}
        src={url}
        srcDoc={patchedHtml}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
      />
    </div>
  );
}

function sceneBadgeLabel(type: SceneView["type"]) {
  if (type === "slide") return "即兴黑板 · 讲解";
  if (type === "interactive") return "即兴黑板 · 互动";
  if (type === "quiz") return "即兴黑板 · 练习";
  return `即兴黑板 · ${type}`;
}

export function ChalkboardStagePane({
  stage,
  conversationScenes,
  isAuthoring = false,
  authoringInterrupted = false,
  isFullscreen,
  isResizing,
  discussionPortalTarget,
  onSelectScene,
  onSelectStageElement,
  onOpenClassroomInStage,
  onStageRunChanged,
  onClassroomsLoaded,
  onClassroomMetaChange,
  onDiscussionTriggered,
  onContinueAuthoring,
  onToggleFullscreen,
  onClose,
}: {
  stage: Exclude<WorkspaceStageState, { kind: "closed" }>;
  conversationScenes: readonly ConversationStageScene[];
  isAuthoring?: boolean;
  authoringInterrupted?: boolean;
  isFullscreen: boolean;
  isResizing: boolean;
  discussionPortalTarget: HTMLElement | null;
  onSelectScene: (item: ConversationStageScene) => void;
  onSelectStageElement?: (reference: StageElementReference) => void;
  onOpenClassroomInStage: (classroomId: string) => void;
  onStageRunChanged?: (runId: string, classroomId: string | null) => void;
  onClassroomsLoaded?: (classrooms: SidebarClassroom[]) => void;
  onClassroomMetaChange?: (meta: ClassroomStageMeta | null) => void;
  onDiscussionTriggered?: () => void;
  onContinueAuthoring?: (missingOrders: number[]) => void;
  onToggleFullscreen: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onToggleFullscreen();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen, onToggleFullscreen]);

  useEffect(() => {
    if (stage.kind !== "classroom") {
      onClassroomMetaChange?.(null);
    }
  }, [onClassroomMetaChange, stage.kind]);

  return (
    <section
      className={`${styles.stagePane} ${isFullscreen ? styles.stagePaneFullscreen : ""}`}
      data-resizing={isResizing ? "true" : undefined}
      aria-label="Chalkboard 舞台"
    >
      {stage.kind === "scene" ? (
        <>
          <header className={styles.stageHeader}>
            <div className={styles.stageHeaderTitle}>
              <span className={styles.stageTypeBadge}>{sceneBadgeLabel(stage.scene.type)}</span>
              <h2 title={stage.scene.title}>{stage.scene.title}</h2>
            </div>
            <div className={styles.stageHeaderActions}>
              <button
                type="button"
                className={styles.stageIconButton}
                aria-label={isFullscreen ? "退出舞台全屏" : "全屏展开舞台"}
                title={isFullscreen ? "退出舞台全屏" : "全屏展开舞台"}
                onClick={onToggleFullscreen}
              >
                {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
              <button
                type="button"
                className={styles.stageIconButton}
                aria-label="收起黑板舞台"
                title="收起黑板舞台"
                onClick={onClose}
              >
                <X size={16} />
              </button>
            </div>
          </header>

          {conversationScenes.length > 1 ? (
            <nav className={styles.stageSceneStrip} aria-label="本对话黑板切换">
              {conversationScenes.map((item, index) => {
                const active = item.toolCallId === stage.toolCallId;
                return (
                  <button
                    key={item.toolCallId}
                    type="button"
                    className={`${styles.stageScenePill} ${active ? styles.stageScenePillActive : ""}`}
                    aria-current={active ? "page" : undefined}
                    title={item.scene.title}
                    onClick={() => onSelectScene(item)}
                  >
                    <span className={styles.stageSceneIndex}>
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className={styles.stageSceneLabel}>{item.scene.title}</span>
                  </button>
                );
              })}
            </nav>
          ) : null}

          <div className={styles.sceneStageBody}>
            <figure
              className={styles.sceneStageFigure}
              aria-label={`Chalkboard Scene：${stage.scene.title}`}
            >
              <figcaption className="srOnly">
                {stage.scene.title} · {sceneBadgeLabel(stage.scene.type)}
              </figcaption>
              {stage.scene.type === "slide" ? (
                <SlideCanvas
                  scene={stage.scene}
                  highlightedElementId={null}
                  onElementClick={
                    onSelectStageElement
                      ? (element) =>
                          onSelectStageElement(
                            describeSlideElementReference(stage.scene.id, element),
                          )
                      : undefined
                  }
                />
              ) : stage.scene.type === "quiz" ? (
                <StageQuiz scene={stage.scene} />
              ) : stage.scene.type === "interactive" ? (
                <StageInteractive scene={stage.scene} />
              ) : (
                <div className={chatStyles.inlineSceneUnsupported}>
                  当前版本只读承载 {stage.scene.type} Scene 内容。
                </div>
              )}
            </figure>
          </div>
        </>
      ) : (
        <ClassroomStageHost
          key={stage.classroomId ?? stage.draftRunId ?? "classroom"}
          classroomId={stage.classroomId}
          draftRunId={stage.draftRunId}
          artifactId={stage.artifactId}
          focusSceneId={stage.focusSceneId}
          isAuthoring={isAuthoring}
          authoringInterrupted={authoringInterrupted}
          fallbackTitle={stage.title}
          isFullscreen={isFullscreen}
          discussionPortalTarget={discussionPortalTarget}
          onOpenClassroomInStage={onOpenClassroomInStage}
          onStageRunChanged={onStageRunChanged}
          onClassroomsLoaded={onClassroomsLoaded}
          onMetaChange={onClassroomMetaChange}
          onDiscussionTriggered={onDiscussionTriggered}
          onContinueAuthoring={onContinueAuthoring}
          onToggleFullscreen={onToggleFullscreen}
          onClose={onClose}
        />
      )}
    </section>
  );
}
