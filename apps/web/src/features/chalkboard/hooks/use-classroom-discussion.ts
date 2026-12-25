"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RuntimeSnapshot } from "@chalk/chalkboard";

import {
  classroomDiscussionErrorMessage,
  classroomDiscussionsApi,
  type ClassroomDiscussion,
  type ClassroomDiscussionElementReference,
  type ClassroomDiscussionInteractiveState,
  type ClassroomDiscussionMessage,
  type ClassroomDiscussionStreamEvent,
  type ClassroomDiscussionTarget,
} from "../../../api";
import { normalizeCueUserSuggestions } from "../lib/element-reference";

type DiscussionTopic = {
  topic: string;
  prompt?: string;
  triggerAgentId?: string;
};

type UseClassroomDiscussionInput = {
  target: ClassroomDiscussionTarget | null;
  sceneId: string | null;
  sceneTitle: string;
  topic: DiscussionTopic | null;
  entryCursor: RuntimeSnapshot | null;
  onAgentStarted?: (event: Extract<ClassroomDiscussionStreamEvent, { type: "agent_started" }>) => void;
  onAgentTextDelta?: (event: Extract<ClassroomDiscussionStreamEvent, { type: "text_delta" }>) => void;
  onAgentAction?: (event: Extract<ClassroomDiscussionStreamEvent, { type: "action" }>) => void;
  onAgentMessageCompleted?: (message: ClassroomDiscussionMessage) => void;
};

export type ClassroomDiscussionUiStatus = "idle" | "restoring" | "streaming" | "stopping" | "completing";

function sortMessages(messages: ClassroomDiscussionMessage[]) {
  return [...messages].sort((left, right) => left.sequence - right.sequence);
}

export function useClassroomDiscussion({
  target,
  sceneId,
  sceneTitle,
  topic,
  entryCursor,
  onAgentStarted,
  onAgentTextDelta,
  onAgentAction,
  onAgentMessageCompleted,
}: UseClassroomDiscussionInput) {
  const [discussion, setDiscussion] = useState<ClassroomDiscussion | null>(null);
  const [messages, setMessages] = useState<ClassroomDiscussionMessage[]>([]);
  const [allDiscussions, setAllDiscussions] = useState<ClassroomDiscussion[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [status, setStatus] = useState<ClassroomDiscussionUiStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  const streamControllerRef = useRef<AbortController | null>(null);
  const startedRef = useRef(onAgentStarted);
  const deltaRef = useRef(onAgentTextDelta);
  const actionRef = useRef(onAgentAction);
  const completionRef = useRef(onAgentMessageCompleted);
  const targetKind = target?.kind ?? null;
  const targetId = target?.id ?? null;
  const stableTarget = useMemo<ClassroomDiscussionTarget | null>(
    () => targetKind && targetId ? { kind: targetKind, id: targetId } : null,
    [targetId, targetKind],
  );
  const targetKey = stableTarget && sceneId ? `${stableTarget.kind}:${stableTarget.id}:${sceneId}` : null;

  useEffect(() => { startedRef.current = onAgentStarted; }, [onAgentStarted]);
  useEffect(() => { deltaRef.current = onAgentTextDelta; }, [onAgentTextDelta]);
  useEffect(() => { actionRef.current = onAgentAction; }, [onAgentAction]);
  useEffect(() => { completionRef.current = onAgentMessageCompleted; }, [onAgentMessageCompleted]);

  const upsertHistoryDiscussion = useCallback((updated: ClassroomDiscussion) => {
    const normalized: ClassroomDiscussion = {
      ...updated,
      messages: sortMessages(updated.messages),
    };
    setAllDiscussions((current) => {
      const idx = current.findIndex((item) => item.id === normalized.id);
      if (idx === -1) return [...current, normalized];
      const next = [...current];
      next[idx] = normalized;
      return next;
    });
  }, []);

  const refreshHistory = useCallback(async (signal?: AbortSignal) => {
    if (!stableTarget) return;
    try {
      const result = await classroomDiscussionsApi.list(stableTarget, signal);
      if (signal?.aborted || !Array.isArray(result.discussions)) return;
      setAllDiscussions(
        result.discussions.map((item) => ({
          ...item,
          messages: sortMessages(item.messages),
        })),
      );
    } catch {
      // History list is progressive enhancement; keep current-scene restore resilient.
    }
  }, [stableTarget]);

  useEffect(() => {
    const controller = new AbortController();
    setAllDiscussions([]);
    void refreshHistory(controller.signal);
    return () => controller.abort();
  }, [refreshHistory]);

  const restore = useCallback(async (signal?: AbortSignal) => {
    if (!stableTarget || !sceneId) return;
    setStatus("restoring");
    try {
      const result = await classroomDiscussionsApi.current(stableTarget, sceneId, signal);
      if (signal?.aborted) return;
      setDiscussion(result.discussion);
      setMessages(sortMessages(result.discussion?.messages ?? []));
      if (result.discussion) upsertHistoryDiscussion(result.discussion);
      setError(null);
      setRestoredKey(targetKey);
    } catch (reason) {
      if (signal?.aborted) return;
      setError(classroomDiscussionErrorMessage(reason));
    } finally {
      if (!signal?.aborted) setStatus("idle");
    }
  }, [sceneId, stableTarget, targetKey, upsertHistoryDiscussion]);

  useEffect(() => {
    const controller = new AbortController();
    streamControllerRef.current?.abort();
    setRestoredKey(null);
    setDiscussion(null);
    setMessages([]);
    setSuggestions([]);
    setError(null);
    void restore(controller.signal);
    return () => controller.abort();
  }, [restore]);

  const applyEvent = useCallback((event: ClassroomDiscussionStreamEvent) => {
    if (event.type === "agent_started") {
      startedRef.current?.(event);
      setMessages((current) => sortMessages([
        ...current.filter((message) => message.id !== event.messageId),
        {
          id: event.messageId,
          roundId: event.roundId,
          sequence: event.sequence,
          sender: "agent",
          agentId: event.agentId,
          agentName: event.agentName,
          agentRole: event.agentRole,
          content: "",
          actions: [],
          status: "streaming",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]));
      return;
    }
    if (event.type === "text_delta") {
      deltaRef.current?.(event);
      setMessages((current) => current.map((message) => message.id === event.messageId
        ? { ...message, content: `${message.content}${event.delta}`, updatedAt: new Date().toISOString() }
        : message));
      return;
    }
    if (event.type === "action") {
      actionRef.current?.(event);
      setMessages((current) => current.map((message) => message.id === event.messageId
        ? { ...message, actions: [...message.actions, event.action], updatedAt: new Date().toISOString() }
        : message));
      return;
    }
    if (event.type === "awaiting_student") {
      setSuggestions(normalizeCueUserSuggestions(event.suggestions));
      return;
    }
    if (event.type === "message_completed") {
      setMessages((current) => sortMessages([
        ...current.filter((message) => message.id !== event.message.id),
        event.message,
      ]));
      completionRef.current?.(event.message);
      return;
    }
    if (event.type === "error") setError(classroomDiscussionErrorMessage(new Error(event.error)));
  }, []);

  const runRound = useCallback(async (
    message?: string,
    extras?: {
      elementReference?: ClassroomDiscussionElementReference;
      interactiveState?: ClassroomDiscussionInteractiveState;
    },
  ) => {
    const text = message?.trim();
    if ((message !== undefined && !text) || !stableTarget || !sceneId || !entryCursor || status !== "idle") return;
    setStatus("streaming");
    setSuggestions([]);
    setError(null);
    const controller = new AbortController();
    streamControllerRef.current = controller;
    let active = discussion?.status === "active" ? discussion : null;
    const temporaryId = text ? `local-${Date.now()}` : null;
    if (temporaryId && text) {
      setMessages((current) => [...current, {
        id: temporaryId,
        roundId: temporaryId,
        sequence: (current.at(-1)?.sequence ?? 0) + 1,
        sender: "student",
        agentId: null,
        agentName: null,
        agentRole: null,
        content: text,
        actions: [],
        status: "completed",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }]);
    }
    try {
      if (!active) {
        const created = await classroomDiscussionsApi.createOrResume({
          target: stableTarget,
          sceneId,
          topic: topic?.topic ?? `关于“${sceneTitle}”的课堂追问`,
          ...(topic?.prompt ? { prompt: topic.prompt } : {}),
          ...(topic?.triggerAgentId ? { triggerAgentId: topic.triggerAgentId } : {}),
          ...(stableTarget.kind === "generation_run" ? { entryCursor } : {}),
        }, controller.signal);
        active = created.discussion;
        setDiscussion(created.discussion);
        setMessages((current) => sortMessages([
          ...created.discussion.messages,
          ...current.filter((candidate) => temporaryId !== null && candidate.id === temporaryId),
        ]));
      }
      await classroomDiscussionsApi.streamRound(
        active.id,
        {
          ...(text ? { message: text } : {}),
          ...(extras?.elementReference ? { elementReference: extras.elementReference } : {}),
          ...(extras?.interactiveState ? { interactiveState: extras.interactiveState } : {}),
        },
        applyEvent,
        controller.signal,
      );
      const restored = await classroomDiscussionsApi.get(active.id);
      setDiscussion(restored.discussion);
      setMessages(sortMessages(restored.discussion.messages));
      upsertHistoryDiscussion(restored.discussion);
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === "AbortError")) {
        setError(classroomDiscussionErrorMessage(reason));
      }
      if (active) {
        const restored = await classroomDiscussionsApi.get(active.id).catch(() => null);
        if (restored) {
          setDiscussion(restored.discussion);
          setMessages(sortMessages(restored.discussion.messages));
          upsertHistoryDiscussion(restored.discussion);
        }
      } else if (temporaryId) {
        setMessages((current) => current.filter((candidate) => candidate.id !== temporaryId));
      }
    } finally {
      if (streamControllerRef.current === controller) streamControllerRef.current = null;
      setStatus("idle");
    }
  }, [applyEvent, discussion, entryCursor, sceneId, sceneTitle, stableTarget, status, topic, upsertHistoryDiscussion]);

  const send = useCallback((
    message: string,
    extras?: {
      elementReference?: ClassroomDiscussionElementReference;
      interactiveState?: ClassroomDiscussionInteractiveState;
    },
  ) => runRound(message, extras), [runRound]);
  const startAuthored = useCallback(() => runRound(), [runRound]);

  const stop = useCallback(async () => {
    if (!discussion || status !== "streaming") return;
    setStatus("stopping");
    setSuggestions([]);
    try {
      await classroomDiscussionsApi.abort(discussion.id);
    } catch {
      streamControllerRef.current?.abort();
    }
  }, [discussion, status]);

  const complete = useCallback(async () => {
    if (!discussion || discussion.status !== "active" || status !== "idle") return null;
    setStatus("completing");
    setSuggestions([]);
    setError(null);
    try {
      const result = await classroomDiscussionsApi.complete(discussion.id);
      setDiscussion(result.discussion);
      setMessages(sortMessages(result.discussion.messages));
      upsertHistoryDiscussion(result.discussion);
      return result.entryCursor;
    } catch (reason) {
      setError(classroomDiscussionErrorMessage(reason));
      return null;
    } finally {
      setStatus("idle");
    }
  }, [discussion, status, upsertHistoryDiscussion]);

  const latestAgentMessage = useMemo(
    () => messages.filter((message) => message.sender === "agent").at(-1) ?? null,
    [messages],
  );

  const historyDiscussions = useMemo(
    () =>
      allDiscussions.filter(
        (candidate) => candidate.id !== discussion?.id && candidate.messages.length > 0,
      ),
    [allDiscussions, discussion?.id],
  );

  return {
    discussion,
    messages,
    historyDiscussions,
    suggestions,
    latestAgentMessage,
    status,
    error,
    ready: targetKey !== null && restoredKey === targetKey,
    send,
    startAuthored,
    stop,
    complete,
    retryRestore: () => {
      void refreshHistory();
      return restore();
    },
  };
}
