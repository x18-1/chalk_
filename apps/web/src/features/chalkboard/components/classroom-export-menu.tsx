"use client";

import { useEffect, useRef, useState } from "react";
import {
  Archive,
  Check,
  Download,
  FileCode2,
  FileText,
  LoaderCircle,
  Presentation,
} from "lucide-react";
import type { StageDocument } from "@chalk/chalkboard";

import {
  exportClassroomChalkZip,
  exportClassroomNotesDocx,
  exportClassroomNotesMarkdown,
  exportClassroomOfflineHtml,
  exportClassroomPptx,
  triggerBlobDownload,
  type ClassroomExportFormat,
} from "../lib/classroom-export";
import styles from "../chalkboard.module.css";

export function ClassroomExportMenu({
  document,
  classroomUrl,
  compact = false,
  iconOnly = false,
  onNotice,
}: {
  document: StageDocument;
  classroomUrl?: string;
  compact?: boolean;
  iconOnly?: boolean;
  onNotice?: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busyFormat, setBusyFormat] = useState<ClassroomExportFormat | null>(null);
  const [recentSuccess, setRecentSuccess] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  async function runExport(format: ClassroomExportFormat) {
    if (busyFormat) return;
    setBusyFormat(format);
    setOpen(false);
    try {
      const result =
        format === "html"
          ? await exportClassroomOfflineHtml(document, { classroomUrl })
          : format === "pptx"
            ? await exportClassroomPptx(document, { classroomUrl })
            : format === "md"
              ? await exportClassroomNotesMarkdown(document)
              : format === "docx"
                ? await exportClassroomNotesDocx(document)
                : await exportClassroomChalkZip(document);
      triggerBlobDownload(result.blob, result.filename);
      setRecentSuccess(true);
      window.setTimeout(() => setRecentSuccess(false), 2400);
      if (result.warning) {
        onNotice?.(result.warning);
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim()
          ? error.message
          : "导出课堂失败，请稍后重试。";
      onNotice?.(message);
    } finally {
      setBusyFormat(null);
    }
  }

  return (
    <div ref={wrapRef} className={styles.exportMenuWrap}>
      <button
        type="button"
        className={
          iconOnly
            ? styles.importCompactButton
            : compact
              ? styles.exportCompactButton
              : styles.exportActionButton
        }
        aria-label="导出课堂"
        title={recentSuccess ? "导出成功" : "导出课堂（HTML / PPTX / 讲稿 / 归档）"}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busyFormat !== null}
        onClick={() => setOpen((value) => !value)}
      >
        {busyFormat ? (
          <LoaderCircle className={styles.importSpinner} size={14} />
        ) : recentSuccess ? (
          <Check size={14} />
        ) : (
          <Download size={14} />
        )}
        {!iconOnly ? <span>{busyFormat ? "导出中…" : recentSuccess ? "已导出" : "导出"}</span> : null}
      </button>

      {open ? (
        <div className={styles.exportPopover} role="menu" aria-label="选择导出格式">
          <button
            type="button"
            role="menuitem"
            className={styles.exportMenuItem}
            onClick={() => void runExport("html")}
          >
            <FileCode2 size={14} />
            <div>
              <strong>离线网页 (.html)</strong>
              <small>含讲解字幕与互动页，超 400 MB 自动转 ZIP</small>
            </div>
          </button>
          <button
            type="button"
            role="menuitem"
            className={styles.exportMenuItem}
            onClick={() => void runExport("pptx")}
          >
            <Presentation size={14} />
            <div>
              <strong>可编辑演示文稿 (.pptx)</strong>
              <small>公式自动转为原生 OMML，附带演讲备注</small>
            </div>
          </button>
          <button
            type="button"
            role="menuitem"
            className={styles.exportMenuItem}
            onClick={() => void runExport("md")}
          >
            <FileText size={14} />
            <div>
              <strong>旁白讲稿 (.md)</strong>
              <small>按页面顺序整理为 Markdown 文档</small>
            </div>
          </button>
          <button
            type="button"
            role="menuitem"
            className={styles.exportMenuItem}
            onClick={() => void runExport("docx")}
          >
            <FileText size={14} />
            <div>
              <strong>Word 讲稿 (.docx)</strong>
              <small>标准 OOXML 文档，便于打印与备课</small>
            </div>
          </button>
          <button
            type="button"
            role="menuitem"
            className={styles.exportMenuItem}
            onClick={() => void runExport("chalk-zip")}
          >
            <Archive size={14} />
            <div>
              <strong>课堂归档 (.chalk.zip)</strong>
              <small>完整课堂包，支持重新导入 Chalk</small>
            </div>
          </button>
        </div>
      ) : null}
    </div>
  );
}
