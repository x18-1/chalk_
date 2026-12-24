"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, ChevronDown, ChevronUp, HelpCircle, Sparkles } from "lucide-react";

import type { AskUserCardData } from "../tool-presentation";
import styles from "../workspace-stage.module.css";

const AUTO_CONFIRM_SECONDS = 10;

export function AskUserCard({
  data,
  skillLabels = [],
  answered,
  disabled = false,
  onSubmit,
}: {
  data: AskUserCardData;
  skillLabels?: string[];
  answered: boolean;
  disabled?: boolean;
  onSubmit: (answerText: string) => void;
}) {
  const options = useMemo(() => data.options ?? [], [data.options]);
  const recommendedOption = useMemo(
    () => options.find((option) => option.recommended) ?? null,
    [options],
  );
  const hasExplicitOther = options.some((option) => option.id === "other");

  const [detailsOpen, setDetailsOpen] = useState(!answered);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    recommendedOption ? [recommendedOption.id] : options[0] ? [options[0].id] : [],
  );
  const [otherSelected, setOtherSelected] = useState(false);
  const [customText, setCustomText] = useState("");
  const [autoConfirmEnabled, setAutoConfirmEnabled] = useState(
    Boolean(!answered && recommendedOption && !data.multiSelect),
  );
  const [secondsLeft, setSecondsLeft] = useState(AUTO_CONFIRM_SECONDS);
  const [hovered, setHovered] = useState(false);
  const submittedRef = useRef(false);

  useEffect(() => {
    if (answered) {
      setDetailsOpen(false);
      setAutoConfirmEnabled(false);
    }
  }, [answered]);

  useEffect(() => {
    if (
      answered ||
      disabled ||
      hovered ||
      !autoConfirmEnabled ||
      !recommendedOption ||
      submittedRef.current
    ) {
      return;
    }
    if (secondsLeft <= 0) {
      submittedRef.current = true;
      onSubmit(recommendedOption.label);
      return;
    }
    const timer = window.setTimeout(() => {
      setSecondsLeft((prev) => prev - 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [answered, autoConfirmEnabled, disabled, hovered, onSubmit, recommendedOption, secondsLeft]);

  function stopAutoConfirm() {
    if (autoConfirmEnabled) setAutoConfirmEnabled(false);
  }

  function handleSelectOption(optionId: string) {
    if (answered || disabled) return;
    stopAutoConfirm();
    if (optionId === "other") {
      setOtherSelected(true);
      if (!data.multiSelect) setSelectedIds([]);
      return;
    }
    if (data.multiSelect) {
      setSelectedIds((current) =>
        current.includes(optionId)
          ? current.filter((id) => id !== optionId)
          : [...current, optionId],
      );
    } else {
      setOtherSelected(false);
      setSelectedIds([optionId]);
    }
  }

  function handleSubmit() {
    if (answered || disabled || submittedRef.current) return;
    stopAutoConfirm();
    const parts: string[] = [];
    for (const option of options) {
      if (option.id !== "other" && selectedIds.includes(option.id)) {
        parts.push(option.label);
      }
    }
    if (otherSelected && customText.trim()) {
      parts.push(customText.trim());
    }
    const reply = parts.join("；").trim();
    if (!reply) return;
    submittedRef.current = true;
    onSubmit(reply);
  }

  const canSubmit =
    !answered &&
    !disabled &&
    (selectedIds.length > 0 || (otherSelected && customText.trim().length > 0));

  return (
    <section
      className={styles.askCard}
      data-answered={answered ? "true" : "false"}
      aria-label="课程方案确认"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {skillLabels.length > 0 ? (
        <div className={styles.askCardSkills}>
          {skillLabels.map((label) => (
            <span key={label} className={styles.askCardSkillBadge}>
              <Sparkles size={11} aria-hidden="true" />
              {label}
            </span>
          ))}
        </div>
      ) : null}

      <div className={styles.askCardStatus}>
        {answered ? (
          <>
            <Check size={13} aria-hidden="true" />
            <span>已回答</span>
          </>
        ) : (
          <>
            <HelpCircle size={13} aria-hidden="true" />
            <span>等你回答</span>
          </>
        )}
      </div>

      <h3 className={styles.askCardQuestion}>{data.question}</h3>

      {data.details ? (
        <div className={styles.askCardDetailsBox} data-open={detailsOpen ? "true" : "false"}>
          {detailsOpen ? (
            <div className={styles.askCardDetailsContent}>
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{data.details}</ReactMarkdown>
            </div>
          ) : null}
          <button
            type="button"
            className={styles.askCardDetailsToggle}
            aria-expanded={detailsOpen}
            onClick={() => {
              stopAutoConfirm();
              setDetailsOpen((open) => !open);
            }}
          >
            {detailsOpen ? (
              <>
                收起方案详情 <ChevronUp size={13} />
              </>
            ) : (
              <>
                展开查看课程方案 <ChevronDown size={13} />
              </>
            )}
          </button>
        </div>
      ) : null}

      {options.length > 0 || !answered ? (
        <div className={styles.askCardOptions} role="group" aria-label={data.question}>
          {options.map((option, index) => {
            const isOther = option.id === "other";
            const picked = isOther ? otherSelected : selectedIds.includes(option.id);
            return (
              <button
                key={option.id}
                type="button"
                className={`${styles.askCardOption} ${picked && !answered ? styles.askCardOptionPicked : ""}`}
                disabled={answered || disabled}
                aria-pressed={picked}
                onClick={() => handleSelectOption(option.id)}
              >
                <span className={styles.askCardOptionIndex}>{index + 1}</span>
                <span className={styles.askCardOptionRadio} data-picked={picked && !answered ? "true" : undefined} />
                <span className={styles.askCardOptionLabel}>{option.label}</span>
                {option.recommended ? (
                  <span className={styles.askCardRecommended}>推荐</span>
                ) : null}
              </button>
            );
          })}
          {!answered && !hasExplicitOther ? (
            <button
              type="button"
              className={`${styles.askCardOption} ${otherSelected ? styles.askCardOptionPicked : ""}`}
              disabled={disabled}
              aria-pressed={otherSelected}
              onClick={() => handleSelectOption("other")}
            >
              <span className={styles.askCardOptionIndex}>{options.length + 1}</span>
              <span className={styles.askCardOptionRadio} data-picked={otherSelected ? "true" : undefined} />
              <span className={styles.askCardOptionLabel}>其他（自定义修改意见）…</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {!answered && otherSelected ? (
        <div className={styles.askCardCustomWrap}>
          <input
            type="text"
            className={styles.askCardCustomInput}
            placeholder="例如：改成 6 页，重点讲内阁与张居正改革…"
            value={customText}
            disabled={disabled}
            onChange={(event) => {
              stopAutoConfirm();
              setCustomText(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canSubmit) {
                event.preventDefault();
                handleSubmit();
              }
            }}
            autoFocus
          />
        </div>
      ) : null}

      {!answered ? (
        <div className={styles.askCardFooter}>
          {recommendedOption && !data.multiSelect ? (
            <label className={styles.askCardAutoToggle}>
              <input
                type="checkbox"
                checked={autoConfirmEnabled}
                disabled={disabled}
                onChange={(event) => {
                  const next = event.target.checked;
                  setAutoConfirmEnabled(next);
                  if (next) setSecondsLeft(AUTO_CONFIRM_SECONDS);
                }}
              />
              <span>
                {autoConfirmEnabled
                  ? `自动确认（${secondsLeft}s）`
                  : "自动确认"}
              </span>
            </label>
          ) : (
            <span />
          )}
          <button
            type="button"
            className={styles.askCardSubmit}
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            提交
          </button>
        </div>
      ) : null}
    </section>
  );
}
