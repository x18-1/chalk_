"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Crosshair,
  History,
  LoaderCircle,
  MessageCircleQuestion,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Send,
  Square,
  UsersRound,
  Volume2,
  X,
} from "lucide-react";
import type {
  ClassroomDiscussion,
  ClassroomDiscussionMessage,
  ClassroomDiscussionParticipant,
} from "../../../api";
import type { ClassroomDiscussionUiStatus } from "../hooks/use-classroom-discussion";
import type { DiscussionSpeechState } from "../hooks/use-discussion-speech";
import type { StageElementReference } from "../lib/element-reference";
import styles from "../chalkboard.module.css";

export function ChatPanel({
  sceneIndex,
  activeSceneId = null,
  actionIndex,
  actionCount,
  discussion,
  participants,
  messages,
  historyDiscussions = [],
  sceneTitleById,
  suggestions = [],
  elementReference = null,
  sentReferences,
  status,
  error,
  canStart,
  canComplete,
  draft,
  voiceStatus,
  speechState,
  isListening,
  onDraftChange,
  onSend,
  onClearElementReference,
  onSelectScene,
  onToggleVoice,
  onStart,
  onStop,
  onComplete,
  onRetry,
  onPauseSpeech,
  onResumeSpeech,
}: {
  sceneIndex: number;
  activeSceneId?: string | null;
  actionIndex: number;
  actionCount: number;
  discussion: string;
  participants: ClassroomDiscussionParticipant[];
  messages: ClassroomDiscussionMessage[];
  historyDiscussions?: readonly ClassroomDiscussion[];
  sceneTitleById?: Readonly<Record<string, { order: number; title: string }>>;
  suggestions?: readonly string[];
  elementReference?: StageElementReference | null;
  sentReferences?: Readonly<Record<number, StageElementReference>>;
  status: ClassroomDiscussionUiStatus;
  error: string | null;
  canStart: boolean;
  canComplete: boolean;
  draft: string;
  voiceStatus: string;
  speechState: DiscussionSpeechState;
  isListening: boolean;
  onDraftChange: (value: string) => void;
  onSend: (message: string) => void;
  onClearElementReference?: () => void;
  onSelectScene?: (sceneId: string) => void;
  onToggleVoice: () => void;
  onStart: () => void;
  onStop: () => void;
  onComplete: () => void;
  onRetry: () => void;
  onPauseSpeech: () => void;
  onResumeSpeech: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});
  const working = status === "streaming" || status === "stopping" || status === "completing";

  const toggleHistorySession = (id: string) => {
    setExpandedHistoryIds((current) => ({ ...current, [id]: !current[id] }));
  };

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, suggestions]);

  useEffect(() => {
    if (elementReference) {
      inputRef.current?.focus();
    }
  }, [elementReference]);

  const sendMessage = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onDraftChange("");
    onSend(text);
  };

  return (
    <div className={styles.chatContent} role="region" aria-label="课堂讨论">
      <div className={styles.chatIntro}>
        <div className={styles.chatIntroHeader}>
          <span><MessageCircleQuestion size={16} /><strong>课堂讨论</strong></span>
          <span className={styles.chatPosition}>S{sceneIndex + 1} · A{Math.min(actionIndex + 1, Math.max(actionCount, 1))}/{Math.max(actionCount, 1)}</span>
          {canComplete ? <button type="button" onClick={onComplete} disabled={working}><Check size={12} />结束讨论</button> : null}
        </div>
        <p>由老师、助教和课堂同伴共同参与。点击课件或黑板上的元素可直接指哪问哪。</p>
        {participants.length > 0 ? <div className={styles.chatParticipants} role="group" aria-label="本节课参与者" tabIndex={0}>
          <UsersRound size={13} />
          {participants.map((participant) => <span key={participant.id} title={participant.persona}>
            <i aria-hidden="true">{participant.name.trim().slice(0, 1)}</i>
            <b>{participant.name}</b>
            <small>{participant.role === "teacher" ? "老师" : participant.role === "assistant" ? "助教" : "同伴"}</small>
          </span>)}
        </div> : null}
        {speechState.phase !== "idle" ? <div className={styles.chatSpeechStatus} role="status" aria-live="polite">
          <Volume2 size={13} />
          <span><strong>{speechState.speakerName ?? "课堂成员"}</strong>{speechState.phase === "paused" ? "的讲解已暂停" : "正在讲解"}</span>
          {speechState.queuedSegments > 0 ? <small>后面还有 {speechState.queuedSegments} 段</small> : null}
          <button
            type="button"
            onClick={speechState.phase === "paused" ? onResumeSpeech : onPauseSpeech}
            aria-label={speechState.phase === "paused" ? "继续讨论语音" : "暂停讨论语音"}
            title={speechState.phase === "paused" ? "继续讨论语音" : "暂停讨论语音"}
          >{speechState.phase === "paused" ? <Play size={11} /> : <Pause size={11} />}</button>
        </div> : null}
      </div>
      <div ref={listRef} className={styles.chatMessageList} aria-label="讨论记录">
        {historyDiscussions.length > 0 ? (
          <section className={styles.chatHistoryGroup} aria-label="本课历史讨论">
            <div className={styles.chatHistoryHeading}>
              <History size={12} aria-hidden="true" />
              <span>本课讨论记录（{historyDiscussions.length}）</span>
            </div>
            {historyDiscussions.map((session) => {
              const expanded = Boolean(expandedHistoryIds[session.id]);
              const sceneMeta = sceneTitleById?.[session.sceneId];
              const firstQuestion = session.messages.find((item) => item.sender === "student")?.content?.trim();
              const sessionLabel = firstQuestion || session.topic;
              const isOtherScene = Boolean(activeSceneId && session.sceneId !== activeSceneId);
              return (
                <div
                  key={session.id}
                  className={`${styles.chatHistoryCard} ${session.status === "active" ? styles.chatHistoryCardActive : ""}`}
                >
                  <button
                    type="button"
                    className={styles.chatHistoryHeader}
                    aria-expanded={expanded}
                    onClick={() => toggleHistorySession(session.id)}
                  >
                    {session.status === "active" ? (
                      <span className={styles.chatHistoryActiveDot} aria-label="进行中" />
                    ) : (
                      <CheckCircle2 size={12} className={styles.chatHistoryDoneIcon} aria-label="已结束" />
                    )}
                    {sceneMeta ? (
                      <span className={styles.chatHistorySceneTag}>第 {sceneMeta.order} 页</span>
                    ) : null}
                    <span className={styles.chatHistoryTitle} title={sessionLabel}>
                      {sessionLabel}
                    </span>
                    <span className={styles.chatHistoryCount}>{session.messages.length}</span>
                    <ChevronDown
                      size={13}
                      className={`${styles.chatHistoryChevron} ${expanded ? styles.chatHistoryChevronOpen : ""}`}
                      aria-hidden="true"
                    />
                  </button>
                  {expanded ? (
                    <div className={styles.chatHistoryBody}>
                      {session.messages.map((item) =>
                        item.sender === "student" ? (
                          <div className={`${styles.chatMessage} ${styles.chatMessageStudent}`} key={item.id}>
                            <div className={styles.chatMessageStudentBody}>
                              <p>{item.content}</p>
                            </div>
                            <span className={styles.studentAvatarSmall}>我</span>
                          </div>
                        ) : (
                          <div className={`${styles.chatMessage} ${styles.chatMessageAgent}`} key={item.id} data-message-status={item.status}>
                            <span className={styles.agentAvatarSmall}>{item.agentName?.trim().slice(0, 1) || "课"}</span>
                            <div>
                              <strong>
                                {item.agentName ?? "课堂成员"}
                                <small>{item.agentRole === "teacher" ? "老师" : item.agentRole === "assistant" ? "助教" : "课堂同伴"}</small>
                              </strong>
                              <p>{item.content}</p>
                            </div>
                          </div>
                        ),
                      )}
                      {isOtherScene && onSelectScene ? (
                        <div className={styles.chatHistoryFooter}>
                          <button
                            type="button"
                            className={styles.chatHistoryJumpBtn}
                            onClick={() => onSelectScene(session.sceneId)}
                          >
                            前往{sceneMeta ? `第 ${sceneMeta.order} 页（${sceneMeta.title}）` : "该页"}继续
                            <ArrowUpRight size={12} aria-hidden="true" />
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </section>
        ) : null}
        {discussion ? <div className={`${styles.chatMessage} ${styles.chatMessagePrompt}`}><span className={styles.chatPromptIcon}>?</span><div><small>当前议题</small><p>{discussion}</p>{canStart ? <button type="button" className={styles.chatStartButton} onClick={onStart} disabled={working}>开始讨论</button> : null}</div></div> : <p className={styles.chatEmpty}>你可以随时提问；当课件发起讨论时，议题也会出现在这里。</p>}
        {messages.map((message) => {
          if (message.sender === "student") {
            const attached = sentReferences?.[message.sequence];
            return (
              <div className={`${styles.chatMessage} ${styles.chatMessageStudent}`} key={message.id}>
                <div className={styles.chatMessageStudentBody}>
                  {attached ? (
                    <span className={styles.chatMessageRefBadge} title={attached.preview ?? attached.label}>
                      <Crosshair size={10} aria-hidden="true" />
                      <span>引用：{attached.label}</span>
                    </span>
                  ) : null}
                  <p>{message.content}</p>
                </div>
                <span className={styles.studentAvatarSmall}>我</span>
              </div>
            );
          }
          return (
            <div className={`${styles.chatMessage} ${styles.chatMessageAgent}`} key={message.id} data-message-status={message.status}>
              <span className={styles.agentAvatarSmall}>{message.agentName?.trim().slice(0, 1) || "课"}</span>
              <div><strong>{message.agentName ?? "课堂成员"}<small>{message.agentRole === "teacher" ? "老师" : message.agentRole === "assistant" ? "助教" : "课堂同伴"}</small></strong><p>{message.content || "正在组织回答…"}{message.status === "streaming" ? <span className={styles.streamingCaret} aria-hidden="true" /> : null}</p>{message.status === "interrupted" ? <small>这条回答被中断，已保留可见内容。</small> : null}</div>
            </div>
          );
        })}
        {status === "restoring" ? <p className={styles.chatActivity}><LoaderCircle className={styles.importSpinner} size={13} />正在恢复讨论记录…</p> : null}
      </div>
      {suggestions.length > 0 && !working ? (
        <div className={styles.chatSuggestions} role="group" aria-label="建议回复">
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              className={styles.chatSuggestionChip}
              onClick={() => onSend(suggestion)}
            >
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}
      {error ? <div className={styles.chatError} role="alert"><span>{error}</span><button type="button" onClick={onRetry}><RotateCcw size={12} />重试</button></div> : null}
      {voiceStatus ? <span className={styles.chatVoiceStatus} role="status">{voiceStatus}</span> : null}
      {elementReference ? (
        <div className={styles.chatElementRefChip} role="status" aria-label={`已选中元素：${elementReference.label}`}>
          <Crosshair size={12} aria-hidden="true" />
          <span title={elementReference.preview ?? elementReference.label}>
            针对「{elementReference.label}」提问
          </span>
          {onClearElementReference ? (
            <button
              type="button"
              aria-label="取消元素引用"
              title="取消元素引用"
              onClick={onClearElementReference}
            >
              <X size={12} />
            </button>
          ) : null}
        </div>
      ) : null}
      <form className={styles.chatComposer} aria-label="课堂讨论输入区" onSubmit={sendMessage}>
        <button className={isListening ? styles.chatMicActive : ""} type="button" aria-label={isListening ? "停止语音输入" : "语音输入"} title={isListening ? "停止语音输入" : "语音输入"} onClick={onToggleVoice} disabled={working}><Mic size={14} /></button>
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          placeholder={
            working
              ? "课堂成员正在回答"
              : elementReference
                ? `关于「${elementReference.label}」，你想问什么？`
                : "写下你想追问的地方"
          }
          aria-label="写下你想追问的地方"
          maxLength={2000}
          disabled={working}
        />
        {working
          ? <button type="button" aria-label="停止这一轮回答" title="停止这一轮回答" onClick={onStop}><Square size={13} /></button>
          : <button type="submit" aria-label="发送" title="发送" disabled={!draft.trim()}><Send size={15} /></button>}
      </form>
    </div>
  );
}
