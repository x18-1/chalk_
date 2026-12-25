"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  BookOpen,
  CircleDashed,
  ExternalLink,
  LoaderCircle,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  RotateCcw,
  Settings2,
  X,
} from "lucide-react";
import { projectScenePresentation, type Action } from "@chalk/chalkboard";

import type { SidebarClassroom } from "../../../components/app-sidebar";
import {
  classroomGenerationApi,
  classroomGenerationErrorMessage,
  settingsApi,
  type BrowserSpeechSettings,
  type ClassroomGenerationRun,
} from "../../../api";
import {
  ChalkboardPlaybackController,
  type RuntimeCommandResult,
} from "../../chalkboard/playback";
import { NotesPanel } from "../../chalkboard/components/notes-panel";
import { PlaybackControls, type PlaybackSpeed } from "../../chalkboard/components/playback-controls";
import { LiveChalkboardSurface } from "../../chalkboard/components/live-chalkboard-surface";
import { QuizScene } from "../../chalkboard/components/quiz-scene";
import { ChatPanel } from "../../chalkboard/components/chat-panel";
import { InteractiveScene } from "../../chalkboard/components/interactive-scene";
import { ClassroomGenerationControl } from "../../chalkboard/components/classroom-generation-control";
import { ClassroomExportMenu } from "../../chalkboard/components/classroom-export-menu";
import { SlideCanvas } from "../../chalkboard/components/slide-renderer";
import { SceneRail } from "../../chalkboard/components/scene-rail";
import { useClassroomPresentation } from "../../chalkboard/hooks/use-classroom-presentation";
import { useClassroomWorkspace } from "../../chalkboard/hooks/use-classroom-workspace";
import { useClassroomRuntime, type DiscussionContext } from "../../chalkboard/hooks/use-classroom-runtime";
import { useClassroomDiscussionBridge } from "../../chalkboard/hooks/use-classroom-discussion-bridge";
import { useSceneNavigation } from "../../chalkboard/hooks/use-scene-navigation";
import { draftSceneSlots, type DraftSceneSlot } from "../../chalkboard/lib/draft-classroom";
import {
  describeSlideElementReference,
  describeWhiteboardElementReference,
} from "../../chalkboard/lib/element-reference";
import type { ChalkInteractiveBridgeSession } from "../../chalkboard/lib/observation-bridge";
import chalkboardStyles from "../../chalkboard/chalkboard.module.css";
import styles from "../workspace-stage.module.css";

export type ClassroomStageMeta = {
  title: string;
  classroomId: string | null;
  canDiscuss: boolean;
  hasActiveTopic: boolean;
  discussionWorking: boolean;
  isDraft: boolean;
};

type PlannedSceneMeta = {
  order: number;
  title: string;
  type: "slide" | "interactive" | "quiz";
};

function readAuthoringPlannedSlots(
  stage: Record<string, unknown> | undefined,
  scenes: ReadonlyArray<{ id: string; order: number; title: string }>,
  isAuthoring: boolean,
): { slots: DraftSceneSlot[]; readyCount: number; plannedCount: number; missingOrders: number[] } | undefined {
  if (!stage || !Array.isArray(stage.plannedScenes)) return undefined;
  const planned = stage.plannedScenes
    .filter((item): item is PlannedSceneMeta => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const record = item as Record<string, unknown>;
      return typeof record.order === "number" && typeof record.title === "string";
    })
    .slice()
    .sort((a, b) => a.order - b.order);
  if (planned.length === 0) return undefined;

  const realScenes = scenes.filter((scene) => scene.id !== "scene_authoring_cover");
  const byOrder = new Map(realScenes.map((scene) => [scene.order, scene]));
  const missingOrders = planned.filter((item) => !byOrder.has(item.order)).map((item) => item.order);

  // Once all planned scenes are ready and authoring is finished, show normal scenes cleanly.
  if (!isAuthoring && missingOrders.length === 0) return undefined;

  const nextPendingOrder = missingOrders[0];
  const slots: DraftSceneSlot[] = planned.map((item) => {
    const existing = byOrder.get(item.order);
    if (existing) {
      return {
        id: existing.id,
        title: existing.title,
        order: existing.order,
        status: "ready" as const,
      };
    }
    return {
      id: `scene_p${item.order}`,
      title: item.title,
      order: item.order,
      status: isAuthoring
        ? item.order === nextPendingOrder
          ? ("running" as const)
          : ("pending" as const)
        : ("failed" as const),
    };
  });

  return {
    slots,
    readyCount: planned.length - missingOrders.length,
    plannedCount: planned.length,
    missingOrders,
  };
}

function actionLabel(action: Action | null, completed: boolean, sceneExhausted: boolean): string {
  if (!action) {
    if (completed) return "课程已完成";
    return sceneExhausted ? "本页讲解已完成" : "等待播放";
  }
  if (action.type === "speech") return "教师讲解";
  if (action.type === "spotlight") return "聚焦课件元素";
  if (action.type === "discussion") return "课堂提问";
  if (action.type === "widget_highlight") return "互动提示";
  return `动作：${action.type}`;
}

function pendingSceneStatusLabel(
  status: DraftSceneSlot["status"],
  phase?: ClassroomGenerationRun["scenes"][number]["phase"],
) {
  if (status === "failed") return "生成暂停";
  if (status === "running") return phase === "actions" ? "正在生成教师讲解" : "正在生成课件内容";
  return "等待生成";
}

function GenerationSceneStatus({
  slot,
  scene,
  busy,
  retryLabel = "重新生成这一幕",
  onRetry,
}: {
  slot: DraftSceneSlot;
  scene: ClassroomGenerationRun["scenes"][number] | null;
  busy: boolean;
  retryLabel?: string;
  onRetry?: () => void;
}) {
  const failed = slot.status === "failed";
  return (
    <section className={chalkboardStyles.pendingSceneCanvas} aria-live="polite">
      <div className={chalkboardStyles.pendingSceneIcon} data-failed={failed || undefined}>
        {failed ? (
          <AlertTriangle size={24} />
        ) : (
          <CircleDashed
            className={slot.status === "running" ? chalkboardStyles.importSpinner : ""}
            size={24}
          />
        )}
      </div>
      <div>
        <span>SCENE {String(slot.order).padStart(2, "0")}</span>
        <h2>
          {failed
            ? "这一幕暂时没有生成完成"
            : slot.status === "running"
              ? pendingSceneStatusLabel(slot.status, scene?.phase)
              : "这一幕正在等待生成"}
        </h2>
        <p>
          {failed
            ? "前面已经完成的课堂内容均已保存且可正常学习。点击下方按钮可以继续补全未完成的页面。"
            : slot.status === "running"
              ? "完成后会自动显示在这里；如果你返回已经生成的 Scene，后台任务仍会继续。"
              : "同一课堂会按照大纲顺序推进。轮到这一幕后，状态会自动更新。"}
        </p>
        {scene?.attempt ? (
          <small>
            第 {scene.attempt} 次生成尝试{scene.error?.code ? ` · ${scene.error.code}` : ""}
          </small>
        ) : null}
        {failed && onRetry ? (
          <button type="button" disabled={busy} onClick={onRetry}>
            <RotateCcw size={15} />
            {retryLabel}
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function ClassroomStageHost({
  classroomId,
  draftRunId,
  artifactId,
  focusSceneId,
  isAuthoring = false,
  authoringInterrupted = false,
  fallbackTitle,
  isFullscreen,
  discussionPortalTarget,
  onOpenClassroomInStage,
  onStageRunChanged,
  onClassroomsLoaded,
  onMetaChange,
  onDiscussionTriggered,
  onContinueAuthoring,
  onToggleFullscreen,
  onClose,
}: {
  classroomId: string | null;
  draftRunId: string | null;
  artifactId?: string | null;
  focusSceneId?: string | null;
  isAuthoring?: boolean;
  authoringInterrupted?: boolean;
  fallbackTitle?: string;
  isFullscreen: boolean;
  discussionPortalTarget: HTMLElement | null;
  onOpenClassroomInStage: (classroomId: string) => void;
  onStageRunChanged?: (runId: string, classroomId: string | null) => void;
  onClassroomsLoaded?: (classrooms: SidebarClassroom[]) => void;
  onMetaChange?: (meta: ClassroomStageMeta) => void;
  onDiscussionTriggered?: () => void;
  onContinueAuthoring?: (missingOrders: number[]) => void;
  onToggleFullscreen: () => void;
  onClose: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [generationBusy, setGenerationBusy] = useState(false);
  const [speechEnabled, setSpeechEnabled] = useState(true);
  const [ttsVolume, setTtsVolume] = useState(1);
  const [ttsMuted, setTtsMuted] = useState(false);
  const [speechSettings, setSpeechSettings] = useState<BrowserSpeechSettings>({
    adapter: "browser",
    language: "zh-CN",
    voiceUri: null,
    rate: 0.95,
    volume: 1,
  });
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1);
  const [autoPlayLecture, setAutoPlayLecture] = useState(false);
  const [discussionContext, setDiscussionContext] = useState<DiscussionContext | null>(null);
  const [sceneRailOpen, setSceneRailOpen] = useState(true);
  const [notesOpen, setNotesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const playbackRef = useRef<ChalkboardPlaybackController | null>(null);
  const interactiveBridgeRef = useRef<ChalkInteractiveBridgeSession | null>(null);
  const lastAppliedFocusRef = useRef<string | null>(null);
  const onDiscussionTriggeredRef = useRef(onDiscussionTriggered);
  onDiscussionTriggeredRef.current = onDiscussionTriggered;
  const onMetaChangeRef = useRef(onMetaChange);
  onMetaChangeRef.current = onMetaChange;

  const {
    executor: playbackExecutor,
    settingsRef: playbackSettingsRef,
    speechBusyRef,
    iframeRef,
    lessonViewportRef,
    highlightedElementId,
    laserElementId,
    highlightTarget,
    widgetState,
    widgetAnnotation,
    widgetRevealTarget,
    liveChalkboard,
    setLiveChalkboard,
    restorePresentation,
  } = useClassroomPresentation(
    {
      autoPlayLecture,
      playbackSpeed,
      speechEnabled,
      ttsMuted,
      ttsVolume,
      speechLanguage: speechSettings.language,
      speechVoiceUri: speechSettings.voiceUri,
      speechRate: speechSettings.rate,
    },
    async ({ topic, prompt, agentId }) => {
      setDiscussionContext({
        topic,
        ...(prompt ? { prompt } : {}),
        ...(agentId ? { triggerAgentId: agentId } : {}),
      });
      onDiscussionTriggeredRef.current?.();
      await playbackRef.current?.pause();
    },
    () => {
      interactiveBridgeRef.current?.pauseMedia();
    },
  );

  const {
    state: {
      classroom,
      learningSession,
      generationRun,
      cursorSaveStatus,
      selectedClassroomId,
      loading,
      error,
    },
    actions: { setCursorSaveStatus, reload: reloadWorkspace, openClassroom },
  } = useClassroomWorkspace({
    requestedClassroomId: classroomId,
    requestedDraftRunId: draftRunId,
    artifactIdHint: artifactId,
    presentationBusyRef: speechBusyRef,
    onOpenClassroom: onOpenClassroomInStage,
    onClassroomsLoaded,
  });

  const {
    state: {
      activeSceneId,
      runtimeState,
      busy: runtimeBusy,
      unsupportedAction,
      notice: runtimeNotice,
    },
    actions: {
      run: runCommand,
      persist,
      sync: syncRuntime,
      notify: setRuntimeNotice,
      clearWarning,
    },
  } = useClassroomRuntime({
    classroom,
    learningSession,
    executor: playbackExecutor,
    playbackSettingsRef,
    restorePresentation,
    setCursorSaveStatus,
    setDiscussionContext,
    controllerRef: playbackRef,
  });

  const busy = runtimeBusy || generationBusy;

  useEffect(() => {
    void settingsApi
      .capabilities()
      .then((settings) => {
        setSpeechSettings(settings.speech);
        setTtsVolume(settings.speech.volume);
      })
      .catch(() => undefined);
  }, []);

  const activeScene = useMemo(
    () => classroom?.scenes.find((scene) => scene.id === activeSceneId) ?? null,
    [activeSceneId, classroom],
  );
  const activeDocumentScene = classroom?.document.scenes.find(
    (scene) => scene.id === activeSceneId,
  );
  const currentAction = runtimeState?.currentAction ?? null;

  const discussionBridge = useClassroomDiscussionBridge({
    classroom,
    learningSession,
    activeScene,
    activeSceneId,
    context: discussionContext,
    setContext: setDiscussionContext,
    speechEnabled,
    ttsMuted,
    ttsVolume,
    speechSettings,
    playbackSpeed,
    playbackMode: runtimeState?.mode ?? null,
    controllerRef: playbackRef,
    playbackExecutor,
    interactiveBridgeRef,
    setLiveChalkboard,
    restorePresentation,
    syncRuntime,
    persist,
    notify: setRuntimeNotice,
  });

  const classroomDiscussion = discussionBridge.discussion;
  const discussionSpeech = discussionBridge.speech;
  const discussionLocked = discussionBridge.state.locked;
  const discussionDraft = discussionBridge.state.draft;
  const voiceStatus = discussionBridge.state.voiceStatus;
  const isListening = discussionBridge.state.isListening;

  const {
    state: {
      selectedPendingSceneId,
      pendingNavigation: pendingSceneNavigation,
      confirming: sceneNavigationConfirming,
    },
    dialogRef: sceneSwitchDialogRef,
    actions: {
      selectScene,
      selectDraftSlot,
      cancel: cancelSceneNavigation,
      confirm: confirmSceneNavigation,
    },
  } = useSceneNavigation({
    classroom,
    busy,
    discussionLocked,
    controllerRef: playbackRef,
    runCommand,
    stopDiscussion: classroomDiscussion.stop,
    interruptDiscussionSpeech: discussionSpeech.interrupt,
    notify: setRuntimeNotice,
  });

  // Jump to a specific scene when the user clicks a page card in the Chat transcript.
  useEffect(() => {
    if (!focusSceneId || !classroom) return;
    const focusKey = `${artifactId ?? ""}:${focusSceneId}`;
    if (lastAppliedFocusRef.current === focusKey) return;
    const target = classroom.scenes.find((scene) => scene.id === focusSceneId);
    if (!target) return;
    lastAppliedFocusRef.current = focusKey;
    if (target.id !== activeSceneId && runtimeState?.mode !== "playing") {
      void selectScene(target.id, target.title);
    }
  }, [activeSceneId, artifactId, classroom, focusSceneId, runtimeState?.mode, selectScene]);

  const command = useCallback(
    async (
      operation: (controller: ChalkboardPlaybackController) => Promise<RuntimeCommandResult>,
    ) => {
      if (discussionLocked) {
        setRuntimeNotice(
          "当前回答仍在生成或朗读。可以切换 Scene，继续播放课件前请先停止这一轮讨论。",
        );
        onDiscussionTriggeredRef.current?.();
        return;
      }
      await runCommand(operation);
    },
    [discussionLocked, runCommand, setRuntimeNotice],
  );

  useEffect(() => {
    const scene = classroom?.document.scenes.find((candidate) => candidate.id === activeSceneId);
    const restored = projectScenePresentation(
      scene?.actions ?? [],
      classroom?.runtime.getState().actionIndex ?? 0,
    );
    setDiscussionContext(restored.discussion ? { topic: restored.discussion } : null);
    restorePresentation(restored);
  }, [activeSceneId, classroom, restorePresentation]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        target?.closest(
          "button, a, input, textarea, select, summary, [role=button], [role=tab], [contenteditable=true]",
        )
      ) {
        return;
      }
      if (!classroom) return;
      if (target && target !== document.body && !hostRef.current?.contains(target)) return;
      if (event.key === "ArrowRight") {
        const nextScene = classroom.scenes[(runtimeState?.sceneIndex ?? -1) + 1];
        if (nextScene) {
          event.preventDefault();
          void selectScene(nextScene.id, nextScene.title);
        }
      }
      if (event.key === "ArrowLeft") {
        const previousScene = classroom.scenes[(runtimeState?.sceneIndex ?? 0) - 1];
        if (previousScene) {
          event.preventDefault();
          void selectScene(previousScene.id, previousScene.title);
        }
      }
      if (event.key === " ") {
        event.preventDefault();
        void command((controller) =>
          runtimeState?.mode === "playing"
            ? controller.pause()
            : runtimeState?.mode === "paused"
              ? controller.resume()
              : controller.start(),
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [classroom, command, runtimeState?.mode, runtimeState?.sceneIndex, selectScene]);

  const resolvedTitle =
    classroom?.document.stage.name ??
    generationRun?.outline?.courseTitle ??
    fallbackTitle ??
    "Chalkboard 课堂";
  const canDiscuss = Boolean(classroom && activeScene && runtimeState);
  const hasActiveTopic = Boolean(
    classroomDiscussion.discussion?.topic ||
      discussionContext?.topic ||
      classroomDiscussion.messages.length > 0,
  );
  const discussionWorking =
    classroomDiscussion.status === "streaming" ||
    classroomDiscussion.status === "stopping" ||
    classroomDiscussion.status === "completing";
  const isDraft = Boolean(generationRun);
  const resolvedClassroomId = selectedClassroomId ?? classroomId ?? generationRun?.classroomId ?? null;

  useEffect(() => {
    onMetaChangeRef.current?.({
      title: resolvedTitle,
      classroomId: resolvedClassroomId,
      canDiscuss,
      hasActiveTopic,
      discussionWorking,
      isDraft,
    });
  }, [canDiscuss, discussionWorking, hasActiveTopic, isDraft, resolvedClassroomId, resolvedTitle]);

  const retryGenerationScene = useCallback(async () => {
    if (!generationRun || busy) return;
    setGenerationBusy(true);
    setRuntimeNotice(null);
    try {
      await classroomGenerationApi.retry(generationRun.id);
      reloadWorkspace();
    } catch (reason) {
      setRuntimeNotice(classroomGenerationErrorMessage(reason));
    } finally {
      setGenerationBusy(false);
    }
  }, [busy, generationRun, reloadWorkspace, setRuntimeNotice]);

  const publishDraft = useCallback(async () => {
    if (!generationRun?.publishReady || busy) return;
    setGenerationBusy(true);
    setRuntimeNotice(null);
    try {
      const result = await classroomGenerationApi.publish(generationRun.id);
      openClassroom(result.classroom.id);
    } catch (reason) {
      setRuntimeNotice(classroomGenerationErrorMessage(reason));
    } finally {
      setGenerationBusy(false);
    }
  }, [busy, generationRun, openClassroom, setRuntimeNotice]);

  const openStandaloneHref = resolvedClassroomId
    ? `/chalkboard?id=${encodeURIComponent(resolvedClassroomId)}`
    : generationRun?.id
      ? `/chalkboard?draft=${encodeURIComponent(generationRun.id)}`
      : "/chalkboard";

  const headerActions = (
    <div className={styles.stageHeaderActions}>
      {canDiscuss && !sceneRailOpen ? (
        <button
          type="button"
          className={styles.stageTextButton}
          aria-label="展开课程场景栏"
          onClick={() => setSceneRailOpen(true)}
        >
          <PanelLeftOpen size={14} />
          页面
        </button>
      ) : null}
      {canDiscuss && classroom ? (
        <ClassroomExportMenu
          compact
          document={classroom.document}
          classroomUrl={
            typeof window !== "undefined"
              ? new URL(openStandaloneHref, window.location.origin).href
              : undefined
          }
          onNotice={setRuntimeNotice}
        />
      ) : null}
      {canDiscuss ? (
        <button
          type="button"
          className={`${styles.stageTextButton} ${notesOpen ? styles.stageTextButtonActive : ""}`}
          aria-expanded={notesOpen}
          onClick={() => setNotesOpen((open) => !open)}
        >
          <BookOpen size={14} />
          讲义
        </button>
      ) : null}
      {canDiscuss ? (
        <div className={chalkboardStyles.settingsWrap}>
          <button
            className={styles.stageIconButton}
            type="button"
            aria-label="课堂语音设置"
            title="课堂语音设置"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((open) => !open)}
          >
            <Settings2 size={15} />
          </button>
          {settingsOpen ? (
            <div className={chalkboardStyles.classroomSettings} role="dialog" aria-label="课堂设置">
              <label>
                <input
                  type="checkbox"
                  checked={speechEnabled}
                  onChange={(event) => setSpeechEnabled(event.target.checked)}
                />
                自动播放教师语音
              </label>
              <span>关闭后仍会显示教师讲解文字。</span>
            </div>
          ) : null}
        </div>
      ) : null}
      <Link
        className={styles.stageIconButton}
        href={openStandaloneHref}
        aria-label="在独立 Chalkboard 页面打开"
        title="在独立 Chalkboard 页面打开"
      >
        <ExternalLink size={15} />
      </Link>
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
  );

  if (loading) {
    return (
      <div ref={hostRef} className={styles.classroomStageBody}>
        <header className={styles.stageHeader}>
          <div className={styles.stageHeaderTitle}>
            <span className={styles.stageTypeBadge}>完整课堂</span>
            <h2>{resolvedTitle}</h2>
          </div>
          {headerActions}
        </header>
        <div className={styles.classroomStageLoading} role="status" aria-live="polite">
          <LoaderCircle className={chalkboardStyles.importSpinner} size={18} />
          <span>正在打开课堂内容…</span>
        </div>
      </div>
    );
  }

  if (generationRun && !generationRun.previewReady && !error) {
    return (
      <div ref={hostRef} className={styles.classroomStageBody}>
        <header className={styles.stageHeader}>
          <div className={styles.stageHeaderTitle}>
            <span className={styles.stageTypeBadge}>课堂生成</span>
            <h2>{resolvedTitle}</h2>
          </div>
          {headerActions}
        </header>
        <div className={styles.classroomStageGenerationWrap}>
          <ClassroomGenerationControl
            embedded
            resumeRunId={generationRun.id}
            onRunUpdated={(nextRun) => {
              onStageRunChanged?.(nextRun.id, nextRun.classroomId ?? resolvedClassroomId);
            }}
            onPublished={openClassroom}
            onPreviewReady={(readyRunId) => {
              onStageRunChanged?.(readyRunId, resolvedClassroomId);
              reloadWorkspace();
            }}
          />
        </div>
      </div>
    );
  }

  if (error || !classroom || !activeScene || !runtimeState) {
    return (
      <div ref={hostRef} className={styles.classroomStageBody}>
        <header className={styles.stageHeader}>
          <div className={styles.stageHeaderTitle}>
            <span className={styles.stageTypeBadge}>完整课堂</span>
            <h2>{resolvedTitle}</h2>
          </div>
          {headerActions}
        </header>
        <div className={styles.classroomStageError}>
          <AlertTriangle size={22} />
          <h3>{error?.title ?? "课堂暂时无法打开"}</h3>
          <p>{error?.message ?? "没有找到可播放的课堂数据。"}</p>
          <div className={styles.classroomStageErrorActions}>
            <button type="button" onClick={reloadWorkspace}>
              <RotateCcw size={14} />
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  const authoringProgress = readAuthoringPlannedSlots(
    classroom.document.stage as Record<string, unknown>,
    classroom.scenes,
    isAuthoring,
  );
  const sceneSlots = generationRun ? draftSceneSlots(generationRun) : authoringProgress?.slots;
  const hasIncompleteAuthoring = Boolean(
    !isDraft && !isAuthoring && authoringProgress && authoringProgress.missingOrders.length > 0,
  );
  const selectedPendingSlot = selectedPendingSceneId
    ? sceneSlots?.find((slot) => slot.id === selectedPendingSceneId && slot.status !== "ready") ??
      null
    : null;
  const selectedPendingScene = selectedPendingSlot
    ? generationRun?.scenes.find((scene) => scene.outlineId === selectedPendingSlot.id) ?? null
    : null;
  const draftWaitingForScenes = Boolean(
    generationRun?.progress && generationRun.progress.completed < generationRun.progress.total,
  );
  const sceneIndex = classroom.scenes.findIndex((scene) => scene.id === activeScene.id);
  const isPlaying = runtimeState.mode === "playing";
  const isCompleted = runtimeState.completed;
  const playbackStatus = isAuthoring
    ? authoringProgress
      ? `正在逐页生成（${authoringProgress.readyCount}/${authoringProgress.plannedCount} 页）…`
      : "正在逐页生成…"
    : hasIncompleteAuthoring && authoringProgress
      ? authoringInterrupted
        ? `生成已中断 · 已完成 ${authoringProgress.readyCount}/${authoringProgress.plannedCount} 页`
        : `已完成 ${authoringProgress.readyCount}/${authoringProgress.plannedCount} 页 · 可继续补全`
      : isCompleted
        ? draftWaitingForScenes
          ? "当前内容已讲完 · 生成中"
          : "课程已完成"
        : isPlaying
          ? "正在播放"
          : runtimeState.mode === "paused"
            ? "已暂停"
            : "准备就绪";

  const cursorStatusLabel =
    cursorSaveStatus === "saving"
      ? "正在保存进度…"
      : cursorSaveStatus === "conflict"
        ? "已恢复较新进度"
        : cursorSaveStatus === "offline"
          ? "离线 · 未保存"
          : cursorSaveStatus === "unsaved"
            ? "未保存"
            : null;

  return (
    <div ref={hostRef} className={styles.classroomStageBody}>
      <header className={styles.stageHeader}>
        <div className={styles.stageHeaderTitle}>
          <span
            className={`${styles.stageTypeBadge} ${hasIncompleteAuthoring ? styles.stageTypeBadgeWarn : ""}`}
          >
            {isAuthoring
              ? "实时建课"
              : hasIncompleteAuthoring
                ? authoringInterrupted
                  ? "生成已中断"
                  : "待补全"
                : isDraft
                  ? "课堂草稿"
                  : "完整课堂"}
          </span>
          <h2 title={resolvedTitle}>{resolvedTitle}</h2>
          <span className={styles.stageStatusText} aria-live="polite">
            <span
              className={`${styles.stageStatusDot} ${hasIncompleteAuthoring ? styles.stageStatusDotWarn : ""}`}
            />
            {cursorStatusLabel ?? playbackStatus}
          </span>
        </div>
        {headerActions}
      </header>

      <div className={styles.classroomStageSplit}>
        {sceneRailOpen ? (
          <div className={styles.embeddedSceneRail}>
            <SceneRail
              embedded
              scenes={classroom.scenes}
              draftSlots={sceneSlots}
              activeId={selectedPendingSceneId ?? activeScene.id}
              onCollapse={() => setSceneRailOpen(false)}
              onSelectDraftSlot={(slot) => void selectDraftSlot(slot)}
              onSelect={(scene) => void selectScene(scene.id, scene.title)}
            />
          </div>
        ) : null}

        <div className={styles.classroomStageLesson}>
          {isDraft && generationRun?.progress ? (
            <section className={chalkboardStyles.draftRuntimeStatus} aria-label="课堂草稿生成状态">
              <div role="status" aria-live="polite">
                {generationRun.publishReady ? (
                  <BookOpen size={15} />
                ) : (
                  <LoaderCircle className={chalkboardStyles.importSpinner} size={15} />
                )}
                <span>
                  <strong>
                    {generationRun.progress.completed} / {generationRun.progress.total} 个场景已就绪
                  </strong>
                  {generationRun.publishReady
                    ? "课堂已完整生成，可以发布为正式课堂。"
                    : "当前场景可正常学习，其余场景继续在后台生成。"}
                </span>
              </div>
              {generationRun.publishReady ? (
                <button type="button" disabled={busy} onClick={() => void publishDraft()}>
                  {busy ? (
                    <LoaderCircle className={chalkboardStyles.importSpinner} size={15} />
                  ) : (
                    <BookOpen size={15} />
                  )}
                  {busy ? "正在校验并发布…" : "校验并发布课堂"}
                </button>
              ) : null}
            </section>
          ) : null}

          <div className={chalkboardStyles.lessonMeta}>
            <span>
              第 {selectedPendingSlot?.order ?? sceneIndex + 1} /{" "}
              {sceneSlots?.length ?? classroom.scenes.length} 节
            </span>
            <strong>{selectedPendingSlot?.title ?? activeScene.title}</strong>
            <span>
              {selectedPendingSlot
                ? pendingSceneStatusLabel(selectedPendingSlot.status, selectedPendingScene?.phase)
                : isCompleted && draftWaitingForScenes
                  ? "当前已生成内容讲解完成"
                  : actionLabel(
                      currentAction,
                      isCompleted,
                      runtimeState.actionIndex >= activeScene.actionCount,
                    )}
            </span>
          </div>

          <div ref={lessonViewportRef} className={chalkboardStyles.lessonViewport}>
            {selectedPendingSlot ? (
              <GenerationSceneStatus
                slot={selectedPendingSlot}
                scene={selectedPendingScene}
                busy={busy}
                retryLabel={isDraft ? "重新生成这一幕" : "继续补全剩余页面"}
                onRetry={
                  isDraft
                    ? () => void retryGenerationScene()
                    : onContinueAuthoring && authoringProgress?.missingOrders.length
                      ? () => onContinueAuthoring(authoringProgress.missingOrders)
                      : undefined
                }
              />
            ) : activeScene.id === "scene_authoring_cover" ? (
              <section className={chalkboardStyles.pendingSceneCanvas} aria-live="polite">
                <div
                  className={chalkboardStyles.pendingSceneIcon}
                  data-failed={!isAuthoring || undefined}
                >
                  {isAuthoring ? (
                    <CircleDashed className={chalkboardStyles.importSpinner} size={24} />
                  ) : (
                    <AlertTriangle size={24} />
                  )}
                </div>
                <div>
                  <span>{isAuthoring ? "正在搭建课堂" : "生成已中断"}</span>
                  <h2>{resolvedTitle}</h2>
                  <p>
                    {isAuthoring
                      ? "正在生成第 1 页课件内容与讲解动作，完成后将自动展示真实页面。"
                      : "第 1 页尚未生成完成，点击下方按钮可从第 1 页继续搭建整堂课。"}
                  </p>
                  {!isAuthoring && onContinueAuthoring ? (
                    <button
                      type="button"
                      onClick={() =>
                        onContinueAuthoring(
                          authoringProgress?.missingOrders.length
                            ? authoringProgress.missingOrders
                            : [1],
                        )
                      }
                    >
                      <RotateCcw size={15} />
                      继续生成课堂
                    </button>
                  ) : null}
                </div>
              </section>
            ) : null}
            {!selectedPendingSlot && activeScene.id !== "scene_authoring_cover" && activeScene.type === "slide" ? (
              <SlideCanvas
                scene={activeScene}
                highlightedElementId={highlightedElementId}
                laserElementId={laserElementId}
                onElementClick={(element) => {
                  discussionBridge.actions.setElementReference(
                    describeSlideElementReference(activeScene.id, element),
                  );
                  onDiscussionTriggeredRef.current?.();
                }}
              />
            ) : null}
            {!selectedPendingSlot && activeScene.type === "interactive" ? (
              <InteractiveScene
                scene={activeScene}
                iframeRef={iframeRef}
                interactiveBridgeRef={interactiveBridgeRef}
                highlightTarget={highlightTarget}
                widgetState={widgetState}
                widgetAnnotation={widgetAnnotation}
                widgetRevealTarget={widgetRevealTarget}
                onMediaPlay={() => {
                  void playbackRef.current?.pause();
                  discussionSpeech.pause();
                }}
                onElementSelect={(selection) => {
                  discussionBridge.actions.setElementReference({
                    kind: "interactive_component",
                    sceneId: selection.sceneId,
                    elementId: selection.elementId,
                    tagName: selection.tagName,
                    label: `互动控件 · ${selection.label}`,
                    ...(selection.preview ? { preview: selection.preview } : {}),
                  });
                  onDiscussionTriggeredRef.current?.();
                }}
              />
            ) : null}
            {!selectedPendingSlot && activeScene.type === "quiz" && learningSession ? (
              <QuizScene
                key={activeScene.id}
                scene={activeScene}
                attempt={learningSession.quizAttempt(activeScene.id)}
                onSubmit={(answers) => learningSession.saveQuizAttempt(activeScene.id, answers)}
              />
            ) : null}
            {!selectedPendingSlot && activeScene.type === "pbl" ? (
              <div className={chalkboardStyles.sceneEmpty}>
                <AlertTriangle size={22} />
                <strong>项目式课堂暂未接入</strong>
                <span>当前版本不会静默跳过这类场景，请返回上一页继续学习。</span>
              </div>
            ) : null}
            {!selectedPendingSlot && liveChalkboard.open ? (
              <LiveChalkboardSurface
                elements={liveChalkboard.elements}
                onClose={() => setLiveChalkboard((current) => ({ ...current, open: false }))}
                onElementClick={(action) => {
                  discussionBridge.actions.setElementReference(
                    describeWhiteboardElementReference(activeScene.id, action),
                  );
                  onDiscussionTriggeredRef.current?.();
                }}
              />
            ) : null}
          </div>

          {!selectedPendingSlot ? (
            <PlaybackControls
              isPlaying={isPlaying}
              busy={busy || sceneNavigationConfirming}
              playbackLocked={discussionLocked}
              canPrevious={runtimeState.sceneIndex > 0}
              canNext={runtimeState.sceneIndex < classroom.scenes.length - 1}
              volume={ttsVolume}
              muted={ttsMuted}
              speed={playbackSpeed}
              autoPlay={autoPlayLecture}
              chalkboardOpen={liveChalkboard.open}
              chalkboardHasContent={liveChalkboard.elements.length > 0}
              lockMessage={discussionLocked ? "回答进行中 · 切换页面会先征求你的确认" : undefined}
              onToggleMute={() => setTtsMuted((value) => !value)}
              onVolumeChange={(value) => {
                setTtsVolume(value);
                if (value > 0) setTtsMuted(false);
              }}
              onCycleSpeed={() =>
                setPlaybackSpeed((value) =>
                  value === 0.75 ? 1 : value === 1 ? 1.25 : value === 1.25 ? 1.5 : value === 1.5 ? 2 : 0.75,
                )
              }
              onPrevious={() => {
                const previousScene = classroom.scenes[runtimeState.sceneIndex - 1];
                if (previousScene) void selectScene(previousScene.id, previousScene.title);
              }}
              onPlayPause={() => {
                if (isCompleted) {
                  void command((controller) => controller.restart());
                  return;
                }
                if (isPlaying) {
                  void command((controller) => controller.pause());
                  return;
                }
                void command((controller) =>
                  runtimeState.mode === "paused" ? controller.resume() : controller.start(),
                );
              }}
              onNext={() => {
                const nextScene = classroom.scenes[runtimeState.sceneIndex + 1];
                if (nextScene) void selectScene(nextScene.id, nextScene.title);
              }}
              onToggleAutoPlay={() =>
                setAutoPlayLecture((value) => {
                  const next = !value;
                  playbackSettingsRef.current.autoPlayLecture = next;
                  return next;
                })
              }
              onToggleChalkboard={() =>
                setLiveChalkboard((current) => ({ ...current, open: !current.open }))
              }
            />
          ) : null}

          {unsupportedAction || runtimeNotice ? (
            <section className={chalkboardStyles.warningSection}>
              <AlertTriangle size={15} />
              <span>
                {runtimeNotice ?? `动作 “${unsupportedAction}” 暂未接入，课堂仍可继续。`}
              </span>
              <button type="button" onClick={clearWarning} aria-label="关闭提示">
                <X size={14} />
              </button>
            </section>
          ) : null}
        </div>

        {notesOpen ? (
          <aside className={styles.notesDrawer} aria-label="本课讲义">
            <div className={styles.notesDrawerHeader}>
              <strong>本页讲义</strong>
              <button
                type="button"
                className={styles.stageIconButton}
                aria-label="关闭讲义"
                onClick={() => setNotesOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className={styles.notesDrawerBody}>
              <NotesPanel
                scene={activeScene}
                actions={activeDocumentScene?.actions ?? []}
                activeActionIndex={runtimeState.actionIndex}
                onPlayFrom={(actionIndex) =>
                  void command((controller) => controller.playFrom(activeScene.id, actionIndex))
                }
              />
            </div>
          </aside>
        ) : null}
      </div>

      {discussionPortalTarget
        ? createPortal(
            <ChatPanel
              sceneIndex={sceneIndex}
              activeSceneId={activeScene.id}
              actionIndex={runtimeState.actionIndex}
              actionCount={activeScene.actionCount}
              discussion={
                classroomDiscussion.discussion?.topic ?? discussionContext?.topic ?? ""
              }
              participants={
                classroomDiscussion.discussion?.participants ??
                classroom.participants.map((participant) => ({
                  ...participant,
                  role:
                    participant.role === "teacher"
                      ? ("teacher" as const)
                      : participant.role === "assistant"
                        ? ("assistant" as const)
                        : ("student" as const),
                  persona: participant.persona ?? "",
                }))
              }
              messages={classroomDiscussion.messages}
              historyDiscussions={discussionBridge.state.historyDiscussions}
              sceneTitleById={Object.fromEntries(
                classroom.scenes.map((scene, index) => [
                  scene.id,
                  { order: index + 1, title: scene.title },
                ]),
              )}
              suggestions={discussionBridge.state.suggestions}
              elementReference={discussionBridge.state.elementReference}
              sentReferences={discussionBridge.state.sentReferences}
              status={classroomDiscussion.status}
              error={classroomDiscussion.error}
              canStart={Boolean(
                discussionContext &&
                  classroomDiscussion.ready &&
                  !classroomDiscussion.discussion &&
                  classroomDiscussion.messages.length === 0 &&
                  classroomDiscussion.status === "idle",
              )}
              canComplete={classroomDiscussion.discussion?.status === "active"}
              draft={discussionDraft}
              voiceStatus={voiceStatus}
              speechState={discussionSpeech.state}
              isListening={isListening}
              onDraftChange={discussionBridge.actions.setDraft}
              onSend={discussionBridge.actions.submit}
              onClearElementReference={discussionBridge.actions.clearElementReference}
              onSelectScene={(targetSceneId) => {
                const target = classroom.scenes.find((candidate) => candidate.id === targetSceneId);
                if (target) void selectScene(target.id, target.title);
              }}
              onToggleVoice={discussionBridge.actions.toggleVoice}
              onStart={() => void classroomDiscussion.startAuthored()}
              onStop={discussionBridge.actions.stop}
              onComplete={() => void discussionBridge.actions.complete()}
              onRetry={classroomDiscussion.retryRestore}
              onPauseSpeech={discussionSpeech.pause}
              onResumeSpeech={discussionSpeech.resume}
            />,
            discussionPortalTarget,
          )
        : null}

      {pendingSceneNavigation ? (
        <dialog
          ref={sceneSwitchDialogRef}
          className={chalkboardStyles.sceneSwitchDialog}
          aria-labelledby="stage-scene-switch-title"
          aria-describedby="stage-scene-switch-description"
          onCancel={(event) => {
            event.preventDefault();
            cancelSceneNavigation();
          }}
        >
          <div className={chalkboardStyles.sceneSwitchDialogIcon} aria-hidden="true">
            <AlertTriangle size={21} />
          </div>
          <div className={chalkboardStyles.sceneSwitchDialogCopy}>
            <h2 id="stage-scene-switch-title">切换到“{pendingSceneNavigation.targetLabel}”？</h2>
            <p id="stage-scene-switch-description">
              当前回答仍在生成或朗读。切换将停止这一轮回答和语音；已经完成的讨论记录会保留，返回后仍可继续追问。
            </p>
          </div>
          <div className={chalkboardStyles.sceneSwitchDialogActions}>
            <button
              type="button"
              autoFocus
              disabled={sceneNavigationConfirming}
              onClick={cancelSceneNavigation}
            >
              留在当前页
            </button>
            <button
              type="button"
              disabled={sceneNavigationConfirming}
              onClick={() => void confirmSceneNavigation()}
            >
              {sceneNavigationConfirming ? (
                <>
                  <LoaderCircle className={chalkboardStyles.importSpinner} size={14} />
                  正在停止回答…
                </>
              ) : (
                "停止并切换"
              )}
            </button>
          </div>
        </dialog>
      ) : null}
    </div>
  );
}
