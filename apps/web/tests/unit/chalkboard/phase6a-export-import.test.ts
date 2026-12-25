import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import type { StageDocument } from "@chalk/chalkboard";

import {
  buildClassroomNotesMarkdown,
  exportClassroomChalkZip,
  exportClassroomNotesDocx,
  exportClassroomOfflineHtml,
  exportClassroomPptx,
} from "../../../src/features/chalkboard/lib/classroom-export";
import {
  slidesToChalkManifest,
  type ImportedPptxSlide,
} from "../../../src/features/chalkboard/lib/pptx-import";

const TINY_PNG_BYTES = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45,
  180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

const sampleDocument: StageDocument = {
  stage: {
    id: "stage-pythagorean",
    name: "勾股定理入门",
    description: "从面积直观理解直角三角形三边关系",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  },
  scenes: [
    {
      id: "scene-1",
      stageId: "stage-pythagorean",
      type: "slide",
      title: "直角三角形的面积关系",
      order: 1,
      content: {
        type: "slide",
        canvas: {
          id: "scene-1",
          viewportSize: 1000,
          viewportRatio: 0.5625,
          background: { type: "solid", color: "#fffdf9" },
          elements: [
            {
              id: "el-heading",
              type: "text",
              left: 60,
              top: 50,
              width: 600,
              height: 60,
              rotate: 0,
              content: "<p>勾股定理核心公式</p>",
              defaultFontName: "Microsoft YaHei",
              defaultColor: "#2b2926",
            },
            {
              id: "el-formula",
              type: "latex",
              left: 120,
              top: 150,
              width: 360,
              height: 80,
              rotate: 0,
              latex: "a^2 + b^2 = c^2",
              path: "",
              color: "#c15f3c",
              strokeWidth: 1,
              viewBox: [360, 80],
              fixedRatio: true,
            },
            {
              id: "el-diagram",
              type: "image",
              left: 560,
              top: 140,
              width: 280,
              height: 200,
              rotate: 0,
              src: "https://chalk.local/api/media/diagram.png",
              fixedRatio: true,
            },
          ],
        },
      },
      actions: [
        { id: "act-1", type: "spotlight", elementId: "el-formula" },
        { id: "act-2", type: "speech", text: "请看这个直角三角形公式，两条直角边的平方和等于斜边的平方。" },
      ],
    },
    {
      id: "scene-2",
      stageId: "stage-pythagorean",
      type: "interactive",
      title: "交互式拼图验证",
      order: 2,
      content: {
        type: "interactive",
        html: '<!doctype html><html><head><script src="https://cdn.tailwindcss.com"></script></head><body><h1>交互拼图</h1></body></html>',
      },
      actions: [],
    },
    {
      id: "scene-3",
      stageId: "stage-pythagorean",
      type: "quiz",
      title: "随堂小测：3-4-5 三角形",
      order: 3,
      content: {
        type: "quiz",
        questions: [
          {
            id: "q1",
            type: "single",
            question: "两条直角边分别为 3 和 4，斜边长度是多少？",
            options: [
              { label: "5", value: "5" },
              { label: "6", value: "6" },
            ],
            answer: ["5"],
            analysis: "3² + 4² = 9 + 16 = 25 = 5²",
          },
        ],
      },
      actions: [
        { id: "act-3", type: "speech", text: "来做一道小测检验一下刚才的公式。" },
      ],
    },
  ],
};

describe("Phase 6A multi-format classroom export & PPTX import", () => {
  it("exports editable .pptx with native OMML math, speaker notes, and quiz/interactive placeholder slides", async () => {
    const result = await exportClassroomPptx(sampleDocument, {
      classroomUrl: "http://localhost:3000/chalkboard?id=stage-pythagorean",
      fetchAsset: async () => new Blob([TINY_PNG_BYTES], { type: "image/png" }),
    });

    expect(result.filename).toBe("勾股定理入门.pptx");
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer());
    const slide1Xml = await zip.file("ppt/slides/slide1.xml")?.async("string");
    const slide3Xml = await zip.file("ppt/slides/slide3.xml")?.async("string");
    const notes1Xml = await zip.file("ppt/notesSlides/notesSlide1.xml")?.async("string");

    expect(slide1Xml).toBeTruthy();
    expect(slide1Xml).toContain("勾股定理核心公式");
    expect(slide1Xml).toMatch(/m:oMath|a14:m/);
    expect(notes1Xml).toContain("两条直角边的平方和等于斜边的平方");
    expect(slide3Xml).toContain("随堂小测");
  });

  it("exports self-contained offline HTML with strict CSP, pre-rendered KaTeX, and zero external CDNs", async () => {
    const result = await exportClassroomOfflineHtml(sampleDocument, {
      fetchAsset: async (ref) =>
        ref.endsWith(".js")
          ? new Blob(["/* local tailwind stub */"], { type: "application/javascript" })
          : new Blob([TINY_PNG_BYTES], { type: "image/png" }),
    });

    expect(result.packagedAsZip).toBe(false);
    expect(result.filename).toBe("勾股定理入门.html");
    const html = await result.blob.text();
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain('id="openmaic-player"');
    expect(html).toContain('id="openmaic-classroom"');
    expect(html).toContain("katex");
    expect(html).not.toMatch(/https?:\/\/(?:cdn\.|unpkg\.com|cdn\.jsdelivr\.net)/i);
  });

  it("automatically falls back to HTML + media ZIP when estimated size exceeds threshold", async () => {
    const result = await exportClassroomOfflineHtml(sampleDocument, {
      fetchAsset: async () => new Blob([TINY_PNG_BYTES], { type: "image/png" }),
      maxSingleFileBytes: 500,
    });

    expect(result.packagedAsZip).toBe(true);
    expect(result.filename).toBe("勾股定理入门-offline.zip");
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer());
    expect(zip.file("classroom.html")).toBeTruthy();
    expect(zip.file("README.txt")).toBeTruthy();
    expect(zip.file("images/asset-1.png")).toBeTruthy();
    const pageHtml = await zip.file("classroom.html")!.async("string");
    expect(pageHtml).toContain("img-src 'self' data: blob:");
  });

  it("exports clean Markdown and genuine OOXML .docx lecture notes", async () => {
    const md = buildClassroomNotesMarkdown(sampleDocument);
    expect(md).toContain("# 勾股定理入门");
    expect(md).toContain("## 直角三角形的面积关系");
    expect(md).toContain("两条直角边的平方和等于斜边的平方");

    const docxResult = await exportClassroomNotesDocx(sampleDocument);
    expect(docxResult.filename).toBe("勾股定理入门-notes.docx");
    const zip = await JSZip.loadAsync(await docxResult.blob.arrayBuffer());
    const docXml = await zip.file("word/document.xml")?.async("string");
    expect(docXml).toContain("勾股定理入门");
    expect(docXml).toContain("两条直角边的平方和等于斜边的平方");
  });

  it("exports canonical .chalk.zip archive and builds valid manifests for imported PPTX slides", async () => {
    const archiveResult = await exportClassroomChalkZip(sampleDocument, {
      fetchAsset: async () => new Blob([TINY_PNG_BYTES], { type: "image/png" }),
    });
    expect(archiveResult.filename).toBe("勾股定理入门.chalk.zip");
    const zip = await JSZip.loadAsync(await archiveResult.blob.arrayBuffer());
    const manifestRaw = await zip.file("manifest.json")?.async("string");
    expect(manifestRaw).toBeTruthy();
    const manifest = JSON.parse(manifestRaw!) as {
      format: string;
      formatVersion: number;
      mediaIndex: Record<string, unknown>;
    };
    expect(manifest.format).toBe("chalk-classroom");
    expect(manifest.formatVersion).toBe(1);
    expect(Object.keys(manifest.mediaIndex)).toEqual(["media/asset-1.png"]);
    expect(zip.file("media/asset-1.png")).toBeTruthy();

    const importedSlides: ImportedPptxSlide[] = [
      {
        id: "imp-1",
        viewportSize: 1000,
        viewportRatio: 0.5625,
        theme: {
          themeColors: ["#c15f3c"],
          fontColor: "#2b2926",
          fontName: "Microsoft YaHei",
          backgroundColor: "#fffdf9",
        },
        background: { type: "solid", color: "#fffdf9" },
        remark: "这是从 PPTX 备注导入的讲解词。",
        elements: [
          {
            id: "t1",
            type: "text",
            left: 40,
            top: 40,
            width: 500,
            height: 60,
            rotate: 0,
            content: "<p>导入的第一页标题</p>",
            defaultFontName: "Microsoft YaHei",
            defaultColor: "#2b2926",
          },
        ],
      },
    ];
    const pptxManifest = slidesToChalkManifest("几何复习.pptx", importedSlides, {
      "media/pptx-asset-1.png": { mimeType: "image/png", size: 68 },
    });
    expect(pptxManifest.format).toBe("chalk-classroom");
    expect(pptxManifest.stage.name).toBe("几何复习");
    expect(pptxManifest.scenes[0]?.title).toBe("导入的第一页标题");
    expect(pptxManifest.scenes[0]?.actions[0]).toMatchObject({
      type: "speech",
      text: "这是从 PPTX 备注导入的讲解词。",
    });
  });
});
