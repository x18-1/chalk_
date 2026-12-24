"use client";

import {
  ArrowUpRight,
  Check,
  FileQuestion,
  Layers,
  Presentation,
  Sparkles,
} from "lucide-react";

import type { ChatStageCardItem } from "../stage-state";
import styles from "../workspace-stage.module.css";

function sceneTypeLabel(type: string) {
  if (type === "slide") return "讲解页";
  if (type === "interactive") return "互动实验";
  if (type === "quiz") return "随堂小测";
  return type;
}

export function ChatStageCard({
  card,
  active,
  onOpen,
}: {
  card: ChatStageCardItem;
  active: boolean;
  onOpen: (card: ChatStageCardItem) => void;
}) {
  const title =
    card.kind === "scene"
      ? card.scene.title
      : card.kind === "classroom_scene_added"
        ? `第 ${card.order} 页 · ${card.sceneTitle}`
        : card.title;

  const subtitle =
    card.kind === "scene"
      ? `即兴黑板 · ${sceneTypeLabel(card.scene.type)}`
      : card.kind === "classroom_created"
        ? `完整课堂 · 规划 ${card.plannedCount} 页`
        : card.kind === "classroom_scene_added"
          ? `${card.title} · ${sceneTypeLabel(card.sceneType)} · ${card.actionCount} 条讲解动作`
          : card.kind === "classroom_generation"
            ? "完整课堂 · 在右侧查看大纲与生成进度"
            : card.sceneCount
              ? `完整课堂 · 共 ${card.sceneCount} 个场景`
              : "完整课堂 · 点击在右侧播放";

  const icon =
    card.kind === "scene" ? (
      card.scene.type === "quiz" ? (
        <FileQuestion size={16} />
      ) : card.scene.type === "interactive" ? (
        <Sparkles size={16} />
      ) : (
        <Presentation size={16} />
      )
    ) : card.kind === "classroom_scene_added" ? (
      card.sceneType === "quiz" ? (
        <FileQuestion size={16} />
      ) : card.sceneType === "interactive" ? (
        <Sparkles size={16} />
      ) : (
        <Presentation size={16} />
      )
    ) : card.kind === "classroom_created" || card.kind === "classroom_generation" ? (
      <Sparkles size={16} />
    ) : (
      <Layers size={16} />
    );

  return (
    <div className={styles.stageCardWrap}>
      <button
        type="button"
        className={`${styles.stageCard} ${active ? styles.stageCardActive : ""}`}
        aria-pressed={active}
        onClick={() => onOpen(card)}
      >
        <span className={styles.stageCardIcon} aria-hidden="true">
          {icon}
        </span>
        <span className={styles.stageCardCopy}>
          <strong>{title}</strong>
          <span>{subtitle}</span>
        </span>
        <span className={styles.stageCardAction}>
          {active ? (
            <>
              <Check size={12} />
              当前展示
            </>
          ) : (
            <>
              {card.kind === "classroom_scene_added" ? "查看该页" : "打开舞台"}
              <ArrowUpRight size={12} />
            </>
          )}
        </span>
      </button>
    </div>
  );
}
