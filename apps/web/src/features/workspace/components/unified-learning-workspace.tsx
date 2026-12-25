/*
 * THESIS: LLM-first learning desk where tutoring starts in a calm centered conversation,
 *         and the right Chalkboard stage expands on demand for single-page visuals or full multi-scene classrooms.
 * OWN-WORLD: Warm paper, charcoal ink, restrained clay focus, fine dividers, flat-by-default surfaces.
 * STORY: The learner asks in one unified entrance; when visual explanation or a structured lesson helps,
 *        Chalkboard opens beside the conversation while a single left column seamlessly hosts either the AI tutor or classroom discussion.
 */
"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {
  Activity,
  AlertCircle,
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  FileText,
  Layers,
  List,
  LoaderCircle,
  MessageCircle,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelTop,
  Paperclip,
  Pause,
  Presentation,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  SquarePen,
  X,
} from "lucide-react";

import {
  AppSidebar,
  defaultSidebarConversations,
  type SidebarClassroom,
} from "../../../components/app-sidebar";
import { SettingsDialog } from "../../../components/settings-dialog";
import {
  ApiRequestError,
  chatApi,
  classroomsApi,
  knowledgeBasesApi,
  mediaApi,
  settingsApi,
  uploadsApi,
  type CapabilitySettings,
  type ChatRunSource,
  type ChatSnapshot,
  type ClassroomSummary,
  type KnowledgeBase,
  type MediaCapability,
  type MediaProvider,
  type MediaProviders,
  type Model,
  type ModelSelection,
  type Provider,
  type RagReference,
  type ThinkingLevel,
} from "../../../api";
import { conversationGroup, formatConversationTitle } from "../../../lib/conversations";
import { classifyFailure, interruptedFailure, type ChatFailure } from "../../chat/chat-failure";
import { useBackgroundRuns } from "../../chat/use-background-runs";
import { extractRagReferences, mergeRagReferences } from "../../../app/chat/rag-references";
import styles from "../../../app/chat/chat.module.css";
import {
  DEFAULT_SPLIT_RATIO,
  clampSplitRatio,
  collectConversationScenes,
  extractStageCardFromToolDetails,
  isCardActiveOnStage,
  latestStageStateFromCards,
  stageStateFromCard,
  type ChatStageCardItem,
  type WorkspaceStageState,
} from "../stage-state";
import { ChatStageCard } from "./chat-stage-card";
import { ChalkboardStagePane } from "./chalkboard-stage-pane";
import type { ClassroomStageMeta } from "./classroom-stage-host";
import {
  formatElementReferenceForChat,
  type StageElementReference,
} from "../../chalkboard/lib/element-reference";
import {
  extractAskUserFromToolDetails,
  fallbackToolLabel,
  presentToolActivity,
  skillDisplayName,
  summarizeToolGroup,
} from "../tool-presentation";
import { AskUserCard } from "./ask-user-card";
import stageStyles from "../workspace-stage.module.css";

type Role = "student" | "tutor";
type ToolState = "running" | "approval" | "complete" | "error" | "rejected";

type MessageTool = {
  toolCallId: string;
  approvalRunId?: string;
  toolName: string;
  label: string;
  state: ToolState;
  args?: unknown;
  details?: unknown;
  progressMessage?: string;
  result?: string;
  stageCard?: ChatStageCardItem;
};

type MessageSegment =
  | { kind: "text"; text: string }
  | { kind: "tool"; tool: MessageTool };

type Message = {
  id: string;
  role: Role;
  text: string;
  time: string;
  attachment?: string;
  thinking?: "running";
  tools?: MessageTool[];
  segments: MessageSegment[];
  runStatus?: "aborted" | "failed" | "truncated";
};

type AttachedFile = { id?: string; name: string; status: "uploading" | "ready" };
type RunView = { controller: AbortController; runId?: string };

const DRAFT_STAGE_KEY = "__draft__";
const CLOSED_STAGE: WorkspaceStageState = { kind: "closed" };

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function toSidebarClassroom(classroom: ClassroomSummary): SidebarClassroom {
  return {
    id: classroom.id,
    title: classroom.title,
    ...(classroom.generation
      ? {
          generation: {
            stage: classroom.generation.stage,
            status: classroom.generation.status,
            draftStatus: classroom.generation.draftStatus,
          },
        }
      : {}),
  };
}

function messageText(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (
        block &&
        typeof block === "object" &&
        "type" in block &&
        block.type === "text" &&
        "text" in block
      ) {
        return [String(block.text)];
      }
      return [];
    })
    .join("");
}

function toolCalls(content: unknown): MessageTool[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const value = objectValue(block);
    if (value?.type !== "toolCall" || typeof value.id !== "string" || typeof value.name !== "string") {
      return [];
    }
    return [
      {
        toolCallId: value.id,
        toolName: value.name,
        label: toolLabel(value.name),
        state: "running" as const,
        ...(value.arguments !== undefined ? { args: value.arguments } : {}),
      },
    ];
  });
}

function toolLabel(name: string) {
  return fallbackToolLabel(name);
}

function toolResultText(content: unknown) {
  const text = messageText(content).trim();
  return text.length > 360 ? `${text.slice(0, 357)}...` : text;
}

function isStudentRejectedTool(content: unknown) {
  return toolResultText(content).includes("学生拒绝了这次工具调用");
}

function mergeTools(current: MessageTool[] = [], incoming: MessageTool[]) {
  const merged = [...current];
  for (const tool of incoming) {
    const index = merged.findIndex((item) => item.toolCallId === tool.toolCallId);
    if (index < 0) merged.push(tool);
    else {
      const existing = merged[index]!;
      merged[index] = {
        ...existing,
        ...tool,
        args: tool.args ?? existing.args,
        details: tool.details ?? existing.details,
        progressMessage:
          tool.state === "running"
            ? (tool.progressMessage ?? existing.progressMessage)
            : undefined,
        stageCard: tool.stageCard ?? existing.stageCard,
        state:
          existing.state === "rejected" || tool.state === "rejected"
            ? "rejected"
            : tool.state === "running" && existing.state !== "running"
              ? existing.state
              : tool.state,
      };
    }
  }
  return merged;
}

function appendMessageText(message: Message, text: string) {
  if (!text) return message;
  const segments = [...message.segments];
  const last = segments.at(-1);
  if (last?.kind === "text") {
    segments[segments.length - 1] = { kind: "text", text: `${last.text}${text}` };
  } else {
    segments.push({ kind: "text", text });
  }
  const separator = message.text && last?.kind !== "text" ? "\n\n" : "";
  return { ...message, text: `${message.text}${separator}${text}`, segments };
}

function appendCompletedAssistantText(message: Message, text: string) {
  if (!text) return message;
  const last = message.segments.at(-1);
  if (last?.kind === "text") {
    if (last.text === text) return message;
    if (text.startsWith(last.text)) return appendMessageText(message, text.slice(last.text.length));
  }
  if (message.text.endsWith(text)) return message;
  return appendMessageText(message, text);
}

function mergeMessageTool(message: Message, incoming: MessageTool) {
  const tools = mergeTools(message.tools, [incoming]);
  const tool = tools.find((candidate) => candidate.toolCallId === incoming.toolCallId) ?? incoming;
  const segments = [...message.segments];
  const index = segments.findIndex(
    (segment) => segment.kind === "tool" && segment.tool.toolCallId === incoming.toolCallId,
  );
  if (index < 0) segments.push({ kind: "tool", tool });
  else segments[index] = { kind: "tool", tool };
  return { ...message, tools, segments };
}

const runStatusLabels = { aborted: "已停止", failed: "未完成", truncated: "回答已截断" };

function messageStatus(reason: unknown): Message["runStatus"] {
  if (reason === "aborted") return "aborted";
  if (reason === "length") return "truncated";
  if (reason === "error") return "failed";
}

function endMessage(message: Message, runStatus: "aborted" | "failed"): Message {
  let updated = message;
  for (const tool of message.tools ?? []) {
    if (tool.state === "running" || tool.state === "approval") {
      updated = mergeMessageTool(updated, { ...tool, state: "error" });
    }
  }
  return {
    ...updated,
    runStatus: updated.runStatus === "truncated" ? "truncated" : runStatus,
    thinking: undefined,
  };
}

function temporaryConversationTitle(message: string) {
  const trimmed = message.trim();
  const firstSentence = trimmed.split(/[。！？!?\r\n]/, 1)[0]?.trim();
  return (firstSentence || trimmed).slice(0, 80);
}

function historyMessages(conversationId: string, rawMessages: Array<Record<string, unknown>>) {
  const parsed: Message[] = [];
  let currentTutor: Message | undefined;
  rawMessages.forEach((raw, index) => {
    if (raw.role === "user") {
      currentTutor = undefined;
      parsed.push({
        id: `${conversationId}-${String(raw.timestamp ?? index)}`,
        role: "student",
        text: messageText(raw.content),
        time: formatMessageTime(raw.timestamp),
        segments: [],
      });
      return;
    }
    if (raw.role === "assistant") {
      if (!currentTutor) {
        currentTutor = {
          id: `${conversationId}-${String(raw.timestamp ?? index)}`,
          role: "tutor",
          text: "",
          time: formatMessageTime(raw.timestamp),
          tools: [],
          segments: [],
        };
        parsed.push(currentTutor);
      }
      const blocks = Array.isArray(raw.content)
        ? raw.content
        : [{ type: "text", text: raw.content }];
      for (const block of blocks) {
        const value = objectValue(block);
        if (value?.type === "text" && typeof value.text === "string") {
          currentTutor = appendMessageText(currentTutor, value.text);
        }
        const [tool] = toolCalls([block]);
        if (tool) currentTutor = mergeMessageTool(currentTutor, tool);
      }
      parsed[parsed.length - 1] = currentTutor;
      currentTutor.runStatus = messageStatus(raw.stopReason) ?? currentTutor.runStatus;
      return;
    }
    if (raw.role === "toolResult" && typeof raw.toolCallId === "string") {
      if (!currentTutor) {
        currentTutor = {
          id: `${conversationId}-tool-${String(raw.timestamp ?? index)}`,
          role: "tutor",
          text: "",
          time: formatMessageTime(raw.timestamp),
          tools: [],
          segments: [],
        };
        parsed.push(currentTutor);
      }
      const toolName = typeof raw.toolName === "string" ? raw.toolName : "tool";
      const rejected = isStudentRejectedTool(raw.content);
      const failed = raw.isError === true;
      const stageCard =
        failed || rejected
          ? undefined
          : extractStageCardFromToolDetails(raw.toolCallId, raw.details) ?? undefined;
      currentTutor = mergeMessageTool(currentTutor, {
        toolCallId: raw.toolCallId,
        toolName,
        label: toolLabel(toolName),
        state: rejected ? "rejected" : failed ? "error" : "complete",
        details: raw.details,
        result: failed ? undefined : toolResultText(raw.content),
        stageCard,
      });
      parsed[parsed.length - 1] = currentTutor;
    }
  });
  return parsed;
}

function collectCardsFromMessages(messages: readonly Message[]): ChatStageCardItem[] {
  const cards: ChatStageCardItem[] = [];
  for (const message of messages) {
    for (const tool of message.tools ?? []) {
      if (tool.stageCard) cards.push(tool.stageCard);
    }
  }
  return cards;
}

function formatMessageTime(timestamp: unknown) {
  if (typeof timestamp !== "number") return "";
  return new Date(timestamp).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

function defaultThinkingLevel(model: Model): ThinkingLevel {
  return model.thinkingLevels.includes("medium") ? "medium" : model.thinkingLevels[0] ?? "off";
}

function resolveModelSelection(
  models: Model[],
  requested: ModelSelection | null,
): ModelSelection | null {
  const requestedModel = requested
    ? models.find(
        (model) => model.providerId === requested.providerId && model.id === requested.modelId,
      )
    : undefined;
  if (requested && requestedModel) {
    return {
      providerId: requested.providerId,
      modelId: requested.modelId,
      thinkingLevel: requestedModel.thinkingLevels.includes(requested.thinkingLevel)
        ? requested.thinkingLevel
        : defaultThinkingLevel(requestedModel),
    };
  }
  const firstModel = models[0];
  return firstModel
    ? {
        providerId: firstModel.providerId,
        modelId: firstModel.id,
        thinkingLevel: defaultThinkingLevel(firstModel),
      }
    : null;
}

function thinkingLevelLabel(level: ThinkingLevel) {
  return (
    {
      off: "关闭",
      minimal: "极简",
      low: "低",
      medium: "中",
      high: "高",
      xhigh: "极高",
      max: "最大",
    } as Record<ThinkingLevel, string>
  )[level];
}

function mediaCapabilityLabel(capability: MediaCapability) {
  return ({ tts: "TTS", asr: "ASR", image: "生图", video: "视频" } as const)[capability];
}

type MediaSelection = { providerId: string; modelId: string | null } | null | undefined;

function preferredMediaModel(provider: MediaProvider, selection: MediaSelection) {
  const candidates = [
    selection?.providerId === provider.id ? selection.modelId : null,
    provider.settings?.modelId,
    provider.defaultModel,
    provider.models[0]?.id,
  ];
  return candidates.find((candidate) => provider.models.some((model) => model.id === candidate)) ?? "";
}

function MediaProviderChoice({
  provider,
  selection,
  onSelect,
}: {
  provider: MediaProvider;
  selection?: MediaSelection;
  onSelect?: (provider: MediaProvider, modelId: string) => void;
}) {
  const preferredModel = preferredMediaModel(provider, selection);
  const [modelId, setModelId] = useState(preferredModel);

  useEffect(() => setModelId(preferredModel), [preferredModel]);

  const active = selection?.providerId === provider.id;
  return (
    <article
      className={`${styles.mediaProviderCard} ${active ? styles.mediaProviderCardActive : ""}`}
    >
      {onSelect ? (
        <label className={styles.mediaProviderSelection}>
          <input
            type="radio"
            name={`${provider.capability}-provider`}
            checked={active}
            onChange={() => onSelect(provider, modelId)}
          />
          <strong>{provider.name}</strong>
        </label>
      ) : (
        <span className={styles.mediaProviderIdentity}>
          <strong>{provider.name}</strong>
        </span>
      )}
      <span className={styles.mediaProviderControls}>
        <select
          className={styles.mediaProviderSelect}
          aria-label={`${provider.name} 模型`}
          value={modelId}
          onChange={(event) => {
            setModelId(event.target.value);
            onSelect?.(provider, event.target.value);
          }}
        >
          {provider.models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </select>
        {(active || !onSelect) && (
          <span className={styles.mediaProviderStatus}>
            {active ? (
              <>
                <Check size={13} />
                当前使用
              </>
            ) : (
              "已配置"
            )}
          </span>
        )}
      </span>
    </article>
  );
}

function currentWorkspaceBasePath() {
  if (typeof window === "undefined") return "/chat";
  return window.location.pathname === "/" ? "/" : "/chat";
}

const initialConversations: typeof defaultSidebarConversations = [];
const emptyConversationMessages: Message[] = [];

export function UnifiedLearningWorkspace() {
  const [conversations, setConversations] = useState(initialConversations);
  const [classrooms, setClassrooms] = useState<SidebarClassroom[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [messagesByConversation, setMessagesByConversation] = useState<Record<string, Message[]>>(
    {},
  );
  const [runViews, setRunViews] = useState<ReadonlyMap<string, RunView>>(() => new Map());
  const { background, restore, forget } = useBackgroundRuns();
  const runningConversationIds = useMemo(
    () => new Set([...background, ...runViews.keys()]),
    [background, runViews],
  );
  const selectedRun = runViews.get(selectedId);
  const [conversationFailures, setConversationFailures] = useState<
    Record<string, ChatFailure | undefined>
  >({});
  const [draft, setDraft] = useState("");
  const [unsentMessages, setUnsentMessages] = useState<Record<string, string>>({});
  const [selectedModel, setSelectedModel] = useState<ModelSelection | null>(null);
  const [modelOptions, setModelOptions] = useState<Model[]>([]);
  const [modelProviders, setModelProviders] = useState<Provider[]>([]);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [activeModelProviderId, setActiveModelProviderId] = useState("");
  const [modelSearch, setModelSearch] = useState("");
  const [mediaProviders, setMediaProviders] = useState<MediaProviders | null>(null);
  const [capabilitySettings, setCapabilitySettings] = useState<CapabilitySettings | null>(null);
  const [mediaCapability, setMediaCapability] = useState<MediaCapability>("tts");
  const [showMediaMenu, setShowMediaMenu] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [attachedFile, setAttachedFile] = useState<AttachedFile | null>(null);
  const [stageElementRef, setStageElementRef] = useState<StageElementReference | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<ChatFailure | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBase[]>([]);
  const [selectedKnowledgeBaseId, setSelectedKnowledgeBaseId] = useState("");
  const [referencesByConversation, setReferencesByConversation] = useState<
    Record<string, RagReference[]>
  >({});
  const [reconnecting, setReconnecting] = useState<Record<string, boolean>>({});
  const [isDraftConversation, setIsDraftConversation] = useState(false);

  // Unified Chalkboard Stage state
  const [stageByConversation, setStageByConversation] = useState<
    Record<string, WorkspaceStageState>
  >({});
  const [stageFullscreen, setStageFullscreen] = useState(false);
  const [splitRatio, setSplitRatio] = useState(DEFAULT_SPLIT_RATIO);
  const [isResizing, setIsResizing] = useState(false);
  const [leftTab, setLeftTab] = useState<"chat" | "discussion">("chat");
  const [classroomMeta, setClassroomMeta] = useState<ClassroomStageMeta | null>(null);
  const [discussionPortalTarget, setDiscussionPortalTarget] = useState<HTMLDivElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const messageViewportRef = useRef<HTMLDivElement>(null);
  const mainRegionRef = useRef<HTMLDivElement>(null);
  const runViewsRef = useRef(new Map<string, RunView>());
  const historyControllersRef = useRef(new Map<string, AbortController>());
  const modelPickerRef = useRef<HTMLDivElement>(null);
  const mediaPickerRef = useRef<HTMLDivElement>(null);
  const stageByConversationRef = useRef<Record<string, WorkspaceStageState>>({});
  const dismissedStageRef = useRef(new Set<string>());
  const prevStageOpenRef = useRef(false);
  const autoCollapsedSidebarRef = useRef(false);

  stageByConversationRef.current = stageByConversation;

  const activeStageKey = selectedId || DRAFT_STAGE_KEY;
  const activeStage = stageByConversation[activeStageKey] ?? CLOSED_STAGE;
  const stageOpen = activeStage.kind !== "closed";
  const showDiscussionSwitch = activeStage.kind === "classroom" && Boolean(classroomMeta?.canDiscuss);

  useEffect(() => {
    const wasOpen = prevStageOpenRef.current;
    prevStageOpenRef.current = stageOpen;
    if (!stageOpen && wasOpen && autoCollapsedSidebarRef.current) {
      autoCollapsedSidebarRef.current = false;
      setSidebarCollapsed(false);
    }
  }, [stageOpen]);

  const references = referencesByConversation[selectedId] ?? [];
  const messages = selectedId
    ? messagesByConversation[selectedId] ?? emptyConversationMessages
    : emptyConversationMessages;
  const conversationStageCards = useMemo(() => collectCardsFromMessages(messages), [messages]);
  const conversationScenes = useMemo(
    () => collectConversationScenes(conversationStageCards),
    [conversationStageCards],
  );
  const canSend =
    workspaceLoaded && !creating && (!selectedId || messagesByConversation[selectedId] !== undefined);
  const isStreaming = Boolean(selectedId && runningConversationIds.has(selectedId));
  const visibleFailure = (selectedId ? conversationFailures[selectedId] : undefined) ?? failure;

  const setStageForKey = useCallback(
    (key: string, nextStage: WorkspaceStageState, options?: { autoCollapse?: boolean }) => {
      const prevStage = stageByConversationRef.current[key];
      const wasOpenForKey = Boolean(prevStage && prevStage.kind !== "closed");
      setStageByConversation((current) => {
        const updated = { ...current, [key]: nextStage };
        stageByConversationRef.current = updated;
        return updated;
      });
      if (
        nextStage.kind !== "closed" &&
        !wasOpenForKey &&
        options?.autoCollapse !== false &&
        typeof window !== "undefined" &&
        window.innerWidth <= 1600
      ) {
        setSidebarCollapsed((current) => {
          if (current) return current;
          autoCollapsedSidebarRef.current = true;
          return true;
        });
      }
    },
    [],
  );

  const refreshClassrooms = useCallback(async () => {
    try {
      const listed = await classroomsApi.list();
      setClassrooms(listed.classrooms.map(toSidebarClassroom));
    } catch {
      // Classroom history is secondary to the active chat session.
    }
  }, []);

  useEffect(() => {
    if (!showDiscussionSwitch && leftTab !== "chat") {
      setLeftTab("chat");
    }
  }, [leftTab, showDiscussionSwitch]);

  useEffect(() => {
    if (!stageOpen && stageFullscreen) {
      setStageFullscreen(false);
    }
  }, [stageFullscreen, stageOpen]);

  useEffect(
    () => () => {
      for (const view of runViewsRef.current.values()) view.controller.abort();
      runViewsRef.current.clear();
      for (const controller of historyControllersRef.current.values()) controller.abort();
      historyControllersRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void classroomsApi
      .list()
      .then((classroomData) => {
        if (!cancelled) setClassrooms(classroomData.classrooms.map(toSidebarClassroom));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadWorkspace() {
      try {
        const [
          conversationData,
          providerData,
          modelData,
          mediaData,
          capabilities,
          knowledgeBaseData,
        ] = await Promise.all([
          chatApi.list(),
          settingsApi.providers(),
          settingsApi.models(),
          mediaApi.providers(),
          settingsApi.capabilities(),
          knowledgeBasesApi.list().catch(() => ({ knowledgeBases: [] as KnowledgeBase[] })),
        ]);
        if (cancelled) return;
        const nextConversations = conversationData.conversations.map((conversation) => ({
          id: conversation.id,
          title: formatConversationTitle(conversation),
          group: conversationGroup(conversation.updatedAt),
        }));
        setConversations(nextConversations);
        restore(conversationData.conversations);
        const nextSelection = resolveModelSelection(modelData.models, providerData.defaultModel);
        setSelectedModel(nextSelection);
        setModelOptions(modelData.models);
        setModelProviders(providerData.providers);
        setMediaProviders(mediaData);
        setCapabilitySettings(capabilities);
        setKnowledgeBases(knowledgeBaseData.knowledgeBases);
        setActiveModelProviderId(nextSelection?.providerId ?? "");
        const query = new URLSearchParams(window.location.search);
        const isNewConversation = query.get("new") === "1";
        const queryId = query.get("conversation");
        const requestedClassroomId = query.get("classroom");
        const requestedDraftRunId = query.get("draft");
        const nextId =
          !isNewConversation &&
          queryId &&
          nextConversations.some((conversation) => conversation.id === queryId)
            ? queryId
            : nextConversations[0]?.id ?? "";
        const targetStageKey = isNewConversation ? DRAFT_STAGE_KEY : nextId || DRAFT_STAGE_KEY;
        if (requestedClassroomId || requestedDraftRunId) {
          setStageForKey(targetStageKey, {
            kind: "classroom",
            classroomId: requestedClassroomId,
            draftRunId: requestedDraftRunId,
          });
        }
        if (nextId && !isNewConversation) {
          setIsDraftConversation(false);
          setSelectedId(nextId);
          await loadConversationMessages(nextId, {
            autoCollapse: Boolean(queryId || requestedClassroomId || requestedDraftRunId),
          });
        }
        if (isNewConversation) {
          setIsDraftConversation(true);
          setSelectedId("");
        }
        if (!cancelled) setWorkspaceLoaded(true);
      } catch (loadError) {
        if (!cancelled) {
          setFailure({
            kind: "network",
            title: "工作区没有加载完成",
            detail: `${loadError instanceof Error ? loadError.message : "加载工作区失败"}。检查连接后重新加载。`,
            action: "reload",
          });
        }
      }
    }
    void loadWorkspace();
    return () => {
      cancelled = true;
    };
    // Initial workspace hydration intentionally runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!showModelMenu && !showMediaMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!modelPickerRef.current?.contains(target)) setShowModelMenu(false);
      if (!mediaPickerRef.current?.contains(target)) setShowMediaMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowModelMenu(false);
        setShowMediaMenu(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showMediaMenu, showModelMenu]);

  useEffect(() => {
    const viewport = messageViewportRef.current;
    if (!viewport || leftTab !== "chat") return;
    let cancelled = false;
    const behavior = messages.length > 0 ? "smooth" : "auto";
    const scrollToLatest = () => {
      if (!cancelled) viewport.scrollTo({ top: viewport.scrollHeight, behavior });
    };
    const frame = requestAnimationFrame(() => requestAnimationFrame(scrollToLatest));
    const timer = window.setTimeout(scrollToLatest, 150);
    void document.fonts?.ready.then(scrollToLatest);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [messages, isStreaming, selectedId, leftTab]);

  const selectedConversation =
    conversations.find((conversation) => conversation.id === selectedId) ?? conversations[0];
  const selectedModelOption = modelOptions.find(
    (option) =>
      option.providerId === selectedModel?.providerId && option.id === selectedModel.modelId,
  );
  const availableProviderGroups = useMemo(
    () =>
      modelProviders
        .filter((provider) => provider.configured)
        .map((provider) => ({
          provider,
          models: modelOptions.filter((model) => model.providerId === provider.id),
        }))
        .filter((group) => group.models.length > 0),
    [modelOptions, modelProviders],
  );
  const activeProviderGroup =
    availableProviderGroups.find((group) => group.provider.id === activeModelProviderId) ??
    availableProviderGroups[0];
  const visibleModelOptions = useMemo(() => {
    const query = modelSearch.trim().toLocaleLowerCase();
    const models = activeProviderGroup?.models ?? [];
    return query
      ? models.filter((model) => `${model.name} ${model.id}`.toLocaleLowerCase().includes(query))
      : models;
  }, [activeProviderGroup, modelSearch]);
  const configuredMediaProviders = useMemo(() => {
    if (!mediaProviders) return [];
    return (
      Object.entries(mediaProviders) as Array<[MediaCapability, MediaProviders[MediaCapability]]>
    ).flatMap(([capability, providers]) =>
      providers
        .filter((provider) => provider.configured && provider.models.length)
        .map((provider) => ({ capability, provider })),
    );
  }, [mediaProviders]);
  const visibleMediaProviders = configuredMediaProviders.filter(
    (item) => item.capability === mediaCapability,
  );

  function resetComposerState() {
    setAttachedFile(null);
    setShowModelMenu(false);
    setDraft("");
    setNotice(null);
    setFailure(null);
  }

  function updateConversationMessages(id: string, update: (messages: Message[]) => Message[]) {
    setMessagesByConversation((current) => ({
      ...current,
      [id]: update(current[id] ?? []),
    }));
  }

  function setRunView(id: string, view?: RunView) {
    if (view) runViewsRef.current.set(id, view);
    else runViewsRef.current.delete(id);
    setRunViews(new Map(runViewsRef.current));
  }

  function setConversationFailure(id: string, nextFailure: ChatFailure | undefined) {
    setConversationFailures((current) => ({ ...current, [id]: nextFailure }));
  }

  function applySnapshot(
    id: string,
    snapshot: ChatSnapshot,
    options?: { autoCollapse?: boolean },
  ) {
    const history = historyMessages(id, snapshot.messages);
    const nextReferences = snapshot.messages.flatMap((message) =>
      message.role === "toolResult" ? extractRagReferences(message.details) : [],
    );
    setMessagesByConversation((current) => ({ ...current, [id]: history }));
    setReferencesByConversation((current) => ({ ...current, [id]: nextReferences }));
    setConversationFailure(id, snapshot.interruptedRun ? interruptedFailure : undefined);

    const existingStage = stageByConversationRef.current[id];
    if ((!existingStage || existingStage.kind === "closed") && !dismissedStageRef.current.has(id)) {
      const historyStage = latestStageStateFromCards(collectCardsFromMessages(history));
      if (historyStage.kind !== "closed") {
        setStageForKey(id, historyStage, options);
      }
    }
  }

  async function loadConversationMessages(
    id: string,
    options?: { autoCollapse?: boolean },
  ) {
    if (runViewsRef.current.has(id)) return;
    historyControllersRef.current.get(id)?.abort();
    const controller = new AbortController();
    historyControllersRef.current.set(id, controller);
    try {
      const snapshot = await chatApi.messages(id, controller.signal);
      if (controller.signal.aborted) return;
      forget(id);
      applySnapshot(id, snapshot, options);
      if (snapshot.activeRun) void watchRun(id, { runId: snapshot.activeRun.id });
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (historyControllersRef.current.get(id) === controller) {
        historyControllersRef.current.delete(id);
      }
    }
  }

  async function selectConversation(id: string) {
    resetComposerState();
    setIsDraftConversation(false);
    setSelectedId(id);
    setLeftTab("chat");
    setStageFullscreen(false);
    const basePath = currentWorkspaceBasePath();
    window.history.replaceState(window.history.state, "", `${basePath}?conversation=${id}`);
    try {
      await loadConversationMessages(id);
    } catch (loadError) {
      setConversationFailure(id, {
        kind: "network",
        title: "对话记录没有加载完成",
        detail: `${loadError instanceof Error ? loadError.message : "加载对话失败"}。检查连接后重新加载这段对话。`,
        action: "reload",
      });
    }
  }

  async function startConversation() {
    setCreating(true);
    resetComposerState();
    try {
      const data = await chatApi.create();
      const next = {
        id: data.conversation.id,
        title: formatConversationTitle(data.conversation),
        group: conversationGroup(data.conversation.updatedAt),
      };
      setConversations((current) => [next, ...current]);
      setIsDraftConversation(false);
      setSelectedId(next.id);
      setMessagesByConversation((current) => ({ ...current, [next.id]: [] }));
      const draftStage = stageByConversationRef.current[DRAFT_STAGE_KEY];
      if (draftStage && draftStage.kind !== "closed") {
        setStageForKey(next.id, draftStage);
        setStageForKey(DRAFT_STAGE_KEY, CLOSED_STAGE);
      }
      const basePath = currentWorkspaceBasePath();
      window.history.replaceState(null, "", `${basePath}?conversation=${next.id}`);
      return next.id;
    } catch (createError) {
      setFailure(classifyFailure(createError));
      return null;
    } finally {
      setCreating(false);
    }
  }

  async function syncConversationTitle(conversationId: string, remainingAttempts = 3): Promise<void> {
    const { conversation } = await chatApi.get(conversationId);
    setConversations((current) =>
      current.map((item) =>
        item.id === conversationId
          ? {
              ...item,
              title: formatConversationTitle(conversation),
              group: conversationGroup(conversation.updatedAt),
            }
          : item,
      ),
    );
    if (conversation.titleSource === "fallback" && remainingAttempts > 0) {
      window.setTimeout(() => {
        void syncConversationTitle(conversationId, remainingAttempts - 1).catch(() => undefined);
      }, 1_500);
    }
  }

  function prepareNewConversation() {
    resetComposerState();
    setIsDraftConversation(true);
    setSelectedId("");
    setLeftTab("chat");
    setStageFullscreen(false);
    setStageForKey(DRAFT_STAGE_KEY, CLOSED_STAGE);
    dismissedStageRef.current.delete(DRAFT_STAGE_KEY);
    const basePath = currentWorkspaceBasePath();
    if (window.location.pathname !== basePath || window.location.search !== "?new=1") {
      window.history.replaceState(window.history.state, "", `${basePath}?new=1`);
    }
  }

  function refreshStaleRun(error: unknown) {
    if (!(error instanceof ApiRequestError) || error.code !== "STALE_RUN") return false;
    if (selectedRun && runViewsRef.current.get(selectedId) === selectedRun) {
      selectedRun.controller.abort();
      setRunView(selectedId);
      setReconnecting((current) => ({ ...current, [selectedId]: false }));
      setNotice("这轮回答已结束，操作没有生效。");
      void loadConversationMessages(selectedId).catch(() =>
        setConversationFailure(selectedId, {
          kind: "network",
          title: "未能更新对话",
          detail: "请检查网络后重新加载。",
          action: "reload",
        }),
      );
    }
    return true;
  }

  async function stopStreaming() {
    if (!selectedRun?.runId || runViewsRef.current.get(selectedId) !== selectedRun) return;
    try {
      await chatApi.abort(selectedId, selectedRun.runId);
    } catch (error) {
      if (refreshStaleRun(error)) return;
      if (runViewsRef.current.get(selectedId) === selectedRun) {
        setNotice("停止请求未送达，请检查网络后再次点击停止。");
      }
      return;
    }
    if (runViewsRef.current.get(selectedId) !== selectedRun) return;
    selectedRun.controller.abort();
    setRunView(selectedId);
    setReconnecting((current) => ({ ...current, [selectedId]: false }));
    updateConversationMessages(selectedId, (current) =>
      current.map((message, index) =>
        index === current.length - 1 && message.role === "tutor"
          ? endMessage(message, "aborted")
          : message,
      ),
    );
  }

  async function sendMessage(event?: React.FormEvent, retryText?: string) {
    event?.preventDefault();
    const rawText = (retryText ?? draft).trim();
    if (!rawText || !canSend) return;
    const activeElementRef = retryText ? null : stageElementRef;
    const text = activeElementRef
      ? formatElementReferenceForChat(activeElementRef, rawText)
      : rawText;
    if (attachedFile?.status === "uploading") {
      setNotice("附件仍在上传，请稍候");
      return;
    }
    let conversationId = selectedId;
    if (!conversationId) conversationId = (await startConversation()) ?? "";
    if (!conversationId) return;
    if (runViewsRef.current.has(conversationId)) return;
    setConversations((current) =>
      current.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, title: temporaryConversationTitle(text) || conversation.title }
          : conversation,
      ),
    );
    setNotice(null);
    setFailure(null);
    setConversationFailure(conversationId, undefined);
    const now = new Date();
    const time = now.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    const studentMessage: Message = {
      id: `student-${Date.now()}`,
      role: "student",
      text,
      time,
      attachment: attachedFile?.name,
      segments: [],
    };
    updateConversationMessages(conversationId, (current) => [...current, studentMessage]);
    setDraft("");
    setAttachedFile(null);
    setStageElementRef(null);
    setReferencesByConversation((current) => ({ ...current, [conversationId]: [] }));
    await watchRun(conversationId, {
      input: {
        message: text,
        model: selectedModel ?? undefined,
        attachmentIds: attachedFile?.id ? [attachedFile.id] : [],
        knowledgeBaseId: selectedKnowledgeBaseId || undefined,
      },
    });
  }

  async function watchRun(conversationId: string, source: ChatRunSource) {
    historyControllersRef.current.get(conversationId)?.abort();
    const controller = new AbortController();
    setRunView(conversationId, { controller, runId: "runId" in source ? source.runId : undefined });

    let currentTutorId = "";
    let skipOptimisticUser = "input" in source;
    let firstUser = true;
    function startReply(student?: Message) {
      const reply: Message = {
        id: `tutor-${crypto.randomUUID()}`,
        role: "tutor",
        text: "",
        time: formatMessageTime(Date.now()),
        tools: [],
        segments: [],
      };
      currentTutorId = reply.id;
      updateConversationMessages(conversationId, (current) =>
        student ? [...current, student, reply] : [...current, reply],
      );
    }
    startReply();
    try {
      await chatApi.stream(
        conversationId,
        source,
        {
          onConnectionChange: (pending) =>
            setReconnecting((current) => ({ ...current, [conversationId]: pending })),
          onSnapshot(snapshot, unsent) {
            applySnapshot(conversationId, snapshot);
            if (unsent) setUnsentMessages((current) => ({ ...current, [conversationId]: unsent.message }));
            skipOptimisticUser = false;
            firstUser = true;
            if (snapshot.activeRun) {
              setRunView(conversationId, { controller, runId: snapshot.activeRun.id });
              startReply();
            }
          },
          onEvent({ type, data }) {
            const tutorId = currentTutorId;
            if (
              type === "run_started" &&
              typeof data.runId === "string" &&
              data.runId !== runViewsRef.current.get(conversationId)?.runId
            ) {
              setRunView(conversationId, { controller, runId: data.runId });
            }
            if (type === "message_completed" && data.message?.role === "user") {
              const student: Message = {
                id: `student-${crypto.randomUUID()}`,
                role: "student",
                text: messageText(data.message.content),
                time: formatMessageTime(data.message.timestamp),
                segments: [],
              };
              if (!firstUser) startReply(student);
              else if (!skipOptimisticUser) {
                updateConversationMessages(conversationId, (current) => [
                  ...current.slice(0, -1),
                  student,
                  ...current.slice(-1),
                ]);
              }
              firstUser = false;
            }
            if (type === "approval_decided") {
              confirmTool(conversationId, tutorId, String(data.toolCallId), data.approved === true);
            }
            if (type === "result" && (data.status === "aborted" || data.status === "failed")) {
              const status = data.status;
              updateConversationMessages(conversationId, (current) =>
                current.map((message) =>
                  message.id === tutorId ? endMessage(message, status) : message,
                ),
              );
            }
            if (type === "text_delta") {
              updateConversationMessages(conversationId, (current) =>
                current.map((message) => {
                  if (message.id !== tutorId) return message;
                  return {
                    ...appendMessageText(message, String(data.delta ?? "")),
                    thinking: undefined,
                  };
                }),
              );
            }
            if (type === "thinking_delta") {
              updateConversationMessages(conversationId, (current) =>
                current.map((message) =>
                  message.id === tutorId && !message.text
                    ? { ...message, thinking: "running" }
                    : message,
                ),
              );
            }
            if (type === "tool_started" || type === "tool_pending") {
              const toolCallId = String(data.toolCallId ?? "");
              const toolName = String(data.toolName ?? "tool");
              const approvalRunId =
                type === "tool_pending"
                  ? runViewsRef.current.get(conversationId)?.runId
                  : undefined;
              flushSync(() => {
                updateConversationMessages(conversationId, (current) =>
                  current.map((message) =>
                    message.id === tutorId
                      ? mergeMessageTool(message, {
                          toolCallId,
                          ...(approvalRunId ? { approvalRunId } : {}),
                          toolName,
                          label:
                            type === "tool_pending"
                              ? String(data.label ?? toolLabel(toolName))
                              : toolLabel(toolName),
                          state: type === "tool_pending" ? "approval" : "running",
                          ...(data.args !== undefined ? { args: data.args } : {}),
                        })
                      : message,
                  ),
                );
              });
            }
            if (type === "tool_updated") {
              const update = objectValue(data.update);
              const details = objectValue(update?.details);
              if (details?.type === "subagent_running" || details?.type === "classroom_scene_progress") {
                const toolCallId = String(data.toolCallId ?? "");
                const progressMessage =
                  typeof details.message === "string" && details.message.trim()
                    ? details.message.trim()
                    : undefined;
                updateConversationMessages(conversationId, (current) =>
                  current.map((message) =>
                    message.id === tutorId
                      ? mergeMessageTool(message, {
                          toolCallId,
                          toolName:
                            message.tools?.find((tool) => tool.toolCallId === toolCallId)
                              ?.toolName ?? String(data.toolName ?? "tool"),
                          label:
                            message.tools?.find((tool) => tool.toolCallId === toolCallId)?.label ??
                            toolLabel(String(data.toolName ?? "tool")),
                          state: "running",
                          ...(progressMessage ? { progressMessage } : {}),
                        })
                      : message,
                  ),
                );
              }
            }
            if (type === "tool_finished") {
              const toolCallId = String(data.toolCallId ?? "");
              const toolName = String(data.toolName ?? "tool");
              const result = objectValue(data.result);
              const ragReferences = extractRagReferences(result?.details);
              if (ragReferences.length) {
                setReferencesByConversation((current) => ({
                  ...current,
                  [conversationId]: mergeRagReferences(
                    current[conversationId] ?? [],
                    ragReferences,
                  ),
                }));
              }
              const resultText = toolResultText(result?.content);
              const rejected = isStudentRejectedTool(result?.content);
              const stageCard =
                data.isError || rejected
                  ? undefined
                  : extractStageCardFromToolDetails(toolCallId, result?.details) ?? undefined;
              updateConversationMessages(conversationId, (current) =>
                current.map((message) =>
                  message.id === tutorId
                    ? mergeMessageTool(message, {
                        toolCallId,
                        toolName,
                        label:
                          message.tools?.find((tool) => tool.toolCallId === toolCallId)?.label ??
                          toolLabel(toolName),
                        state: rejected ? "rejected" : data.isError ? "error" : "complete",
                        details: result?.details,
                        result: data.isError || rejected ? undefined : resultText,
                        stageCard,
                      })
                    : message,
                ),
              );
              if (stageCard) {
                dismissedStageRef.current.delete(conversationId);
                setStageForKey(conversationId, stageStateFromCard(stageCard));
                if (
                  stageCard.kind === "classroom_generation" ||
                  stageCard.kind === "classroom_created" ||
                  stageCard.kind === "classroom_scene_added"
                ) {
                  void refreshClassrooms();
                }
              }
            }
            if (type === "message_completed" && data.message?.role === "assistant") {
              const completedMessage = data.message;
              updateConversationMessages(conversationId, (current) =>
                current.map((message) => {
                  if (message.id !== tutorId) return message;
                  let next = appendCompletedAssistantText(
                    message,
                    messageText(completedMessage.content),
                  );
                  for (const tool of toolCalls(completedMessage.content)) {
                    next = mergeMessageTool(next, tool);
                  }
                  return {
                    ...next,
                    thinking: undefined,
                    runStatus: messageStatus(completedMessage.stopReason) ?? next.runStatus,
                  };
                }),
              );
            }
            if (type === "error") {
              updateConversationMessages(conversationId, (current) =>
                current.map((message) =>
                  message.id === tutorId ? endMessage(message, "failed") : message,
                ),
              );
              setConversationFailure(conversationId, classifyFailure(data, "provider"));
            }
          },
        },
        controller.signal,
      );
    } catch (streamError) {
      if (controller.signal.aborted) return;
      updateConversationMessages(conversationId, (current) =>
        current.map((message) =>
          message.id === currentTutorId ? endMessage(message, "failed") : message,
        ),
      );
      setConversationFailure(conversationId, classifyFailure(streamError));
    } finally {
      if (runViewsRef.current.get(conversationId)?.controller === controller) {
        setRunView(conversationId);
        setReconnecting((current) => ({ ...current, [conversationId]: false }));
        updateConversationMessages(conversationId, (current) =>
          current.map((message) =>
            message.id === currentTutorId ? { ...message, thinking: undefined } : message,
          ),
        );
        void syncConversationTitle(conversationId).catch(() => undefined);
      }
    }
  }

  async function handleAttachment(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !canSend) return;
    event.target.value = "";
    const conversationId = selectedId || (await startConversation());
    if (!conversationId) return;
    setAttachedFile({ name: file.name, status: "uploading" });
    setNotice(`${file.name} 正在上传…`);
    try {
      const contentType = file.type === "application/pdf" ? "application/pdf" : file.type;
      if (!["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(contentType)) {
        throw new Error("仅支持 JPG、PNG、WebP 图片或 PDF 文件");
      }
      const presign = await uploadsApi.presign({
        conversationId,
        filename: file.name,
        contentType,
        size: file.size,
      });
      await uploadsApi.upload(presign.uploadUrl, file, contentType);
      await uploadsApi.confirm(presign.attachmentId);
      setAttachedFile({ id: presign.attachmentId, name: file.name, status: "ready" });
      setNotice(`${file.name} 已添加到这条消息`);
    } catch (uploadError) {
      setAttachedFile(null);
      setNotice(uploadError instanceof Error ? uploadError.message : "文件上传失败");
    }
  }

  function confirmTool(id: string, tutorId: string, toolCallId: string, approved: boolean) {
    updateConversationMessages(id, (current) =>
      current.map((message) => {
        if (message.id !== tutorId) return message;
        const tool = message.tools?.find((item) => item.toolCallId === toolCallId);
        if (!tool || tool.state !== "approval") return message;
        const rest = message.tools?.filter((item) => item !== tool);
        return mergeMessageTool(
          { ...message, tools: rest },
          { ...tool, state: approved ? "running" : "rejected" },
        );
      }),
    );
  }

  async function decideTool(tutorId: string, toolCallId: string, approved: boolean) {
    if (!toolCallId || !selectedRun?.runId || runViewsRef.current.get(selectedId) !== selectedRun) {
      return;
    }
    const pending = messages
      .find((message) => message.id === tutorId)
      ?.tools?.find((tool) => tool.toolCallId === toolCallId);
    if (pending?.state !== "approval" || pending.approvalRunId !== selectedRun.runId) return;
    setFailure(null);
    setConversationFailure(selectedId, undefined);
    try {
      await chatApi.approve(selectedId, toolCallId, approved, selectedRun.runId);
      if (runViewsRef.current.get(selectedId) !== selectedRun) return;
      confirmTool(selectedId, tutorId, toolCallId, approved);
      setNotice(approved ? "已允许这次工具调用" : "已拒绝这次工具调用");
    } catch (approvalError) {
      if (refreshStaleRun(approvalError)) return;
      if (runViewsRef.current.get(selectedId) !== selectedRun) return;
      setConversationFailure(selectedId, classifyFailure(approvalError, "approval"));
    }
  }

  async function steerMessage() {
    const text = draft.trim();
    if (!text || !selectedRun?.runId || runViewsRef.current.get(selectedId) !== selectedRun) return;
    try {
      await chatApi.steer(selectedId, text, selectedRun.runId);
      if (runViewsRef.current.get(selectedId) !== selectedRun) return;
      setDraft("");
      setNotice("引导已加入当前运行");
    } catch (steerError) {
      if (refreshStaleRun(steerError)) return;
      if (runViewsRef.current.get(selectedId) !== selectedRun) return;
      setNotice(steerError instanceof Error ? steerError.message : "发送引导失败");
    }
  }

  function renameConversation(id: string, title: string) {
    void chatApi
      .rename(id, title)
      .then(() => {
        setConversations((current) =>
          current.map((conversation) =>
            conversation.id === id ? { ...conversation, title } : conversation,
          ),
        );
      })
      .catch((renameError) =>
        setNotice(renameError instanceof Error ? renameError.message : "重命名失败"),
      );
  }

  function deleteConversation(id: string) {
    void chatApi
      .delete(id)
      .then(() => {
        historyControllersRef.current.get(id)?.abort();
        runViewsRef.current.get(id)?.controller.abort();
        setRunView(id);
        forget(id);
        dismissedStageRef.current.delete(id);
        const remaining = conversations.filter((conversation) => conversation.id !== id);
        setConversations(remaining);
        setMessagesByConversation((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
        setStageByConversation((current) => {
          const next = { ...current };
          delete next[id];
          stageByConversationRef.current = next;
          return next;
        });
        setConversationFailures((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
        setReferencesByConversation((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
        if (selectedId === id) {
          const next = remaining[0];
          setSelectedId(next?.id ?? "");
          setLeftTab("chat");
          if (next && messagesByConversation[next.id] === undefined) {
            void loadConversationMessages(next.id);
          }
        }
      })
      .catch((deleteError) =>
        setNotice(deleteError instanceof Error ? deleteError.message : "删除失败"),
      );
  }

  function toggleModelMenu() {
    if (!modelOptions.length) {
      setSettingsOpen(true);
      return;
    }
    setShowModelMenu((open) => {
      if (!open) {
        setActiveModelProviderId(
          selectedModel?.providerId ?? availableProviderGroups[0]?.provider.id ?? "",
        );
        setModelSearch("");
      }
      return !open;
    });
  }

  function toggleMediaMenu() {
    setShowModelMenu(false);
    setShowMediaMenu((open) => !open);
  }

  function selectModel(option: Model) {
    const selection = {
      providerId: option.providerId,
      modelId: option.id,
      thinkingLevel: defaultThinkingLevel(option),
    } satisfies ModelSelection;
    setSelectedModel(selection);
    setActiveModelProviderId(option.providerId);
    void settingsApi.saveDefaultModel(selection).catch((saveError) => {
      setNotice(saveError instanceof Error ? saveError.message : "保存模型选择失败");
    });
  }

  function selectModelThinking(option: Model, thinkingLevel: ThinkingLevel) {
    const selection = {
      providerId: option.providerId,
      modelId: option.id,
      thinkingLevel,
    } satisfies ModelSelection;
    setSelectedModel(selection);
    setActiveModelProviderId(option.providerId);
    void settingsApi.saveDefaultModel(selection).catch((saveError) => {
      setNotice(saveError instanceof Error ? saveError.message : "保存思考强度失败");
    });
  }

  async function selectMediaCapability(provider: MediaProvider, modelId: string) {
    const previousSettings = capabilitySettings;
    const videoSelection =
      provider.capability === "video"
        ? {
            providerId: provider.id,
            modelId,
            durationSeconds:
              capabilitySettings?.video?.providerId === provider.id
                ? capabilitySettings.video.durationSeconds
                : provider.durations?.[0] ?? 5,
            resolution:
              capabilitySettings?.video?.providerId === provider.id
                ? capabilitySettings.video.resolution
                : provider.resolutions?.includes("720p")
                  ? ("720p" as const)
                  : ("1080p" as const),
          }
        : null;

    if (capabilitySettings && provider.capability === "image") {
      setCapabilitySettings({
        ...capabilitySettings,
        image: { providerId: provider.id, modelId },
      });
    } else if (capabilitySettings && videoSelection) {
      setCapabilitySettings({ ...capabilitySettings, video: videoSelection });
    }

    try {
      const next =
        provider.capability === "image"
          ? await settingsApi.saveCapabilities({ image: { providerId: provider.id, modelId } })
          : videoSelection
            ? await settingsApi.saveCapabilities({ video: videoSelection })
            : null;
      if (next) {
        setCapabilitySettings(next);
        setNotice(
          `${provider.name} 已设为默认${provider.capability === "image" ? "生图" : "视频"}能力`,
        );
      }
    } catch (saveError) {
      setCapabilitySettings(previousSettings);
      setNotice(saveError instanceof Error ? saveError.message : "保存媒体模型选择失败");
    }
  }

  async function reloadModelCatalog() {
    setSettingsOpen(false);
    try {
      const [providerData, modelData, mediaData, capabilities] = await Promise.all([
        settingsApi.providers(),
        settingsApi.models(),
        mediaApi.providers(),
        settingsApi.capabilities(),
      ]);
      const nextSelection = resolveModelSelection(
        modelData.models,
        selectedModel ?? providerData.defaultModel,
      );
      setModelProviders(providerData.providers);
      setModelOptions(modelData.models);
      setSelectedModel(nextSelection);
      setActiveModelProviderId(nextSelection?.providerId ?? "");
      setMediaProviders(mediaData);
      setCapabilitySettings(capabilities);
    } catch (loadError) {
      setNotice(loadError instanceof Error ? loadError.message : "刷新模型目录失败");
    }
  }

  async function recoverFailure() {
    if (!visibleFailure || visibleFailure.action === "none") return;
    if (visibleFailure.action === "settings") {
      setFailure(null);
      if (selectedId) setConversationFailure(selectedId, undefined);
      setSettingsOpen(true);
      return;
    }
    if (visibleFailure.action === "reload") {
      if (workspaceLoaded && selectedId) await selectConversation(selectedId);
      else window.location.reload();
      return;
    }
    const retryMessage = [...messages].reverse().find((message) => message.role === "student");
    setFailure(null);
    if (selectedId) setConversationFailure(selectedId, undefined);
    if (retryMessage) await sendMessage(undefined, retryMessage.text);
  }

  const openStageCard = useCallback(
    (card: ChatStageCardItem) => {
      dismissedStageRef.current.delete(activeStageKey);
      const next = stageStateFromCard(card);
      setStageForKey(activeStageKey, next);
      if (next.kind !== "classroom") setLeftTab("chat");
    },
    [activeStageKey, setStageForKey],
  );

  const openClassroomOnStage = useCallback(
    (classroomId: string) => {
      dismissedStageRef.current.delete(activeStageKey);
      const matched = classrooms.find((item) => item.id === classroomId);
      setStageForKey(activeStageKey, {
        kind: "classroom",
        classroomId,
        draftRunId: null,
        title: matched?.title,
      });
    },
    [activeStageKey, classrooms, setStageForKey],
  );

  const closeStage = useCallback(() => {
    dismissedStageRef.current.add(activeStageKey);
    setStageForKey(activeStageKey, CLOSED_STAGE);
    setStageFullscreen(false);
    setLeftTab("chat");
  }, [activeStageKey, setStageForKey]);

  const reopenLatestStage = useCallback(() => {
    const latestCard = conversationStageCards.at(-1);
    if (latestCard) {
      openStageCard(latestCard);
      return;
    }
    const firstClassroom = classrooms[0];
    if (firstClassroom) {
      openClassroomOnStage(firstClassroom.id);
    }
  }, [classrooms, conversationStageCards, openClassroomOnStage, openStageCard]);

  const handleSplitPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const main = mainRegionRef.current;
    if (!main) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    setIsResizing(true);

    const onMove = (moveEvent: PointerEvent) => {
      const rect = main.getBoundingClientRect();
      if (rect.width <= 0) return;
      setSplitRatio(clampSplitRatio((moveEvent.clientX - rect.left) / rect.width));
    };

    const onUp = () => {
      setIsResizing(false);
      target.releasePointerCapture(event.pointerId);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };

  const handleSplitKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setSplitRatio((current) => clampSplitRatio(current - 0.02));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setSplitRatio((current) => clampSplitRatio(current + 0.02));
    } else if (event.key === "Home") {
      event.preventDefault();
      setSplitRatio(DEFAULT_SPLIT_RATIO);
    }
  };

  const canReopenStage = !stageOpen && (conversationStageCards.length > 0 || classrooms.length > 0);
  const selectedSidebarClassroomId =
    activeStage.kind === "classroom"
      ? activeStage.classroomId ?? classroomMeta?.classroomId ?? undefined
      : undefined;
  const latestMessage = messages.at(-1);
  const latestMessageHasAuthoringTool = Boolean(
    latestMessage?.tools?.some(
      (tool) =>
        tool.toolName === "create_classroom" || tool.toolName === "generate_classroom_scene",
    ),
  );
  const isAuthoringActiveClassroom = Boolean(
    isStreaming && activeStage.kind === "classroom" && latestMessageHasAuthoringTool,
  );
  const authoringInterruptedActiveClassroom = Boolean(
    !isStreaming &&
      activeStage.kind === "classroom" &&
      (latestMessage?.runStatus === "failed" ||
        latestMessage?.runStatus === "aborted" ||
        latestMessage?.runStatus === "truncated" ||
        Boolean(visibleFailure)),
  );

  return (
    <main className={stageStyles.splitShell}>
      <div
        className={`${stageStyles.sidebarSlot} ${sidebarCollapsed ? stageStyles.sidebarCollapsed : ""}`}
        aria-hidden={sidebarCollapsed || undefined}
      >
        <AppSidebar
          historyMode="all"
          activeSection={isDraftConversation ? "new" : undefined}
          conversations={conversations}
          selectedConversationId={selectedId}
          runningConversationIds={runningConversationIds}
          onNewConversation={prepareNewConversation}
          onSelectConversation={(id) => {
            void selectConversation(id);
          }}
          onRenameConversation={renameConversation}
          onDeleteConversation={deleteConversation}
          chalkboards={classrooms.slice(0, 12)}
          selectedChalkboardId={selectedSidebarClassroomId}
          onSelectChalkboard={openClassroomOnStage}
        />
      </div>

      <div ref={mainRegionRef} className={stageStyles.mainRegion}>
        <section
          className={`${stageStyles.chatPane} ${stageOpen ? stageStyles.chatPaneSplit : ""}`}
          style={
            stageOpen
              ? ({ "--workspace-chat-width": `${(splitRatio * 100).toFixed(2)}%` } as CSSProperties)
              : undefined
          }
          aria-label="学习对话"
        >
          <header className={stageStyles.chatPaneHeader}>
            <div className={stageStyles.chatPaneHeaderLeft}>
              <button
                className={styles.iconButton}
                type="button"
                aria-label={sidebarCollapsed ? "展开导航栏" : "收起导航栏"}
                title={sidebarCollapsed ? "展开导航栏" : "收起导航栏"}
                onClick={() => {
                  autoCollapsedSidebarRef.current = false;
                  setSidebarCollapsed((collapsed) => !collapsed);
                }}
              >
                {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
              </button>

              {showDiscussionSwitch ? (
                <div className={stageStyles.leftModeTabs} role="tablist" aria-label="对话模式切换">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftTab === "chat"}
                    className={`${stageStyles.leftModeTab} ${leftTab === "chat" ? stageStyles.leftModeTabActive : ""}`}
                    onClick={() => setLeftTab("chat")}
                  >
                    <MessageCircle size={14} />
                    AI 导师
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftTab === "discussion"}
                    className={`${stageStyles.leftModeTab} ${leftTab === "discussion" ? stageStyles.leftModeTabActive : ""}`}
                    onClick={() => setLeftTab("discussion")}
                  >
                    <MessagesSquare size={14} />
                    本课讨论
                    {classroomMeta?.hasActiveTopic || classroomMeta?.discussionWorking ? (
                      <span className={stageStyles.leftModeDot} aria-hidden="true" />
                    ) : null}
                  </button>
                </div>
              ) : (
                <strong className={stageStyles.chatTitle}>
                  {selectedConversation?.title ?? "新对话"}
                </strong>
              )}
            </div>

            <div className={stageStyles.chatPaneHeaderRight}>
              {canReopenStage ? (
                <button
                  type="button"
                  className={stageStyles.headerPillButton}
                  onClick={reopenLatestStage}
                >
                  <PanelTop size={14} />
                  黑板舞台
                </button>
              ) : null}
              <button
                type="button"
                className={`${stageStyles.headerPillButton} ${contextOpen ? stageStyles.headerPillButtonActive : ""}`}
                aria-expanded={contextOpen}
                aria-label={contextOpen ? "收起学习上下文" : "展开学习上下文"}
                title={contextOpen ? "收起参考资料" : "查看参考资料"}
                onClick={() => setContextOpen((open) => !open)}
              >
                <BookOpen size={14} />
                参考资料
                {references.length > 0 ? (
                  <span className={stageStyles.headerPillCount}>{references.length}</span>
                ) : null}
              </button>
            </div>
          </header>

          <div className={stageStyles.chatPaneBody} hidden={leftTab !== "chat"}>
            <div ref={messageViewportRef} className={styles.messageViewport}>
              <div
                className={`${styles.messageColumn} ${stageOpen ? stageStyles.messageColumnCompact : ""}`}
              >
                {messages.length === 0 && (
                  <div className={styles.emptyConversation}>
                    <div className={styles.emptyIcon}>
                      <SquarePen size={19} />
                    </div>
                    <h1>把问题写下来</h1>
                    <p>从一道题、一个概念，或让 Chalk 帮你搭建一堂完整的互动课开始。</p>
                  </div>
                )}
                {messages.map((message, index) => (
                  <MessageBubble
                    key={message.id}
                    message={message}
                    activeStage={activeStage}
                    answered={messages.slice(index + 1).some((later) => later.role === "student")}
                    streaming={isStreaming}
                    pending={
                      isStreaming &&
                      index === messages.length - 1 &&
                      message.role === "tutor" &&
                      !message.text &&
                      !message.thinking &&
                      !message.tools?.length
                    }
                    onDecideTool={(toolCallId, approved) => decideTool(message.id, toolCallId, approved)}
                    onOpenStageCard={openStageCard}
                    onAnswerQuestion={(answerText) => {
                      void sendMessage(undefined, answerText);
                    }}
                  />
                ))}
              </div>
            </div>

            <div
              className={`${styles.composerDock} ${stageOpen ? stageStyles.composerDockCompact : ""}`}
            >
              {visibleFailure && (
                <div
                  className={`${styles.failureBanner} ${styles[`failure_${visibleFailure.kind}`]}`}
                  role="alert"
                >
                  <AlertCircle size={17} />
                  <div>
                    <strong>{visibleFailure.title}</strong>
                    <p>{visibleFailure.detail}</p>
                  </div>
                  {visibleFailure.action !== "none" && (
                    <button
                      className={styles.failureAction}
                      type="button"
                      onClick={() => void recoverFailure()}
                    >
                      {visibleFailure.action === "settings" ? (
                        <Settings2 size={14} />
                      ) : (
                        <RefreshCw size={14} />
                      )}
                      {visibleFailure.action === "settings"
                        ? "打开设置"
                        : visibleFailure.action === "reload"
                          ? "重新加载"
                          : "重试"}
                    </button>
                  )}
                  <button
                    className={styles.failureDismiss}
                    type="button"
                    aria-label="关闭错误提示"
                    onClick={() => {
                      setFailure(null);
                      if (selectedId) setConversationFailure(selectedId, undefined);
                    }}
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              {reconnecting[selectedId] && (
                <div className={styles.notice} role="status">
                  连接中断，正在恢复回答。无需重复发送。
                </div>
              )}
              {unsentMessages[selectedId] && (
                <div className={styles.notice} role="status">
                  <span>这段对话已有回答在生成，刚才的问题尚未发送。</span>
                  <button
                    type="button"
                    className={styles.restoreDraft}
                    onClick={() => {
                      setDraft([draft, unsentMessages[selectedId]].filter(Boolean).join("\n"));
                      setUnsentMessages((current) => ({ ...current, [selectedId]: "" }));
                    }}
                  >
                    恢复问题
                  </button>
                </div>
              )}
              {notice && (
                <div className={styles.notice} role="status">
                  <span>{notice}</span>
                  <button
                    type="button"
                    aria-label="关闭提示"
                    onClick={() => setNotice(null)}
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              {stageElementRef && (
                <div
                  className={styles.attachmentChip}
                  role="status"
                  aria-label={`已选中右侧黑板元素：${stageElementRef.label}`}
                >
                  <Crosshair size={14} />
                  <span title={stageElementRef.preview ?? stageElementRef.label}>
                    针对「{stageElementRef.label}」提问
                  </span>
                  <button
                    type="button"
                    aria-label="取消元素引用"
                    onClick={() => setStageElementRef(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              {attachedFile && (
                <div className={styles.attachmentChip}>
                  <FileText size={14} />
                  <span>
                    {attachedFile.name}
                    {attachedFile.status === "uploading" ? " · 上传中" : ""}
                  </span>
                  <button
                    type="button"
                    aria-label="移除附件"
                    onClick={() => setAttachedFile(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              <form className={styles.composer} onSubmit={sendMessage}>
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void sendMessage();
                    }
                  }}
                  placeholder="继续问 Chalk..."
                  rows={2}
                  aria-label="消息内容"
                />
                <div className={styles.composerToolbar}>
                  <div className={styles.composerTools}>
                    <input
                      ref={fileInputRef}
                      className="srOnly"
                      type="file"
                      accept="image/*,.pdf,.pptx"
                      onChange={handleAttachment}
                    />
                    <button
                      className={styles.toolButton}
                      type="button"
                      disabled={!canSend}
                      aria-label="添加附件"
                      title="添加附件"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Paperclip size={16} />
                    </button>
                    <div ref={modelPickerRef} className={styles.modelPicker}>
                      <button
                        className={styles.modelButton}
                        type="button"
                        aria-expanded={showModelMenu}
                        onClick={toggleModelMenu}
                      >
                        <Sparkles size={14} />
                        <span>
                          {selectedModelOption?.name ??
                            (modelOptions.length ? "选择模型" : "配置模型")}
                        </span>
                        {selectedModelOption?.reasoning && (
                          <small>{thinkingLevelLabel(selectedModel?.thinkingLevel ?? "off")}</small>
                        )}
                        <ChevronDown size={14} />
                      </button>
                      {showModelMenu && (
                        <div className={styles.modelMenu} role="dialog" aria-label="选择模型">
                          <label className={styles.modelSearch}>
                            <Search size={14} />
                            <input
                              value={modelSearch}
                              onChange={(event) => setModelSearch(event.target.value)}
                              placeholder="搜索模型"
                              aria-label="搜索模型"
                              autoFocus
                            />
                          </label>
                          <div className={styles.modelMenuBody}>
                            <nav className={styles.modelProviderList} aria-label="已配置 Provider">
                              {availableProviderGroups.map((group) => (
                                <button
                                  key={group.provider.id}
                                  type="button"
                                  className={
                                    group.provider.id === activeProviderGroup?.provider.id
                                      ? styles.modelProviderActive
                                      : ""
                                  }
                                  onClick={() => setActiveModelProviderId(group.provider.id)}
                                >
                                  <span>{group.provider.name}</span>
                                  <small>{group.models.length}</small>
                                </button>
                              ))}
                            </nav>
                            <div className={styles.modelOptionList}>
                              {visibleModelOptions.length ? (
                                visibleModelOptions.map((option) => {
                                  const selected =
                                    selectedModel?.providerId === option.providerId &&
                                    selectedModel.modelId === option.id;
                                  const level = selected
                                    ? selectedModel.thinkingLevel
                                    : defaultThinkingLevel(option);
                                  return (
                                    <article
                                      key={`${option.providerId}/${option.id}`}
                                      className={`${styles.modelOptionRow} ${selected ? styles.modelOptionActive : ""}`}
                                    >
                                      <button
                                        type="button"
                                        className={styles.modelChoice}
                                        aria-pressed={selected}
                                        onClick={() => selectModel(option)}
                                      >
                                        <span>
                                          <strong>{option.name}</strong>
                                          <small>{option.id}</small>
                                        </span>
                                        {selected && <Check size={15} />}
                                      </button>
                                      <select
                                        className={styles.modelReasoningSelect}
                                        value={level}
                                        onChange={(event) =>
                                          selectModelThinking(
                                            option,
                                            event.target.value as ThinkingLevel,
                                          )
                                        }
                                        disabled={!option.reasoning}
                                        aria-label={`${option.name} 思考强度`}
                                      >
                                        {option.thinkingLevels.map((thinkingLevel) => (
                                          <option key={thinkingLevel} value={thinkingLevel}>
                                            {thinkingLevelLabel(thinkingLevel)}
                                          </option>
                                        ))}
                                      </select>
                                    </article>
                                  );
                                })
                              ) : (
                                <p>没有匹配的模型</p>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                    <label className={styles.knowledgeBasePicker}>
                      <BookOpen size={14} />
                      <select
                        className={styles.knowledgeBaseSelect}
                        aria-label="挂载知识库"
                        value={selectedKnowledgeBaseId}
                        onChange={(event) => setSelectedKnowledgeBaseId(event.target.value)}
                      >
                        <option value="">不使用知识库</option>
                        {knowledgeBases.map((knowledgeBase) => (
                          <option key={knowledgeBase.id} value={knowledgeBase.id}>
                            {knowledgeBase.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div ref={mediaPickerRef} className={styles.mediaPicker}>
                      <button
                        className={styles.mediaButton}
                        type="button"
                        aria-expanded={showMediaMenu}
                        onClick={toggleMediaMenu}
                      >
                        <AudioLines size={14} />
                        <span>媒体</span>
                        <ChevronDown size={14} />
                      </button>
                      {showMediaMenu && (
                        <div className={styles.mediaMenu} role="dialog" aria-label="选择媒体模型">
                          <nav className={styles.mediaCapabilityList} aria-label="媒体能力">
                            {(["tts", "asr", "image", "video"] as MediaCapability[]).map(
                              (capability) => (
                                <button
                                  key={capability}
                                  type="button"
                                  className={
                                    capability === mediaCapability
                                      ? styles.mediaCapabilityActive
                                      : ""
                                  }
                                  onClick={() => setMediaCapability(capability)}
                                >
                                  {mediaCapabilityLabel(capability)}
                                  <small>
                                    {(capability === "tts" || capability === "asr" ? 1 : 0) +
                                      configuredMediaProviders.filter(
                                        (item) => item.capability === capability,
                                      ).length}
                                  </small>
                                </button>
                              ),
                            )}
                          </nav>
                          <div className={styles.mediaProviderCards}>
                            {mediaCapability === "tts" && (
                              <article
                                className={`${styles.mediaProviderCard} ${styles.mediaProviderCardActive}`}
                              >
                                <span className={styles.mediaProviderIdentity}>
                                  <strong>本机语音</strong>
                                  <small>
                                    {capabilitySettings?.speech.voiceUri
                                      ? "已选择本机声音"
                                      : "跟随浏览器默认声音"}{" "}
                                    · {capabilitySettings?.speech.language ?? "zh-CN"}
                                  </small>
                                </span>
                                <span className={styles.mediaProviderStatus}>
                                  <Check size={13} />
                                  当前使用
                                </span>
                              </article>
                            )}
                            {mediaCapability === "asr" && (
                              <article
                                className={`${styles.mediaProviderCard} ${styles.mediaProviderCardActive}`}
                              >
                                <span className={styles.mediaProviderIdentity}>
                                  <strong>本机语音识别</strong>
                                  <small>
                                    浏览器原生 · {capabilitySettings?.speech.language ?? "zh-CN"} ·
                                    无需 API Key
                                  </small>
                                </span>
                                <span className={styles.mediaProviderStatus}>本机能力</span>
                              </article>
                            )}
                            {visibleMediaProviders.map(({ provider }) => (
                              <MediaProviderChoice
                                key={`${provider.capability}/${provider.id}`}
                                provider={provider}
                                selection={
                                  provider.capability === "image"
                                    ? capabilitySettings?.image
                                    : provider.capability === "video"
                                      ? capabilitySettings?.video
                                      : undefined
                                }
                                onSelect={
                                  provider.capability === "image" || provider.capability === "video"
                                    ? (selectedProvider, modelId) => {
                                        void selectMediaCapability(selectedProvider, modelId);
                                      }
                                    : undefined
                                }
                              />
                            ))}
                            {!visibleMediaProviders.length &&
                              mediaCapability !== "tts" &&
                              mediaCapability !== "asr" && (
                                <p>暂无已配置模型，请先前往设置。</p>
                              )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                  {isStreaming ? (
                    <span className={styles.streamingActions}>
                      <button
                        className={styles.steerButton}
                        type="button"
                        onClick={() => void steerMessage()}
                        disabled={!selectedRun?.runId || !draft.trim()}
                      >
                        <ArrowUp size={14} />
                        引导
                      </button>
                      <button
                        className={styles.stopButton}
                        type="button"
                        onClick={stopStreaming}
                        disabled={!selectedRun?.runId}
                        title={selectedRun?.runId ? undefined : "正在确认本轮回答"}
                      >
                        <Pause size={15} />
                        停止
                      </button>
                    </span>
                  ) : (
                    <button
                      className={styles.sendButton}
                      type="submit"
                      disabled={!canSend || !draft.trim()}
                      aria-label="发送消息"
                      title="发送消息"
                    >
                      <ArrowUp size={17} />
                    </button>
                  )}
                </div>
              </form>
              <p className={styles.composerFootnote}>Chalk 会先帮你找到思路，再一起完成步骤</p>
            </div>
          </div>

          <div
            ref={setDiscussionPortalTarget}
            className={stageStyles.discussionSlot}
            hidden={leftTab !== "discussion"}
          />
        </section>

        {stageOpen && !stageFullscreen ? (
          <div
            className={`${stageStyles.splitHandle} ${isResizing ? stageStyles.splitHandleActive : ""}`}
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="调整对话与黑板舞台宽度"
            aria-valuemin={30}
            aria-valuemax={56}
            aria-valuenow={Math.round(splitRatio * 100)}
            onPointerDown={handleSplitPointerDown}
            onKeyDown={handleSplitKeyDown}
            onDoubleClick={() => setSplitRatio(DEFAULT_SPLIT_RATIO)}
          />
        ) : null}

        {activeStage.kind !== "closed" ? (
          <ChalkboardStagePane
            stage={activeStage}
            conversationScenes={conversationScenes}
            isAuthoring={isAuthoringActiveClassroom}
            authoringInterrupted={authoringInterruptedActiveClassroom}
            isFullscreen={stageFullscreen}
            isResizing={isResizing}
            discussionPortalTarget={discussionPortalTarget}
            onSelectScene={(item) => {
              setStageElementRef(null);
              setStageForKey(activeStageKey, {
                kind: "scene",
                toolCallId: item.toolCallId,
                scene: item.scene,
              });
            }}
            onSelectStageElement={(reference) => {
              setStageElementRef(reference);
              setLeftTab("chat");
            }}
            onOpenClassroomInStage={openClassroomOnStage}
            onStageRunChanged={(nextRunId, nextClassroomId) => {
              setStageForKey(activeStageKey, {
                kind: "classroom",
                classroomId:
                  nextClassroomId ??
                  (activeStage.kind === "classroom" ? activeStage.classroomId : null),
                draftRunId: nextRunId,
                title: activeStage.kind === "classroom" ? activeStage.title : undefined,
              });
            }}
            onClassroomsLoaded={setClassrooms}
            onClassroomMetaChange={setClassroomMeta}
            onDiscussionTriggered={() => setLeftTab("discussion")}
            onContinueAuthoring={(missingOrders) => {
              if (!canSend || isStreaming) return;
              const pageList = missingOrders.map((n) => `第 ${n} 页`).join("、");
              void sendMessage(
                undefined,
                `请继续补全当前课堂尚未生成的${pageList}，保持前面几页的统一视觉风格。`,
              );
            }}
            onToggleFullscreen={() => setStageFullscreen((current) => !current)}
            onClose={closeStage}
          />
        ) : null}

        {contextOpen ? (
          <aside
            className={`${stageStyles.contextDrawer} ${stageOpen ? stageStyles.contextDrawerOverlay : ""}`}
            aria-label="学习上下文"
          >
            <div className={styles.contextHeader}>
              <div>
                <span className={styles.railKicker}>学习上下文</span>
                <h2>参考资料</h2>
              </div>
              <button
                className={styles.iconButton}
                type="button"
                aria-label="收起学习上下文"
                title="收起学习上下文"
                onClick={() => setContextOpen(false)}
              >
                <PanelRightClose size={16} />
              </button>
            </div>
            {selectedKnowledgeBaseId && (
              <section className={styles.knowledgeBaseContext}>
                <span>当前知识库</span>
                <strong>
                  {knowledgeBases.find((knowledgeBase) => knowledgeBase.id === selectedKnowledgeBaseId)
                    ?.name ?? "已选择知识库"}
                </strong>
                <small>Chalk 会在需要时让 Agent 查阅这里的资料。</small>
              </section>
            )}
            {references.length ? (
              <section className={styles.referenceList} aria-live="polite">
                <div className={styles.referenceListHeader}>
                  <BookOpen size={16} />
                  <strong>答案来自这些资料</strong>
                  <span>{references.length}</span>
                </div>
                {references.map((reference) => (
                  <article
                    key={`${reference.documentId}:${reference.chunkId}`}
                    className={styles.referenceItem}
                  >
                    <strong>{reference.documentName}</strong>
                    <small>
                      {[
                        reference.page ? `第 ${reference.page} 页` : "",
                        reference.paragraph ? `第 ${reference.paragraph} 段` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ") || reference.chunkId}
                    </small>
                    <p>{reference.snippet}</p>
                  </article>
                ))}
              </section>
            ) : (
              <section className={styles.contextEmpty} aria-live="polite">
                <BookOpen size={18} />
                <p>
                  {selectedKnowledgeBaseId
                    ? "Agent 还没有引用资料。你可以直接提问，或说明希望从知识库中查找什么。"
                    : "选择一个知识库后，Agent 会在需要时检索并显示引用。"}
                </p>
              </section>
            )}
          </aside>
        ) : null}
      </div>

      {settingsOpen && (
        <SettingsDialog
          onClose={() => {
            void reloadModelCatalog();
          }}
        />
      )}
    </main>
  );
}

function MessageBubble({
  message,
  activeStage,
  answered = false,
  streaming = false,
  pending = false,
  onDecideTool,
  onOpenStageCard,
  onAnswerQuestion,
}: {
  message: Message;
  activeStage: WorkspaceStageState;
  answered?: boolean;
  streaming?: boolean;
  pending?: boolean;
  onDecideTool: (toolCallId: string, approved: boolean) => Promise<void>;
  onOpenStageCard: (card: ChatStageCardItem) => void;
  onAnswerQuestion: (answerText: string) => void;
}) {
  if (message.role === "student") {
    return (
      <div className={styles.studentMessage}>
        <div className={styles.studentBubble}>
          {message.attachment && (
            <div className={styles.attachmentPreview}>
              <FileText size={14} />
              <span>{message.attachment}</span>
            </div>
          )}
          <p>{message.text}</p>
        </div>
        <time>{message.time}</time>
      </div>
    );
  }
  const segments = message.segments.length
    ? message.segments
    : [
        ...(message.tools ?? []).map((tool): MessageSegment => ({ kind: "tool", tool })),
        ...(message.text ? [{ kind: "text", text: message.text } satisfies MessageSegment] : []),
      ];

  type RenderBlock =
    | { kind: "tool-group"; tools: MessageTool[]; key: string }
    | { kind: "text"; text: string; key: string };

  const blocks: RenderBlock[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (segment.kind === "tool") {
      const previous = blocks.at(-1);
      if (previous?.kind === "tool-group") {
        previous.tools.push(segment.tool);
      } else {
        blocks.push({
          kind: "tool-group",
          tools: [segment.tool],
          key: `tool-group-${segment.tool.toolCallId}-${index}`,
        });
      }
    } else {
      blocks.push({ kind: "text", text: segment.text, key: `text-${index}` });
    }
  }

  const turnSkillLabels = Array.from(
    new Set(
      (message.tools ?? [])
        .filter((tool) => tool.toolName === "read_skill")
        .map((tool) => {
          const details =
            tool.details && typeof tool.details === "object"
              ? (tool.details as Record<string, unknown>)
              : {};
          const args =
            tool.args && typeof tool.args === "object"
              ? (tool.args as Record<string, unknown>)
              : {};
          const rawName =
            (typeof details.skillName === "string" && details.skillName.trim()) ||
            (typeof args.name === "string" && args.name.trim()) ||
            "";
          return rawName ? skillDisplayName(rawName) : "";
        })
        .filter(Boolean),
    ),
  );

  return (
    <div className={styles.tutorMessage}>
      <div className={styles.messageAuthor}>
        <span className={styles.tutorAvatar}>C</span>
        <strong>Chalk</strong>
        <span>{message.time}</span>
        {message.runStatus && (
          <span className={`${styles.runStatus} ${styles[`run_${message.runStatus}`]}`}>
            {runStatusLabels[message.runStatus]}
          </span>
        )}
      </div>
      {(pending || message.thinking === "running") && (
        <div className={styles.thinkingLine}>
          <LoaderCircle size={15} className={styles.spin} />
          Thinking…
        </div>
      )}
      {blocks.map((block) =>
        block.kind === "tool-group" ? (
          <div key={block.key} className={styles.messageTools}>
            <ToolActivityGroup
              tools={block.tools}
              onDecideTool={onDecideTool}
              onOpenStageCard={onOpenStageCard}
            />
            {block.tools.map((tool) => {
              const askCard =
                tool.state === "complete"
                  ? extractAskUserFromToolDetails(tool.details)
                  : null;
              return askCard ? (
                <AskUserCard
                  key={`ask-user-${tool.toolCallId}`}
                  data={askCard}
                  skillLabels={turnSkillLabels}
                  answered={answered}
                  disabled={streaming}
                  onSubmit={onAnswerQuestion}
                />
              ) : null;
            })}
            {block.tools
              .map((tool) => tool.stageCard)
              .filter(
                (card): card is ChatStageCardItem =>
                  Boolean(card) && card!.kind !== "classroom_scene_added",
              )
              .map((card) => (
                <ChatStageCard
                  key={`stage-card-${card.toolCallId}`}
                  card={card}
                  active={isCardActiveOnStage(card, activeStage)}
                  onOpen={onOpenStageCard}
                />
              ))}
          </div>
        ) : (
          <div key={block.key} className={styles.tutorCopy}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkMath]}
              rehypePlugins={[rehypeKatex]}
              components={{
                table: ({ children }) => (
                  <div
                    className={styles.tableScroll}
                    role="region"
                    aria-label="表格内容"
                    tabIndex={0}
                  >
                    <table>{children}</table>
                  </div>
                ),
              }}
            >
              {block.text}
            </ReactMarkdown>
          </div>
        ),
      )}
    </div>
  );
}

function ToolActivityGroup({
  tools,
  onDecideTool,
  onOpenStageCard,
}: {
  tools: MessageTool[];
  onDecideTool: (toolCallId: string, approved: boolean) => Promise<void>;
  onOpenStageCard: (card: ChatStageCardItem) => void;
}) {
  const summary = summarizeToolGroup(tools);
  const needsApproval = summary.status === "approval";
  const [manualOpen, setManualOpen] = useState(false);
  const open = needsApproval || manualOpen;

  const dotClass =
    summary.status === "running" || summary.status === "approval"
      ? `${stageStyles.toolGroupDot} ${stageStyles.toolGroupDotRunning}`
      : summary.status === "error"
        ? `${stageStyles.toolGroupDot} ${stageStyles.toolGroupDotError}`
        : stageStyles.toolGroupDot;

  const previewText =
    summary.status === "running" || summary.status === "approval"
      ? ""
      : summary.count > 1 && summary.previewLabels.length > 0
        ? summary.previewLabels.join("、") + (summary.count > summary.previewLabels.length ? " 等" : "")
        : "";

  return (
    <div
      className={stageStyles.toolGroup}
      data-open={open}
      data-status={summary.status}
    >
      <button
        type="button"
        className={stageStyles.toolGroupHead}
        aria-expanded={open}
        onClick={() => setManualOpen((value) => !value)}
      >
        {summary.status === "running" ? (
          <LoaderCircle size={13} className={`${styles.spin} ${stageStyles.toolRowStatusRunning}`} />
        ) : (
          <span className={dotClass} aria-hidden="true" />
        )}
        <span className={stageStyles.toolGroupIcon} aria-hidden="true">
          <List size={13} />
        </span>
        {summary.status === "running" ? (
          <span className={stageStyles.toolGroupPreview} title={summary.liveLine}>
            {summary.liveLine}
          </span>
        ) : summary.status === "approval" ? (
          <span className={stageStyles.toolGroupTitle}>等待确认 · {summary.liveLine}</span>
        ) : (
          <>
            <span className={stageStyles.toolGroupTitle}>{summary.settledLine}</span>
            {previewText ? (
              <span className={stageStyles.toolGroupPreview} title={previewText}>
                · {previewText}
              </span>
            ) : null}
          </>
        )}
        {summary.failedCount > 0 ? (
          <span className={stageStyles.toolGroupFailed}>· {summary.failedCount} 项未完成</span>
        ) : null}
        <span className={stageStyles.toolGroupCaret} aria-hidden="true">
          <ChevronRight size={13} />
        </span>
      </button>

      <div className={stageStyles.toolGroupBodyRow} aria-hidden={!open}>
        <div className={stageStyles.toolGroupBodyInner}>
          {open ? (
            <div className={stageStyles.toolGroupBody}>
              {tools.map((tool) => (
                <ToolActivity
                  key={tool.toolCallId}
                  tool={tool}
                  onApprove={() => onDecideTool(tool.toolCallId, true)}
                  onDeny={() => onDecideTool(tool.toolCallId, false)}
                  onOpenStageCard={onOpenStageCard}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ToolActivity({
  tool,
  onApprove,
  onDeny,
  onOpenStageCard,
}: {
  tool: MessageTool;
  onApprove: () => Promise<void>;
  onDeny: () => Promise<void>;
  onOpenStageCard: (card: ChatStageCardItem) => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [rowOpen, setRowOpen] = useState(false);
  const expanded = rowOpen || tool.state === "approval";

  async function decide(action: () => Promise<void>) {
    setSubmitting(true);
    try {
      await action();
    } finally {
      setSubmitting(false);
    }
  }
  const presentation = presentToolActivity({
    toolName: tool.toolName,
    label: tool.label,
    state: tool.state,
    args: tool.args,
    details: tool.details,
    progressMessage: tool.progressMessage,
  });

  const statusIcon =
    tool.state === "running" ? (
      <LoaderCircle size={13} className={styles.spin} />
    ) : tool.state === "error" || tool.state === "rejected" ? (
      <X size={13} />
    ) : (
      <Check size={13} />
    );

  const kindIcon =
    presentation.kind === "skill" ? (
      <BookOpen size={13} />
    ) : presentation.kind === "classroom_create" ? (
      <Sparkles size={13} />
    ) : presentation.kind === "classroom_scene" ? (
      <Presentation size={13} />
    ) : presentation.kind === "classroom_open" ? (
      <Layers size={13} />
    ) : (
      <Activity size={13} />
    );

  const inlineChips = presentation.chips.slice(0, 2);
  const extraChipCount = presentation.chips.length - inlineChips.length;
  const collapsedSummary =
    tool.state === "running" && tool.progressMessage
      ? tool.progressMessage
      : presentation.subject ?? presentation.detail;

  return (
    <div className={stageStyles.toolRow} data-state={tool.state}>
      <div className={stageStyles.toolRowHeadWrap}>
        <button
          type="button"
          className={stageStyles.toolRowHead}
          aria-expanded={expanded}
          onClick={() => setRowOpen((value) => !value)}
        >
          <span
            className={`${stageStyles.toolRowStatus} ${
              tool.state === "running"
                ? stageStyles.toolRowStatusRunning
                : tool.state === "error" || tool.state === "rejected"
                  ? stageStyles.toolRowStatusError
                  : ""
            }`}
            aria-hidden="true"
          >
            {statusIcon}
          </span>
          <span className={stageStyles.toolRowIcon} aria-hidden="true">
            {kindIcon}
          </span>
          <span className={stageStyles.toolRowLabel} title={presentation.label}>
            {presentation.label}
          </span>
          {collapsedSummary ? (
            <span className={stageStyles.toolRowSubject} title={collapsedSummary}>
              {collapsedSummary}
            </span>
          ) : null}
          {inlineChips.length > 0 ? (
            <span className={stageStyles.toolRowChips}>
              {inlineChips.map((chip) => (
                <span
                  key={chip}
                  className={`${stageStyles.toolStepChip} ${
                    presentation.kind === "skill" ? stageStyles.toolStepChipSkill : ""
                  }`}
                >
                  {chip}
                </span>
              ))}
              {extraChipCount > 0 ? (
                <span className={stageStyles.toolStepChip}>+{extraChipCount}</span>
              ) : null}
            </span>
          ) : null}
          <span className={stageStyles.toolRowIcon} aria-hidden="true">
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
        </button>

        {tool.stageCard?.kind === "classroom_scene_added" ? (
          <button
            type="button"
            className={stageStyles.toolRowJump}
            onClick={() => onOpenStageCard(tool.stageCard!)}
          >
            查看第 {tool.stageCard.order} 页
            <ArrowUpRight size={11} />
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div className={stageStyles.toolRowBody}>
          <p className={stageStyles.toolStepDetail}>{presentation.detail}</p>
          {presentation.chips.length > 2 ? (
            <div className={stageStyles.toolStepHeader} style={{ marginTop: 6 }}>
              {presentation.chips.map((chip) => (
                <span
                  key={chip}
                  className={`${stageStyles.toolStepChip} ${
                    presentation.kind === "skill" ? stageStyles.toolStepChipSkill : ""
                  }`}
                >
                  {chip}
                </span>
              ))}
            </div>
          ) : null}
          {tool.result ? <div className={stageStyles.toolRowResult}>{tool.result}</div> : null}
          {tool.state === "approval" ? (
            <div className={styles.approvalActions}>
              <button
                className={styles.approveButton}
                type="button"
                disabled={submitting}
                onClick={() => void decide(onApprove)}
              >
                <Check size={14} />
                允许
              </button>
              <button
                className={styles.denyButton}
                type="button"
                disabled={submitting}
                onClick={() => void decide(onDeny)}
              >
                拒绝
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
