import katex from "katex";
import JSZip from "jszip";
import { rewriteInteractiveLibraries } from "@chalk/chalkboard-generation/browser";
import {
  normalizeSlideCanvas,
  safeKatexOptions,
  type Action,
  type Scene,
  type Slide,
  type StageDocument,
} from "@chalk/chalkboard";
import { collectSpeechText } from "@openmaic/exporter/narration";
import {
  STANDALONE_HTML_MAX_BYTES,
  STANDALONE_HTML_SIZE_WARNING_BYTES,
  buildStandaloneZip,
  exportStandaloneHtml,
  type StandaloneEmbeddedMedia,
  type StandaloneLinkedFile,
  type StandalonePage,
  type StandalonePlaybackPayload,
} from "@openmaic/exporter/html";
import type { PptxDeckEntry } from "@openmaic/exporter/pptx";
import type { ClassroomManifest, ExportSceneContent, MediaIndexEntry } from "@openmaic/exporter/zip";

import { sanitizeClassroomMarkup } from "./safe-html";
import {
  DEFAULT_STANDALONE_STRINGS,
  STANDALONE_PLAYER_SCRIPT,
  STANDALONE_PLAYER_STYLE,
} from "./standalone-player-template";

export type ClassroomExportFormat = "html" | "pptx" | "md" | "docx" | "chalk-zip";

export type ClassroomExportResult = {
  format: ClassroomExportFormat;
  filename: string;
  blob: Blob;
  packagedAsZip?: boolean;
  warning?: string;
};

export function sanitizeExportFilename(title: string, extension: string): string {
  const withoutControls = Array.from(title)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
  const cleaned = withoutControls
    .replace(/[\\/:*?"<>|]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const stem = cleaned || "chalk-classroom";
  return `${stem}.${extension.replace(/^\./, "")}`;
}

function renderLatexToSafeHtml(latex: string): string {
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

function sanitizeMarkdownHeading(text: string): string {
  const flattened = text.replace(/[\r\n]+/g, " ").trim();
  return flattened.replace(/^#+/, (hashes) =>
    hashes
      .split("")
      .map((char) => `\\${char}`)
      .join(""),
  );
}

function orderedScenes(document: StageDocument): Scene[] {
  return [...document.scenes]
    .filter((scene) => scene.id !== "scene_authoring_cover")
    .sort((left, right) => left.order - right.order);
}

async function fetchAuthenticatedMediaBlob(
  url: string,
  fetcher?: (ref: string) => Promise<Blob | null>,
): Promise<Blob | null> {
  if (fetcher) return fetcher(url);
  if (url.startsWith("data:")) {
    const response = await fetch(url);
    return response.ok ? response.blob() : null;
  }
  if (typeof window === "undefined") return null;
  let parsed: URL;
  try {
    parsed = new URL(url, window.location.href);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const response = await fetch(parsed.href, { credentials: "include" });
  if (!response.ok) return null;
  return response.blob();
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function extensionForMime(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  if (normalized === "image/png") return "png";
  if (normalized === "image/jpeg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/gif") return "gif";
  if (normalized === "image/svg+xml") return "svg";
  if (normalized === "audio/mpeg") return "mp3";
  if (normalized === "audio/wav") return "wav";
  if (normalized === "video/mp4") return "mp4";
  return "bin";
}

/**
 * Rewrites external CDN library links inside interactive HTML scenes to local
 * `/vendor/interactive/` bundles, inlines reachable local bundles, and strips
 * any remaining remote CDN script/stylesheet tags so offline exports strictly
 * satisfy `connect-src 'none'` with zero external CDN dependencies.
 */
async function prepareOfflineInteractiveHtml(
  rawHtml: string,
  fetcher?: (ref: string) => Promise<Blob | null>,
): Promise<string> {
  const rewritten = rewriteInteractiveLibraries(rawHtml, "/vendor/interactive").html;
  const cache = new Map<string, string | null>();

  async function readVendorAsset(path: string): Promise<string | null> {
    if (cache.has(path)) return cache.get(path) ?? null;
    try {
      const blob = await fetchAuthenticatedMediaBlob(path, fetcher);
      const text = blob ? await blob.text() : null;
      cache.set(path, text);
      return text;
    } catch {
      cache.set(path, null);
      return null;
    }
  }

  let output = rewritten;
  const scriptRegex =
    /<script\b[^>]*\bsrc=(["'])(\/vendor\/interactive\/[^"']+)\1[^>]*>\s*<\/script>/giu;
  for (const match of [...output.matchAll(scriptRegex)]) {
    const fullTag = match[0];
    const assetPath = match[2];
    if (!assetPath) continue;
    const inlineCode = await readVendorAsset(assetPath);
    if (inlineCode) {
      output = output.replace(fullTag, `<script>${inlineCode.replace(/<\/script/gi, "<\\/script")}</script>`);
    }
  }

  const linkRegex = /<link\b[^>]*\bhref=(["'])(\/vendor\/interactive\/[^"']+)\1[^>]*\/?>/giu;
  for (const match of [...output.matchAll(linkRegex)]) {
    const fullTag = match[0];
    const assetPath = match[2];
    if (!assetPath) continue;
    const inlineCss = await readVendorAsset(assetPath);
    if (inlineCss) {
      output = output.replace(fullTag, `<style>${inlineCss.replace(/<\/style/gi, "<\\/style")}</style>`);
    }
  }

  output = output
    .replace(/<script\b[^>]*\bsrc=(["'])https?:\/\/[^"']+\1[^>]*>\s*<\/script>/giu, "")
    .replace(/<link\b[^>]*\bhref=(["'])https?:\/\/[^"']+\1[^>]*\/?>/giu, "");

  return output;
}

function collectSceneNarrations(document: StageDocument) {
  return orderedScenes(document)
    .map((scene, index) => ({
      sceneId: scene.id,
      title: scene.title || `第 ${index + 1} 页`,
      text: collectSpeechText(scene, { keepWhitespaceOnly: false, trim: true }),
    }))
    .filter((entry) => entry.text.length > 0);
}

export function buildClassroomNotesMarkdown(document: StageDocument): string {
  const title = document.stage.name || "Chalk 课堂讲稿";
  const entries = collectSceneNarrations(document);
  const lines = [`# ${sanitizeMarkdownHeading(title)}`];
  if (entries.length === 0) {
    lines.push("", "本堂课暂未包含教师旁白讲稿。");
    return `${lines.join("\n")}\n`;
  }
  for (const entry of entries) {
    lines.push("", `## ${sanitizeMarkdownHeading(entry.title)}`, "");
    const paragraphs = entry.text
      .replace(/\r\n?/g, "\n")
      .split(/\n{2,}/)
      .map((p) => p.replace(/\n/g, " ").trim())
      .filter(Boolean);
    for (const p of paragraphs) {
      lines.push(p, "");
    }
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

export async function exportClassroomNotesMarkdown(
  document: StageDocument,
): Promise<ClassroomExportResult> {
  const markdown = buildClassroomNotesMarkdown(document);
  return {
    format: "md",
    filename: sanitizeExportFilename(`${document.stage.name || "classroom"}-notes`, "md"),
    blob: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
  };
}

export async function exportClassroomNotesDocx(
  document: StageDocument,
): Promise<ClassroomExportResult> {
  const docx = await import("docx");
  const title = document.stage.name || "Chalk 课堂讲稿";
  const entries = collectSceneNarrations(document);
  const children = [
    new docx.Paragraph({ text: title, heading: docx.HeadingLevel.HEADING_1 }),
  ];

  if (entries.length === 0) {
    children.push(new docx.Paragraph({ text: "本堂课暂未包含教师旁白讲稿。" }));
  } else {
    for (const entry of entries) {
      children.push(
        new docx.Paragraph({ text: entry.title, heading: docx.HeadingLevel.HEADING_2 }),
      );
      for (const raw of entry.text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
        const paragraph = raw.trim();
        if (!paragraph) continue;
        const lines = paragraph.split("\n");
        children.push(
          new docx.Paragraph({
            children: lines.map(
              (line, idx) => new docx.TextRun({ text: line, break: idx > 0 ? 1 : undefined }),
            ),
          }),
        );
      }
    }
  }

  const doc = new docx.Document({ sections: [{ children }] });
  const rawBlob = await docx.Packer.toBlob(doc);
  const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const blob = rawBlob.type === docxMime ? rawBlob : new Blob([rawBlob], { type: docxMime });

  return {
    format: "docx",
    filename: sanitizeExportFilename(`${document.stage.name || "classroom"}-notes`, "docx"),
    blob,
  };
}

export async function exportClassroomPptx(
  document: StageDocument,
  options: {
    classroomUrl?: string;
    fetchAsset?: (ref: string) => Promise<Blob | null>;
  } = {},
): Promise<ClassroomExportResult> {
  const { exportPptx } = await import("@openmaic/exporter/pptx");
  const scenes = orderedScenes(document);
  const slides: Slide[] = [];
  const speakerNotes: string[] = [];
  const deck: PptxDeckEntry[] = [];

  for (const scene of scenes) {
    const notes = collectSpeechText(scene, { keepWhitespaceOnly: false, trim: true }) || undefined;
    if (scene.type === "slide" && scene.content.type === "slide") {
      const normalized = normalizeSlideCanvas(scene.content.canvas, {
        id: scene.id,
        geometryMode: "render",
        sanitizeHtml: sanitizeClassroomMarkup,
        renderLatexHtml: renderLatexToSafeHtml,
      });
      const slideIndex = slides.length;
      slides.push(normalized);
      speakerNotes.push(notes ?? "");
      deck.push({ kind: "slide", slideIndex });
      continue;
    }

    if (scene.type === "quiz" || scene.type === "interactive" || scene.type === "pbl") {
      const rawQuestions = (scene.content as Record<string, unknown>).questions;
      const questions =
        scene.type === "quiz" && Array.isArray(rawQuestions)
          ? (rawQuestions as Array<{ question?: string; prompt?: string }>)
          : [];
      const items =
        scene.type === "quiz"
          ? questions
              .map((q) => (q.question ?? q.prompt ?? "").trim())
              .filter(Boolean)
              .slice(0, 6)
          : undefined;
      deck.push({
        kind: "placeholder",
        placeholder: {
          sceneType: scene.type,
          typeLabel:
            scene.type === "quiz"
              ? "随堂小测"
              : scene.type === "interactive"
                ? "互动实验"
                : "项目式课堂",
          title: scene.title || "互动环节",
          description:
            scene.type === "quiz"
              ? "本页包含互动练习题，建议在 Chalk 在线课堂中作答并查看即时解析。"
              : "本页为交互式动态实验，请扫描二维码或在 Chalk 课堂中动手体验。",
          ...(notes ? { notes } : {}),
          ...(scene.type === "quiz" && questions.length > 0
            ? { meta: `共 ${questions.length} 道练习题` }
            : {}),
          ...(items && items.length > 0 ? { items } : {}),
          ...(options.classroomUrl
            ? { online: { url: options.classroomUrl, label: "在 Chalk 中打开此页" } }
            : {}),
        },
      });
    }
  }

  if (deck.length === 0) {
    throw new Error("当前课堂没有可导出的页面内容。");
  }

  const blob = await exportPptx(slides as unknown as Parameters<typeof exportPptx>[0], {
    viewportSize: 1000,
    viewportRatio: 0.5625,
    speakerNotes,
    deck,
    fetchAsset: (ref) => fetchAuthenticatedMediaBlob(ref, options.fetchAsset),
  });

  return {
    format: "pptx",
    filename: sanitizeExportFilename(document.stage.name || "classroom", "pptx"),
    blob,
  };
}

export async function exportClassroomOfflineHtml(
  document: StageDocument,
  options: {
    classroomUrl?: string;
    fetchAsset?: (ref: string) => Promise<Blob | null>;
    maxSingleFileBytes?: number;
  } = {},
): Promise<ClassroomExportResult> {
  const maxSingleFileBytes = options.maxSingleFileBytes ?? STANDALONE_HTML_MAX_BYTES;
  const scenes = orderedScenes(document);
  const mediaBlobs = new Map<string, { path: string; mimeType: string; blob: Blob; kind: "image" | "media" }>();
  let assetCounter = 0;

  async function collectMedia(ref: string | undefined, kind: "image" | "media"): Promise<string | undefined> {
    if (!ref || ref.startsWith("data:")) return ref;
    const existing = mediaBlobs.get(ref);
    if (existing) return existing.path;
    const blob = await fetchAuthenticatedMediaBlob(ref, options.fetchAsset);
    if (!blob) return undefined;
    assetCounter += 1;
    const mimeType = blob.type || "application/octet-stream";
    const ext = extensionForMime(mimeType);
    const dir = kind === "image" ? "images" : "media";
    const path = `${dir}/asset-${assetCounter}.${ext}`;
    mediaBlobs.set(ref, { path, mimeType, blob, kind });
    return path;
  }

  const preparedScenes: Array<Record<string, unknown>> = [];
  for (const scene of scenes) {
    let preparedContent: Record<string, unknown> = scene.content as unknown as Record<string, unknown>;
    if (scene.type === "slide" && scene.content.type === "slide") {
      const normalized = normalizeSlideCanvas(scene.content.canvas, {
        id: scene.id,
        geometryMode: "render",
        sanitizeHtml: sanitizeClassroomMarkup,
        renderLatexHtml: renderLatexToSafeHtml,
      });
      const elements = await Promise.all(
        normalized.elements.map(async (el) => {
          if (el.type === "image" && el.src) {
            const path = await collectMedia(el.src, "image");
            return { ...el, src: path ?? "" };
          }
          if (el.type === "video") {
            const videoSrc = await collectMedia(el.mediaRef ?? el.src, "media");
            const posterSrc = await collectMedia(el.poster, "image");
            return {
              ...el,
              ...(videoSrc ? { src: videoSrc, mediaRef: videoSrc } : {}),
              ...(posterSrc ? { poster: posterSrc } : {}),
            };
          }
          if (el.type === "latex" && el.latex) {
            return { ...el, html: renderLatexToSafeHtml(el.latex) };
          }
          return el;
        }),
      );
      preparedContent = {
        type: "slide",
        canvas: { ...normalized, elements },
      };
    } else if (
      scene.type === "interactive" &&
      typeof (scene.content as Record<string, unknown>).html === "string"
    ) {
      const offlineHtml = await prepareOfflineInteractiveHtml(
        String((scene.content as Record<string, unknown>).html),
        options.fetchAsset,
      );
      preparedContent = {
        ...preparedContent,
        html: offlineHtml,
      };
    }

    const actions = await Promise.all(
      (scene.actions ?? []).map(async (action: Action) => {
        const record = action as unknown as Record<string, unknown>;
        if (action.type === "speech" && typeof record.audioRef === "string" && record.audioRef) {
          const path = await collectMedia(record.audioRef, "media");
          return { ...record, ...(path ? { audioRef: path } : {}) };
        }
        return record;
      }),
    );

    preparedScenes.push({
      id: scene.id,
      type: scene.type,
      title: scene.title,
      order: scene.order,
      content: preparedContent,
      actions,
    });
  }

  const mediaIndex: Record<string, MediaIndexEntry> = {};
  let totalRawMediaBytes = 0;
  for (const asset of mediaBlobs.values()) {
    totalRawMediaBytes += asset.blob.size;
    mediaIndex[asset.path] = {
      type: asset.kind === "image" ? "image" : "audio",
      mimeType: asset.mimeType,
      size: asset.blob.size,
    };
  }

  const manifest: ClassroomManifest<ExportSceneContent> = {
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    appVersion: "chalk-1.7",
    stage: {
      name: document.stage.name || "Chalk Classroom",
      ...(document.stage.description ? { description: document.stage.description } : {}),
      createdAt: document.stage.createdAt ?? Date.now(),
      updatedAt: document.stage.updatedAt ?? Date.now(),
    },
    agents: [],
    scenes: preparedScenes as unknown as ClassroomManifest<ExportSceneContent>["scenes"],
    mediaIndex,
  };

  const basePage: StandalonePage = {
    manifest,
    config: {
      strings: DEFAULT_STANDALONE_STRINGS,
      ...(options.classroomUrl ? { classroomUrl: options.classroomUrl } : {}),
    },
    playerScript: STANDALONE_PLAYER_SCRIPT,
    playerStyle: STANDALONE_PLAYER_STYLE,
    lang: "zh-CN",
  };

  const estimatedSingleFileBytes =
    JSON.stringify(manifest).length +
    STANDALONE_PLAYER_SCRIPT.length +
    STANDALONE_PLAYER_STYLE.length +
    Math.ceil(totalRawMediaBytes * 1.37);

  if (estimatedSingleFileBytes > maxSingleFileBytes) {
    const linkedFiles: StandaloneLinkedFile[] = [];
    const linkedPayloads: StandalonePlaybackPayload[] = [];
    for (const asset of mediaBlobs.values()) {
      if (asset.kind === "image") {
        linkedFiles.push({ path: asset.path, blob: asset.blob });
      } else {
        linkedPayloads.push({ key: asset.path, mimeType: asset.mimeType, blob: asset.blob });
      }
    }
    const zipBlob = await buildStandaloneZip(basePage, {
      files: linkedFiles,
      payloads: linkedPayloads,
    }, {
      zipReadme:
        "请先完整解压此 ZIP 压缩包，然后用浏览器打开 classroom.html。请保持 images / media 文件夹与 classroom.html 位于同一目录。",
    });
    return {
      format: "html",
      filename: sanitizeExportFilename(`${document.stage.name || "classroom"}-offline`, "zip"),
      blob: zipBlob,
      packagedAsZip: true,
      warning: "课堂媒体体积超过单文件上限，已自动切换为离线网页 + 媒体目录 ZIP 压缩包。",
    };
  }

  const embeddedMedia: StandaloneEmbeddedMedia[] = [];
  for (const asset of mediaBlobs.values()) {
    embeddedMedia.push({
      key: asset.path,
      mimeType: asset.mimeType,
      base64: await blobToBase64(asset.blob),
    });
  }

  const htmlBlob = exportStandaloneHtml({
    ...basePage,
    embeddedMedia,
  });

  return {
    format: "html",
    filename: sanitizeExportFilename(document.stage.name || "classroom", "html"),
    blob: htmlBlob,
    packagedAsZip: false,
    ...(htmlBlob.size > STANDALONE_HTML_SIZE_WARNING_BYTES
      ? { warning: "离线 HTML 文件较大（超过 100 MB），建议使用桌面浏览器本地打开。" }
      : {}),
  };
}

export async function exportClassroomChalkZip(
  document: StageDocument,
  options: { fetchAsset?: (ref: string) => Promise<Blob | null> } = {},
): Promise<ClassroomExportResult> {
  const zip = new JSZip();
  const mediaIndex: Record<string, { mimeType: string; size: number }> = {};
  const seenUrls = new Map<string, string>();
  let mediaCounter = 0;

  async function storeMedia(url: string | undefined): Promise<string | undefined> {
    if (!url || url.startsWith("data:") || url.startsWith("media/")) return url;
    const cached = seenUrls.get(url);
    if (cached) return cached;
    const blob = await fetchAuthenticatedMediaBlob(url, options.fetchAsset);
    if (!blob) return url;
    mediaCounter += 1;
    const mimeType = blob.type || "application/octet-stream";
    const path = `media/asset-${mediaCounter}.${extensionForMime(mimeType)}`;
    const buf = await blob.arrayBuffer();
    zip.file(path, buf);
    mediaIndex[path] = { mimeType, size: buf.byteLength };
    seenUrls.set(url, path);
    return path;
  }

  const scenes = await Promise.all(
    orderedScenes(document).map(async (scene) => {
      if (scene.type === "slide" && scene.content.type === "slide") {
        const canvas = scene.content.canvas as { elements?: Array<Record<string, unknown>> };
        const elements = Array.isArray(canvas.elements)
          ? await Promise.all(
              canvas.elements.map(async (el) => {
                if (el.type === "image" && typeof el.src === "string") {
                  return { ...el, src: (await storeMedia(el.src)) ?? el.src };
                }
                if (el.type === "video") {
                  const nextSrc = typeof el.src === "string" ? await storeMedia(el.src) : undefined;
                  const nextPoster = typeof el.poster === "string" ? await storeMedia(el.poster) : undefined;
                  return {
                    ...el,
                    ...(nextSrc ? { src: nextSrc } : {}),
                    ...(nextPoster ? { poster: nextPoster } : {}),
                  };
                }
                return el;
              }),
            )
          : [];
        return {
          ...scene,
          content: { ...scene.content, canvas: { ...canvas, elements } },
        };
      }
      return scene;
    }),
  );

  const manifest = {
    format: "chalk-classroom",
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    appVersion: "chalk-1.7",
    classroomId: document.stage.id,
    stage: document.stage,
    scenes,
    mediaIndex,
  };
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  const blob = await zip.generateAsync({ type: "blob" });

  return {
    format: "chalk-zip",
    filename: sanitizeExportFilename(document.stage.name || "classroom", "chalk.zip"),
    blob,
  };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
