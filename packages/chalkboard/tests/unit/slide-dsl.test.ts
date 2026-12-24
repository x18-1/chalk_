import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalizeClassroomDocument } from '../../src/document.js';
import { normalizeClassroomPackageManifest } from '../../src/import/classroom-package.js';
import { parseStageDocument } from '../../src/schema.js';
import {
  liveChalkboardActionToElement,
  normalizeSlideCanvas,
  SAFE_MATH_MAX_EXPAND,
  safeKatexOptions,
  sanitizeGeneratedSlideElements,
  validateCanvasElementsForWrite,
} from '../../src/slide-dsl.js';

const liveClassroom = JSON.parse(
  readFileSync(new URL('../fixtures/openmaic-live-classroom.json', import.meta.url), 'utf8'),
) as unknown;

describe('@openmaic/dsl and @openmaic/geometry integration', () => {
  it('normalizes every slide in historical live and Fourier .maic.zip classrooms', () => {
    const liveDoc = parseStageDocument(liveClassroom);
    for (const scene of liveDoc.scenes) {
      if (scene.type !== 'slide') continue;
      const slide = normalizeSlideCanvas(scene.content.canvas, { id: scene.id });
      expect(slide.viewportSize).toBeGreaterThan(0);
      expect(slide.viewportRatio).toBeGreaterThan(0);
      expect(slide.elements.length).toBeGreaterThan(0);
    }

    const archive = fileURLToPath(new URL('../../傅里叶变换入门.maic.zip', import.meta.url));
    const manifest = JSON.parse(execFileSync('unzip', ['-p', archive, 'manifest.json'], { encoding: 'utf8' })) as Record<string, unknown>;
    const normalizedPkg = normalizeClassroomDocument(
      normalizeClassroomPackageManifest(manifest, { stageId: 'fourier-transform-intro' }),
    );
    const fourierDoc = parseStageDocument(normalizedPkg);
    let totalElements = 0;
    for (const scene of fourierDoc.scenes) {
      if (scene.type !== 'slide') continue;
      const slide = normalizeSlideCanvas(scene.content.canvas, {
        id: scene.id,
        renderLatexHtml: (latex) => `<span class="katex">${latex}</span>`,
      });
      totalElements += slide.elements.length;
      for (const el of slide.elements) {
        if (el.type === 'latex' && el.latex) {
          expect(el.html || el.path).toBeTruthy();
        }
      }
    }
    expect(totalElements).toBeGreaterThan(20);
  });

  it('normalizes legacy text, shape aliases, table, chart, and code elements cleanly', () => {
    const slide = normalizeSlideCanvas({
      background: '#fffdf9',
      elements: [
        { id: 't1', type: 'text', left: 20, top: 20, width: 300, height: 60, text: '第一行\n第二行', fontSize: 20, lineHeight: 30, textAlign: 'center' },
        { id: 's1', type: 'shape', shape: 'circle', left: 50, top: 100, width: 80, height: 80, fill: '#c15f3c' },
        { id: 'c1', type: 'code', left: 160, top: 100, width: 320, height: 140, language: 'python', code: 'x = 1\nprint(x)' },
        { id: 'tb1', type: 'table', left: 20, top: 260, width: 360, height: 120, data: [['A', 'B'], ['1', '2']] },
        { id: 'ch1', type: 'chart', left: 420, top: 260, width: 360, height: 180, chartType: 'bar', data: { labels: ['甲', '乙'], series: [[3, 5]] } },
      ],
    });

    expect(slide.background).toEqual({ type: 'solid', color: '#fffdf9' });
    expect(slide.elements).toHaveLength(5);
    const textEl = slide.elements[0]!;
    expect(textEl.type === 'text' && textEl.lineHeight).toBe(1.5);
    expect(textEl.type === 'text' && textEl.content).toContain('text-align: center');
    const codeEl = slide.elements[2]!;
    expect(codeEl.type === 'code' && codeEl.lines).toEqual([
      { id: 'L1', content: 'x = 1' },
      { id: 'L2', content: 'print(x)' },
    ]);
  });

  it('falls back malformed SVG shapes to text labels and rejects invalid writes', () => {
    const recovered = sanitizeGeneratedSlideElements([
      {
        id: 'bad-shape-labeled',
        type: 'shape',
        left: 20,
        top: 20,
        width: 120,
        height: 60,
        viewBox: [120, 60],
        path: 'L 10 10 Z',
        fill: '#eef4fb',
        text: { content: '<p>勾股定理</p>', defaultFontName: 'Microsoft YaHei', defaultColor: '#222', align: 'middle' },
      },
      {
        id: 'bad-shape-empty',
        type: 'shape',
        left: 20,
        top: 100,
        width: 120,
        height: 60,
        viewBox: [120, 60],
        path: 'L 10 10 Z',
        fill: '#eef4fb',
      },
      {
        id: 'good-shape',
        type: 'shape',
        left: 200,
        top: 20,
        width: 100,
        height: 50,
        viewBox: [100, 50],
        path: 'M 0 0 H 100 V 50 H 0 Z',
        fill: '#eef4fb',
      },
    ]);

    expect(recovered).toHaveLength(2);
    expect((recovered[0] as { type: string }).type).toBe('text');
    expect((recovered[1] as { id: string }).id).toBe('good-shape');

    const issues = validateCanvasElementsForWrite([
      { type: 'text', width: -10, height: 20, opacity: 1.5 },
      { type: 'shape', width: 50, height: 50, viewBox: [50, 50], path: 'L 10 10' },
    ]);
    expect(issues.length).toBeGreaterThanOrEqual(3);
    expect(issues.some((i) => i.path === 'elements[0].opacity')).toBe(true);
    expect(issues.some((i) => i.path === 'elements[0].width')).toBe(true);
    expect(issues.some((i) => i.path === 'elements[1].path')).toBe(true);
  });

  it('hardens KaTeX render options and converts live chalkboard actions into DSL elements', () => {
    const opts = safeKatexOptions({ displayMode: true, maxExpand: 999999 });
    expect(opts.trust).toBe(false);
    expect(opts.maxExpand).toBe(SAFE_MATH_MAX_EXPAND);
    expect(opts.macros['\\def']).toBeTypeOf('function');
    expect(opts.macros['\\newcommand']).toBeTypeOf('function');

    const line = liveChalkboardActionToElement({
      id: 'l1',
      type: 'wb_draw_line',
      startX: 200,
      startY: 120,
      endX: 80,
      endY: 260,
      points: ['', 'arrow'],
    });
    expect(line).toMatchObject({
      type: 'line',
      left: 80,
      top: 120,
      start: [120, 0],
      end: [0, 140],
      points: ['', 'arrow'],
    });

    const latex = liveChalkboardActionToElement(
      { id: 'f1', type: 'wb_draw_latex', latex: 'a^2 + b^2 = c^2', x: 40, y: 60 },
      { renderLatexHtml: (expr) => `<span class="katex">${expr}</span>` },
    );
    expect(latex).toMatchObject({
      type: 'latex',
      latex: 'a^2 + b^2 = c^2',
      html: '<span class="katex">a^2 + b^2 = c^2</span>',
    });

    const withUnsupported = normalizeSlideCanvas(
      {
        elements: [
          { id: 'future-1', type: 'future-widget', left: 100, top: 200, width: 320, height: 80 },
        ],
      },
      { unsupportedElementText: (type) => `暂不支持课件元素：${type}` },
    );
    expect(withUnsupported.elements).toHaveLength(1);
    expect(withUnsupported.elements[0]).toMatchObject({
      id: 'future-1',
      type: 'text',
      left: 100,
      top: 200,
      width: 320,
      height: 80,
    });
    expect(
      withUnsupported.elements[0]?.type === 'text' && withUnsupported.elements[0].content,
    ).toContain('暂不支持课件元素：future-widget');
  });
});
