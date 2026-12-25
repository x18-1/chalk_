"use client";

import JSZip from "jszip";
import type { Slide } from "@chalk/chalkboard";

function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/gu, " ").replace(/\s+/g, " ").trim();
}

function inferSlideTitle(slide: Slide, order: number): string {
  for (const el of slide.elements ?? []) {
    if (el.type === "text" && typeof el.content === "string") {
      const text = stripHtml(el.content);
      if (text.length >= 2) return text.slice(0, 60);
    }
    if (el.type === "shape" && el.text?.content) {
      const text = stripHtml(el.text.content);
      if (text.length >= 2) return text.slice(0, 60);
    }
  }
  return `第 ${order} 页`;
}

function sanitizeMediaExt(filename: string, mimeType: string): string {
  const fromName = filename.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (fromName && fromName.length <= 6) return fromName;
  const mime = mimeType.toLowerCase();
  if (mime.includes("png")) return "png";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("svg")) return "svg";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("wav")) return "wav";
  return "bin";
}

export type ChalkImportManifest = {
  format: "chalk-classroom";
  formatVersion: 1;
  exportedAt: string;
  appVersion: string;
  classroomId: string;
  stage: {
    id: string;
    name: string;
    createdAt: number;
    updatedAt: number;
  };
  scenes: Array<{
    id: string;
    stageId: string;
    type: "slide";
    title: string;
    order: number;
    content: { type: "slide"; canvas: Slide };
    actions: Array<{ id: string; type: "speech"; text: string }>;
  }>;
  mediaIndex: Record<string, { mimeType: string; size: number }>;
};

export type ImportedPptxSlide = Slide & { remark?: string };

export function slidesToChalkManifest(
  title: string,
  slides: readonly ImportedPptxSlide[],
  mediaIndex: Record<string, { mimeType: string; size: number }> = {},
): ChalkImportManifest {
  const now = Date.now();
  const stageId = `pptx-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const cleanTitle = title.replace(/\.pptx$/i, "").trim() || "导入的 PPTX 课堂";

  const scenes = slides.map((slide, index) => {
    const order = index + 1;
    const sceneId = `${stageId}-scene-${order}`;
    const slideTitle = inferSlideTitle(slide, order);
    const remark =
      typeof slide.remark === "string" && slide.remark.trim() ? slide.remark.trim() : "";

    return {
      id: sceneId,
      stageId,
      type: "slide" as const,
      title: slideTitle,
      order,
      content: {
        type: "slide" as const,
        canvas: {
          ...slide,
          id: slide.id || sceneId,
        },
      },
      actions: remark
        ? [{ id: `${sceneId}-speech-1`, type: "speech" as const, text: remark }]
        : [],
    };
  });

  return {
    format: "chalk-classroom",
    formatVersion: 1,
    exportedAt: new Date(now).toISOString(),
    appVersion: "chalk-1.7",
    classroomId: stageId,
    stage: {
      id: stageId,
      name: cleanTitle,
      createdAt: now,
      updatedAt: now,
    },
    scenes,
    mediaIndex,
  };
}

export async function convertPptxFileToChalkArchive(file: File): Promise<{
  archiveFile: File;
  slideCount: number;
}> {
  if (typeof window === "undefined") {
    throw new Error("@openmaic/importer must only run in the browser");
  }

  const { importPptx } = await import("@openmaic/importer");
  const zip = new JSZip();
  const mediaIndex: Record<string, { mimeType: string; size: number }> = {};
  let mediaCounter = 0;

  const importedSlides = await importPptx(file, {
    upload: async (blob: Blob, filename: string) => {
      mediaCounter += 1;
      const mimeType = blob.type || "application/octet-stream";
      const ext = sanitizeMediaExt(filename, mimeType);
      const path = `media/pptx-asset-${mediaCounter}.${ext}`;
      const buffer = await blob.arrayBuffer();
      zip.file(path, buffer);
      mediaIndex[path] = { mimeType, size: buffer.byteLength };
      return path;
    },
  });

  if (!Array.isArray(importedSlides) || importedSlides.length === 0) {
    throw new Error("未在该 PPTX 文件中解析到有效幻灯片。");
  }

  const manifest = slidesToChalkManifest(
    file.name,
    importedSlides as unknown as ImportedPptxSlide[],
    mediaIndex,
  );
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));

  const archiveBlob = await zip.generateAsync({ type: "blob" });
  const baseName = file.name.replace(/\.pptx$/i, "").trim() || "imported-deck";
  const archiveFile = new File([archiveBlob], `${baseName}.chalk.zip`, {
    type: "application/zip",
  });

  return {
    archiveFile,
    slideCount: importedSlides.length,
  };
}
