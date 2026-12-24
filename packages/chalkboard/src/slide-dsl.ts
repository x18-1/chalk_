import {
  AUTOMATED_EDIT_LIMITS,
  ELEMENT_DEFAULTS,
  ELEMENT_EDIT_RANGES,
  ElementTypes,
  SAFE_MATH_MAX_EXPAND,
  safeKatexOptions,
  type ChartData,
  type ChartType,
  type CodeLine,
  type LinePoint,
  type LineStyleType,
  type PPTChartElement,
  type PPTCodeElement,
  type PPTElement,
  type PPTElementOutline,
  type PPTImageElement,
  type PPTLatexElement,
  type PPTLineElement,
  type PPTShapeElement,
  type PPTTableElement,
  type PPTTextElement,
  type PPTVideoElement,
  type Slide,
  type SlideBackground,
  type SlideTheme,
  type TableCell,
  type TextAlign,
} from '@chalk/chalkboard-dsl';
import {
  INPUT_PATH_LIMITS,
  RENDER_PATH_LIMITS,
  shapeToTextFallback,
  validateShapeGeometry,
  validateSvgPath,
  type GeometryError,
  type PathLimits,
  type PathValidation,
} from '@chalk/chalkboard-geometry';
import type { Action } from './schema';

export {
  AUTOMATED_EDIT_LIMITS,
  ELEMENT_DEFAULTS,
  ELEMENT_EDIT_RANGES,
  ElementTypes,
  INPUT_PATH_LIMITS,
  RENDER_PATH_LIMITS,
  SAFE_MATH_MAX_EXPAND,
  safeKatexOptions,
  shapeToTextFallback,
  validateShapeGeometry,
  validateSvgPath,
};
export type {
  ChartData,
  ChartType,
  CodeLine,
  GeometryError,
  LinePoint,
  LineStyleType,
  PPTChartElement,
  PPTCodeElement,
  PPTElement,
  PPTElementOutline,
  PPTImageElement,
  PPTLatexElement,
  PPTLineElement,
  PPTShapeElement,
  PPTTableElement,
  PPTTextElement,
  PPTVideoElement,
  PathLimits,
  PathValidation,
  Slide,
  SlideBackground,
  SlideTheme,
  TableCell,
};

export interface NormalizeSlideCanvasOptions {
  id?: string;
  geometryMode?: 'render' | 'input';
  sanitizeHtml?: (html: string) => string;
  renderLatexHtml?: (latex: string) => string;
  unsupportedElementText?: (type: string) => string;
}

export interface CanvasElementValidationIssue {
  path: string;
  message: string;
}

const DEFAULT_THEME: SlideTheme = {
  backgroundColor: '#ffffff',
  themeColors: ['#3f6f8c', '#c15f3c', '#42604a', '#a76024', '#7a5b83'],
  fontColor: '#333333',
  fontName: 'Microsoft YaHei',
};

const VALID_CHART_TYPES = new Set<ChartType>([
  'bar',
  'column',
  'line',
  'pie',
  'ring',
  'area',
  'radar',
  'scatter',
]);

const VALID_LINE_STYLES = new Set<LineStyleType>(['solid', 'dashed', 'dotted']);
const VALID_LINE_POINTS = new Set<LinePoint>(['', 'arrow', 'dot']);

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function positiveFinite(value: unknown, fallback: number): number {
  return finiteNumber(value) && value > 0 ? value : fallback;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeBackground(
  rawBackground: unknown,
  fallbackColor: string,
): SlideBackground {
  if (typeof rawBackground === 'string' && rawBackground.trim()) {
    return { type: 'solid', color: rawBackground.trim() };
  }
  const bg = asRecord(rawBackground);
  if (bg.type === 'image' && typeof bg.image === 'object' && bg.image !== null) {
    return bg as unknown as SlideBackground;
  }
  if (bg.type === 'gradient' && typeof bg.gradient === 'object' && bg.gradient !== null) {
    return bg as unknown as SlideBackground;
  }
  if (typeof bg.color === 'string' && bg.color.trim()) {
    return { type: 'solid', color: bg.color.trim() };
  }
  return { type: 'solid', color: fallbackColor };
}

function normalizeTheme(rawTheme: unknown): SlideTheme {
  const theme = asRecord(rawTheme);
  const themeColors = Array.isArray(theme.themeColors)
    ? theme.themeColors.filter((value): value is string => typeof value === 'string' && value.length > 0)
    : [];
  return {
    backgroundColor: typeof theme.backgroundColor === 'string' && theme.backgroundColor.trim()
      ? theme.backgroundColor.trim()
      : DEFAULT_THEME.backgroundColor,
    themeColors: themeColors.length > 0 ? themeColors : [...DEFAULT_THEME.themeColors],
    fontColor: typeof theme.fontColor === 'string' && theme.fontColor.trim()
      ? theme.fontColor.trim()
      : DEFAULT_THEME.fontColor,
    fontName: typeof theme.fontName === 'string' && theme.fontName.trim()
      ? theme.fontName.trim()
      : DEFAULT_THEME.fontName,
  };
}

function normalizeOutline(rawOutline: unknown): PPTElementOutline | undefined {
  const outline = asRecord(rawOutline);
  if (Object.keys(outline).length === 0) return undefined;
  const style = outline.style === 'dashed' || outline.style === 'dotted' ? outline.style : 'solid';
  return {
    style,
    ...(finiteNumber(outline.width) && outline.width >= 0 ? { width: outline.width } : {}),
    ...(typeof outline.color === 'string' && outline.color.trim() ? { color: outline.color.trim() } : {}),
  };
}

function fallbackShapePath(
  raw: Record<string, unknown>,
  width: number,
  height: number,
): { path: string; viewBox: [number, number]; left?: number; top?: number; width?: number; height?: number } {
  const shapeName = typeof raw.shape === 'string'
    ? raw.shape
    : typeof raw.shapeType === 'string'
      ? raw.shapeType
      : undefined;

  if (shapeName === 'polygon' && Array.isArray(raw.points)) {
    const points = raw.points.filter((point): point is number[] =>
      Array.isArray(point) && point.length >= 2 && finiteNumber(point[0]) && finiteNumber(point[1]));
    if (points.length >= 3) {
      const minX = Math.min(...points.map((point) => point[0]!));
      const minY = Math.min(...points.map((point) => point[1]!));
      const maxX = Math.max(...points.map((point) => point[0]!));
      const maxY = Math.max(...points.map((point) => point[1]!));
      const boxW = Math.max(1, maxX - minX);
      const boxH = Math.max(1, maxY - minY);
      const path = `${points.map((point, idx) => `${idx === 0 ? 'M' : 'L'} ${point[0]! - minX} ${point[1]! - minY}`).join(' ')} Z`;
      return { path, viewBox: [boxW, boxH], left: minX, top: minY, width: boxW, height: boxH };
    }
  }

  if (shapeName === 'circle') {
    const r = Math.min(width, height) / 2;
    return {
      path: `M ${width / 2} 0 A ${r} ${r} 0 1 1 ${width / 2 - 0.01} ${height} A ${r} ${r} 0 1 1 ${width / 2} 0 Z`,
      viewBox: [width, height],
    };
  }

  if (shapeName === 'ellipse' || shapeName === 'oval') {
    return {
      path: `M ${width / 2} 0 A ${width / 2} ${height / 2} 0 1 1 ${width / 2 - 0.01} ${height} A ${width / 2} ${height / 2} 0 1 1 ${width / 2} 0 Z`,
      viewBox: [width, height],
    };
  }

  if (shapeName === 'triangle') {
    return {
      path: `M ${width / 2} 0 L ${width} ${height} L 0 ${height} Z`,
      viewBox: [width, height],
    };
  }

  if (shapeName === 'roundedRect' || shapeName === 'rounded-rect') {
    const rx = Math.min(finiteNumber(raw.rx) && raw.rx > 0 ? raw.rx : 12, width / 2, height / 2);
    return {
      path: `M ${rx} 0 H ${width - rx} Q ${width} 0 ${width} ${rx} V ${height - rx} Q ${width} ${height} ${width - rx} ${height} H ${rx} Q 0 ${height} 0 ${height - rx} V ${rx} Q 0 0 ${rx} 0 Z`,
      viewBox: [width, height],
    };
  }

  return {
    path: `M 0 0 H ${width} V ${height} H 0 Z`,
    viewBox: [width, height],
  };
}

function normalizeTextContent(
  raw: Record<string, unknown>,
  sanitizeHtml?: (html: string) => string,
): { content: string; fontSizeHint: number } {
  const rawContent = typeof raw.content === 'string'
    ? raw.content
    : typeof raw.text === 'string'
      ? raw.text
      : '';
  const hasHtmlTag = /<[a-z][^>]*>/i.test(rawContent);
  const inlineFontSize = rawContent.match(/font-size:\s*(\d+(?:\.\d+)?)px/i)?.[1];
  const fontSize = finiteNumber(raw.fontSize) && raw.fontSize > 0
    ? raw.fontSize
    : inlineFontSize
      ? Number(inlineFontSize)
      : 16;

  const align = raw.textAlign === 'left' || raw.textAlign === 'center' || raw.textAlign === 'right' || raw.textAlign === 'justify'
    ? raw.textAlign
    : raw.align === 'left' || raw.align === 'center' || raw.align === 'right' || raw.align === 'justify'
      ? raw.align
      : undefined;

  let html = rawContent;
  if (!hasHtmlTag) {
    const styles: string[] = [];
    if (finiteNumber(raw.fontSize) && raw.fontSize > 0) styles.push(`font-size: ${raw.fontSize}px`);
    if (typeof raw.fontWeight === 'number' || (typeof raw.fontWeight === 'string' && raw.fontWeight.trim())) {
      styles.push(`font-weight: ${String(raw.fontWeight).trim()}`);
    }
    if (align) styles.push(`text-align: ${align}`);
    const body = escapeHtml(rawContent).replaceAll('\n', '<br/>');
    html = styles.length > 0 ? `<p style="${styles.join('; ')}">${body}</p>` : `<p>${body}</p>`;
  } else if (align && !/text-align\s*:/i.test(rawContent)) {
    const styles = [`text-align: ${align}`];
    if (finiteNumber(raw.fontSize) && raw.fontSize > 0 && !inlineFontSize) {
      styles.push(`font-size: ${raw.fontSize}px`);
    }
    html = `<div style="${styles.join('; ')}">${rawContent}</div>`;
  } else if (finiteNumber(raw.fontSize) && raw.fontSize > 0 && !inlineFontSize) {
    html = `<div style="font-size: ${raw.fontSize}px">${rawContent}</div>`;
  }

  return {
    content: sanitizeHtml ? sanitizeHtml(html) : html,
    fontSizeHint: fontSize,
  };
}

function normalizeLineHeight(rawLineHeight: unknown, fontSizeHint: number): number | undefined {
  if (!finiteNumber(rawLineHeight) || rawLineHeight <= 0) return undefined;
  // Legacy generators sometimes emit absolute pixel values (e.g. 26) instead of
  // unitless multipliers (0.9..3). Convert cleanly so BaseTextElement spacing stays accurate.
  return rawLineHeight > 4 ? Number((rawLineHeight / Math.max(8, fontSizeHint)).toFixed(3)) : rawLineHeight;
}

function normalizeTableElement(
  raw: Record<string, unknown>,
  id: string,
  left: number,
  top: number,
  width: number,
  height: number,
  rotate: number,
): PPTTableElement | null {
  const rawRows = Array.isArray(raw.data) ? raw.data : [];
  const rows = rawRows.filter((row): row is unknown[] => Array.isArray(row));
  if (rows.length === 0) return null;

  const colCount = Math.max(
    1,
    ...rows.map((row) => row.reduce<number>((sum, cell) => {
      const record = asRecord(cell);
      const colspan = finiteNumber(record.colspan) && record.colspan >= 1 ? Math.floor(record.colspan) : 1;
      return sum + colspan;
    }, 0)),
  );

  const rawColWidths = Array.isArray(raw.colWidths)
    ? raw.colWidths.filter((v): v is number => finiteNumber(v) && v > 0)
    : [];
  const colWidths = rawColWidths.length === colCount
    ? rawColWidths
    : Array.from({ length: colCount }, () => 1 / colCount);

  const data: TableCell[][] = rows.map((row, rowIndex) =>
    row.map((rawCell, cellIndex) => {
      if (typeof rawCell !== 'object' || rawCell === null || Array.isArray(rawCell)) {
        return {
          id: `${id}-r${rowIndex}-c${cellIndex}`,
          colspan: 1,
          rowspan: 1,
          text: String(rawCell ?? ''),
        };
      }
      const cell = rawCell as Record<string, unknown>;
      const styleObj = asRecord(cell.style);
      const hasStyle = Object.keys(styleObj).length > 0;
      const cellStyle = hasStyle ? {
        ...(typeof styleObj.bold === 'boolean' ? { bold: styleObj.bold } : {}),
        ...(typeof styleObj.em === 'boolean' ? { em: styleObj.em } : {}),
        ...(typeof styleObj.underline === 'boolean' ? { underline: styleObj.underline } : {}),
        ...(typeof styleObj.strikethrough === 'boolean' ? { strikethrough: styleObj.strikethrough } : {}),
        ...(typeof styleObj.color === 'string' ? { color: styleObj.color } : {}),
        ...(typeof styleObj.backcolor === 'string' ? { backcolor: styleObj.backcolor } : {}),
        ...(typeof styleObj.fontsize === 'string'
          ? { fontsize: styleObj.fontsize }
          : finiteNumber(styleObj.fontsize)
            ? { fontsize: `${styleObj.fontsize}px` }
            : {}),
        ...(typeof styleObj.fontname === 'string' ? { fontname: styleObj.fontname } : {}),
        ...(styleObj.align === 'left' || styleObj.align === 'center' || styleObj.align === 'right' || styleObj.align === 'justify'
          ? { align: styleObj.align as TextAlign }
          : {}),
      } : undefined;

      return {
        id: typeof cell.id === 'string' && cell.id ? cell.id : `${id}-r${rowIndex}-c${cellIndex}`,
        colspan: finiteNumber(cell.colspan) && cell.colspan >= 1 ? Math.floor(cell.colspan) : 1,
        rowspan: finiteNumber(cell.rowspan) && cell.rowspan >= 1 ? Math.floor(cell.rowspan) : 1,
        text: typeof cell.text === 'string' ? cell.text : String(cell.text ?? ''),
        ...(cellStyle && Object.keys(cellStyle).length > 0 ? { style: cellStyle } : {}),
        ...(typeof cell.padding === 'string' ? { padding: cell.padding } : {}),
        ...(cell.vAlign === 'top' || cell.vAlign === 'middle' || cell.vAlign === 'bottom'
          ? { vAlign: cell.vAlign }
          : {}),
        ...(typeof cell.borders === 'object' && cell.borders !== null ? { borders: cell.borders as TableCell['borders'] } : {}),
      };
    }),
  );

  const outline = normalizeOutline(raw.outline) ?? { width: 1, style: 'solid', color: '#d8d2c9' };
  return {
    type: 'table',
    id,
    left,
    top,
    width,
    height,
    rotate,
    outline,
    colWidths,
    cellMinHeight: positiveFinite(raw.cellMinHeight, 36),
    ...(Array.isArray(raw.rowHeights) ? { rowHeights: raw.rowHeights.filter(finiteNumber) } : {}),
    ...(typeof raw.theme === 'object' && raw.theme !== null ? { theme: raw.theme as PPTTableElement['theme'] } : {}),
    data,
  };
}

function normalizeElement(
  rawInput: unknown,
  index: number,
  slideId: string,
  theme: SlideTheme,
  options: NormalizeSlideCanvasOptions,
): PPTElement | null {
  const raw = asRecord(rawInput);
  const type = typeof raw.type === 'string' ? raw.type : '';
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `${slideId}-el-${index}`;
  const left = finiteNumber(raw.left) ? raw.left : finiteNumber(raw.x) ? raw.x : 0;
  const top = finiteNumber(raw.top) ? raw.top : finiteNumber(raw.y) ? raw.y : 0;
  const width = positiveFinite(raw.width, 40);
  const height = positiveFinite(raw.height, 30);
  const rotate = finiteNumber(raw.rotate) ? raw.rotate : 0;
  const opacity = finiteNumber(raw.opacity) && raw.opacity >= 0 && raw.opacity <= 1 ? raw.opacity : undefined;

  if (type === 'text') {
    const { content, fontSizeHint } = normalizeTextContent(raw, options.sanitizeHtml);
    const lineHeight = normalizeLineHeight(raw.lineHeight, fontSizeHint);
    const element: PPTTextElement = {
      type: 'text',
      id,
      left,
      top,
      width,
      height,
      rotate,
      content,
      defaultFontName: typeof raw.defaultFontName === 'string' && raw.defaultFontName.trim()
        ? raw.defaultFontName
        : theme.fontName,
      defaultColor: typeof raw.defaultColor === 'string' && raw.defaultColor.trim()
        ? raw.defaultColor
        : typeof raw.color === 'string' && raw.color.trim()
          ? raw.color
          : theme.fontColor,
      ...(typeof raw.fill === 'string' ? { fill: raw.fill } : {}),
      ...(normalizeOutline(raw.outline) ? { outline: normalizeOutline(raw.outline) } : {}),
      ...(lineHeight !== undefined ? { lineHeight } : {}),
      ...(finiteNumber(raw.wordSpace) ? { wordSpace: raw.wordSpace } : {}),
      ...(finiteNumber(raw.paragraphSpace) ? { paragraphSpace: raw.paragraphSpace } : {}),
      ...(opacity !== undefined ? { opacity } : {}),
      ...(typeof raw.vertical === 'boolean' ? { vertical: raw.vertical } : {}),
      ...(raw.vAlign === 'top' || raw.vAlign === 'middle' || raw.vAlign === 'bottom' ? { vAlign: raw.vAlign } : {}),
      ...(typeof raw.shadow === 'object' && raw.shadow !== null ? { shadow: raw.shadow as PPTTextElement['shadow'] } : {}),
    };
    return element;
  }

  if (type === 'shape') {
    let shapeLeft = left;
    let shapeTop = top;
    let shapeWidth = width;
    let shapeHeight = height;
    let path = typeof raw.path === 'string' ? raw.path : '';
    let viewBox: [number, number] = Array.isArray(raw.viewBox)
      && raw.viewBox.length === 2
      && finiteNumber(raw.viewBox[0]) && raw.viewBox[0] > 0
      && finiteNumber(raw.viewBox[1]) && raw.viewBox[1] > 0
      ? [raw.viewBox[0], raw.viewBox[1]]
      : [shapeWidth, shapeHeight];

    if (!path) {
      const derived = fallbackShapePath(raw, shapeWidth, shapeHeight);
      path = derived.path;
      viewBox = derived.viewBox;
      if (derived.left !== undefined) shapeLeft = derived.left;
      if (derived.top !== undefined) shapeTop = derived.top;
      if (derived.width !== undefined) shapeWidth = derived.width;
      if (derived.height !== undefined) shapeHeight = derived.height;
    }

    const rawText = asRecord(raw.text);
    const shapeText = typeof rawText.content === 'string'
      ? {
          content: options.sanitizeHtml ? options.sanitizeHtml(rawText.content) : rawText.content,
          defaultFontName: typeof rawText.defaultFontName === 'string' ? rawText.defaultFontName : theme.fontName,
          defaultColor: typeof rawText.defaultColor === 'string' ? rawText.defaultColor : theme.fontColor,
          align: (rawText.align === 'top' || rawText.align === 'bottom' ? rawText.align : 'middle') as 'top' | 'middle' | 'bottom',
          ...(finiteNumber(rawText.lineHeight) ? { lineHeight: normalizeLineHeight(rawText.lineHeight, 16) } : {}),
        }
      : undefined;

    const shape: PPTShapeElement = {
      type: 'shape',
      id,
      left: shapeLeft,
      top: shapeTop,
      width: shapeWidth,
      height: shapeHeight,
      rotate,
      viewBox,
      path,
      fixedRatio: typeof raw.fixedRatio === 'boolean' ? raw.fixedRatio : false,
      fill: typeof raw.fill === 'string' ? raw.fill : '#eef4fb',
      ...(normalizeOutline(raw.outline) ? { outline: normalizeOutline(raw.outline) } : {}),
      ...(opacity !== undefined ? { opacity } : {}),
      ...(typeof raw.flipH === 'boolean' ? { flipH: raw.flipH } : {}),
      ...(typeof raw.flipV === 'boolean' ? { flipV: raw.flipV } : {}),
      ...(typeof raw.gradient === 'object' && raw.gradient !== null ? { gradient: raw.gradient as PPTShapeElement['gradient'] } : {}),
      ...(typeof raw.pattern === 'string' ? { pattern: raw.pattern } : {}),
      ...(typeof raw.shadow === 'object' && raw.shadow !== null ? { shadow: raw.shadow as PPTShapeElement['shadow'] } : {}),
      ...(typeof raw.special === 'boolean' ? { special: raw.special } : {}),
      ...(shapeText ? { text: shapeText } : {}),
    };

    const limits = options.geometryMode === 'input' ? INPUT_PATH_LIMITS : RENDER_PATH_LIMITS;
    const validation = validateShapeGeometry(shape, limits);
    if (!validation.ok) {
      return shapeToTextFallback(shape);
    }
    return shape;
  }

  if (type === 'line') {
    const start: [number, number] = Array.isArray(raw.start) && raw.start.length === 2 && finiteNumber(raw.start[0]) && finiteNumber(raw.start[1])
      ? [raw.start[0], raw.start[1]]
      : [0, 0];
    const end: [number, number] = Array.isArray(raw.end) && raw.end.length === 2 && finiteNumber(raw.end[0]) && finiteNumber(raw.end[1])
      ? [raw.end[0], raw.end[1]]
      : [100, 0];
    const rawPoints = Array.isArray(raw.points) ? raw.points : ['', ''];
    const p0: LinePoint = VALID_LINE_POINTS.has(rawPoints[0] as LinePoint) ? (rawPoints[0] as LinePoint) : '';
    const p1: LinePoint = VALID_LINE_POINTS.has(rawPoints[1] as LinePoint) ? (rawPoints[1] as LinePoint) : '';
    const style: LineStyleType = VALID_LINE_STYLES.has(raw.style as LineStyleType)
      ? (raw.style as LineStyleType)
      : 'solid';

    const line: PPTLineElement = {
      type: 'line',
      id,
      left,
      top,
      width: positiveFinite(raw.width, 2),
      start,
      end,
      style,
      color: typeof raw.color === 'string' && raw.color.trim() ? raw.color : '#333333',
      points: [p0, p1],
      ...(Array.isArray(raw.broken) && raw.broken.length === 2 && finiteNumber(raw.broken[0]) && finiteNumber(raw.broken[1])
        ? { broken: [raw.broken[0], raw.broken[1]] as [number, number] }
        : {}),
      ...(Array.isArray(raw.broken2) && raw.broken2.length === 2 && finiteNumber(raw.broken2[0]) && finiteNumber(raw.broken2[1])
        ? { broken2: [raw.broken2[0], raw.broken2[1]] as [number, number] }
        : {}),
      ...(Array.isArray(raw.curve) && raw.curve.length === 2 && finiteNumber(raw.curve[0]) && finiteNumber(raw.curve[1])
        ? { curve: [raw.curve[0], raw.curve[1]] as [number, number] }
        : {}),
      ...(Array.isArray(raw.cubic) && raw.cubic.length === 2 ? { cubic: raw.cubic as PPTLineElement['cubic'] } : {}),
      ...(typeof raw.shadow === 'object' && raw.shadow !== null ? { shadow: raw.shadow as PPTLineElement['shadow'] } : {}),
    };
    return line;
  }

  if (type === 'image') {
    const src = typeof raw.src === 'string' ? raw.src : '';
    const mediaRef = typeof raw.mediaRef === 'string' ? raw.mediaRef : undefined;
    if (!src && !mediaRef) return null;
    const image: PPTImageElement = {
      type: 'image',
      id,
      left,
      top,
      width,
      height,
      rotate,
      src,
      fixedRatio: typeof raw.fixedRatio === 'boolean' ? raw.fixedRatio : true,
      ...(mediaRef ? { mediaRef } : {}),
      ...(typeof raw.flipH === 'boolean' ? { flipH: raw.flipH } : {}),
      ...(typeof raw.flipV === 'boolean' ? { flipV: raw.flipV } : {}),
      ...(finiteNumber(raw.radius) && raw.radius >= 0 ? { radius: raw.radius } : {}),
      ...(normalizeOutline(raw.outline) ? { outline: normalizeOutline(raw.outline) } : {}),
      ...(typeof raw.filters === 'object' && raw.filters !== null ? { filters: raw.filters as PPTImageElement['filters'] } : {}),
      ...(typeof raw.clip === 'object' && raw.clip !== null ? { clip: raw.clip as PPTImageElement['clip'] } : {}),
      ...(typeof raw.shadow === 'object' && raw.shadow !== null ? { shadow: raw.shadow as PPTImageElement['shadow'] } : {}),
      ...(typeof raw.colorMask === 'string' ? { colorMask: raw.colorMask } : {}),
    };
    return image;
  }

  if (type === 'video') {
    const video: PPTVideoElement = {
      type: 'video',
      id,
      left,
      top,
      width,
      height,
      rotate,
      ...(typeof raw.src === 'string' ? { src: raw.src } : {}),
      ...(typeof raw.mediaRef === 'string' ? { mediaRef: raw.mediaRef } : {}),
      ...(typeof raw.poster === 'string' ? { poster: raw.poster } : {}),
      autoplay: typeof raw.autoplay === 'boolean' ? raw.autoplay : false,
      ...(typeof raw.ext === 'string' ? { ext: raw.ext } : {}),
    };
    return video;
  }

  if (type === 'latex') {
    const latex = typeof raw.latex === 'string' ? raw.latex : '';
    let html = typeof raw.html === 'string' && raw.html.trim() ? raw.html : undefined;
    if (html && options.sanitizeHtml) {
      html = options.sanitizeHtml(html);
    } else if (!html && latex && options.renderLatexHtml) {
      html = options.renderLatexHtml(latex);
    }
    const element: PPTLatexElement = {
      type: 'latex',
      id,
      left,
      top,
      width,
      height,
      rotate,
      latex,
      ...(html ? { html } : {}),
      ...(typeof raw.path === 'string' ? { path: raw.path } : {}),
      ...(typeof raw.color === 'string' ? { color: raw.color } : {}),
      ...(finiteNumber(raw.strokeWidth) ? { strokeWidth: raw.strokeWidth } : {}),
      ...(Array.isArray(raw.viewBox) && raw.viewBox.length === 2 && finiteNumber(raw.viewBox[0]) && finiteNumber(raw.viewBox[1])
        ? { viewBox: [raw.viewBox[0], raw.viewBox[1]] as [number, number] }
        : {}),
      ...(typeof raw.fixedRatio === 'boolean' ? { fixedRatio: raw.fixedRatio } : {}),
      ...(raw.align === 'left' || raw.align === 'center' || raw.align === 'right' ? { align: raw.align } : {}),
    };
    return element;
  }

  if (type === 'table') {
    return normalizeTableElement(raw, id, left, top, width, height, rotate);
  }

  if (type === 'chart') {
    const rawData = asRecord(raw.data);
    const rawSeries = Array.isArray(rawData.series) ? rawData.series : [];
    const series = rawSeries
      .filter((row): row is unknown[] => Array.isArray(row))
      .map((row) => row.map((v) => (finiteNumber(v) ? v : 0)));
    if (series.length === 0) return null;
    const itemCount = Math.max(1, ...series.map((row) => row.length));
    const labels = Array.isArray(rawData.labels)
      ? rawData.labels.map(String)
      : Array.from({ length: itemCount }, (_, i) => String(i + 1));
    const legends = Array.isArray(rawData.legends)
      ? rawData.legends.map(String)
      : series.map((_, i) => `Series ${i + 1}`);
    const chartType: ChartType = VALID_CHART_TYPES.has(raw.chartType as ChartType)
      ? (raw.chartType as ChartType)
      : 'bar';
    const rawThemeColors = Array.isArray(raw.themeColors)
      ? raw.themeColors.filter((c): c is string => typeof c === 'string' && c.length > 0)
      : [];
    const element: PPTChartElement = {
      type: 'chart',
      id,
      left,
      top,
      width,
      height,
      rotate,
      chartType,
      data: { labels, legends, series },
      themeColors: rawThemeColors.length > 0 ? rawThemeColors : [...theme.themeColors],
      ...(typeof raw.fill === 'string' ? { fill: raw.fill } : {}),
      ...(typeof raw.textColor === 'string' ? { textColor: raw.textColor } : {}),
      ...(typeof raw.lineColor === 'string' ? { lineColor: raw.lineColor } : {}),
      ...(normalizeOutline(raw.outline) ? { outline: normalizeOutline(raw.outline) } : {}),
      ...(typeof raw.options === 'object' && raw.options !== null ? { options: raw.options as PPTChartElement['options'] } : {}),
    };
    return element;
  }

  if (type === 'code') {
    let lines: CodeLine[] = [];
    if (Array.isArray(raw.lines)) {
      lines = raw.lines.map((line, lineIndex) => {
        if (typeof line === 'string') return { id: `L${lineIndex + 1}`, content: line };
        const record = asRecord(line);
        return {
          id: typeof record.id === 'string' && record.id ? record.id : `L${lineIndex + 1}`,
          content: typeof record.content === 'string' ? record.content : String(record.content ?? ''),
        };
      });
    } else if (typeof raw.code === 'string') {
      const lineIds = Array.isArray(raw.lineIds) ? raw.lineIds : [];
      lines = raw.code.split('\n').map((content, lineIndex) => ({
        id: typeof lineIds[lineIndex] === 'string' && lineIds[lineIndex] ? lineIds[lineIndex] : `L${lineIndex + 1}`,
        content,
      }));
    }
    const element: PPTCodeElement = {
      type: 'code',
      id,
      left,
      top,
      width,
      height,
      rotate,
      language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : 'text',
      lines,
      ...(typeof raw.fileName === 'string' ? { fileName: raw.fileName } : {}),
      ...(typeof raw.showLineNumbers === 'boolean' ? { showLineNumbers: raw.showLineNumbers } : {}),
      ...(finiteNumber(raw.fontSize) && raw.fontSize > 0 ? { fontSize: raw.fontSize } : {}),
    };
    return element;
  }

  if (options.unsupportedElementText) {
    const typeLabel = type.trim() || 'unknown';
    const message = options.unsupportedElementText(typeLabel);
    const html = `<p style="font-size: 13px; text-align: center">${escapeHtml(message)}</p>`;
    const fallback: PPTTextElement = {
      type: 'text',
      id,
      left,
      top,
      width,
      height,
      rotate,
      content: options.sanitizeHtml ? options.sanitizeHtml(html) : html,
      defaultFontName: theme.fontName,
      defaultColor: '#6d655f',
      fill: 'rgba(241, 236, 229, 0.88)',
      outline: { style: 'dashed', width: 1, color: '#c4bbb2' },
      vAlign: 'middle',
      ...(opacity !== undefined ? { opacity } : {}),
    };
    return fallback;
  }

  return null;
}

/**
 * Normalize a Chalk/OpenMAIC canvas payload into a canonical `@openmaic/dsl` Slide
 * suitable for `@openmaic/renderer` (`<SlideCanvas>`).
 */
export function normalizeSlideCanvas(
  rawCanvas: unknown,
  options: NormalizeSlideCanvasOptions = {},
): Slide {
  const canvas = asRecord(rawCanvas);
  const id = typeof canvas.id === 'string' && canvas.id.trim()
    ? canvas.id.trim()
    : options.id ?? 'slide';
  const viewportSize = positiveFinite(canvas.viewportSize, 1000);
  const viewportRatio = positiveFinite(canvas.viewportRatio, 0.5625);
  const theme = normalizeTheme(canvas.theme);
  const background = normalizeBackground(canvas.background, theme.backgroundColor);
  const rawElements = Array.isArray(canvas.elements) ? canvas.elements : [];

  const elements: PPTElement[] = [];
  for (let index = 0; index < rawElements.length; index += 1) {
    const normalized = normalizeElement(rawElements[index], index, id, theme, options);
    if (normalized) elements.push(normalized);
  }

  return {
    id,
    viewportSize,
    viewportRatio,
    theme,
    background,
    elements,
  };
}

/**
 * Validate newly written canvas elements (agent tools / generation pipelines)
 * against `@openmaic/dsl` value bounds and `@openmaic/geometry` `INPUT_PATH_LIMITS`.
 */
export function validateCanvasElementsForWrite(
  elements: readonly unknown[],
): CanvasElementValidationIssue[] {
  const issues: CanvasElementValidationIssue[] = [];
  for (let index = 0; index < elements.length; index += 1) {
    const el = asRecord(elements[index]);
    const prefix = `elements[${index}]`;
    const type = typeof el.type === 'string' ? el.type : '';

    if (el.left !== undefined && !finiteNumber(el.left)) {
      issues.push({ path: `${prefix}.left`, message: 'left must be a finite number' });
    }
    if (el.top !== undefined && !finiteNumber(el.top)) {
      issues.push({ path: `${prefix}.top`, message: 'top must be a finite number' });
    }
    if (el.rotate !== undefined && !finiteNumber(el.rotate)) {
      issues.push({ path: `${prefix}.rotate`, message: 'rotate must be a finite number' });
    }
    if (el.opacity !== undefined && (!finiteNumber(el.opacity) || el.opacity < 0 || el.opacity > 1)) {
      issues.push({ path: `${prefix}.opacity`, message: 'opacity must be within [0, 1]' });
    }
    if (type === 'line') {
      if (el.width !== undefined && (!finiteNumber(el.width) || el.width <= 0)) {
        issues.push({ path: `${prefix}.width`, message: 'line stroke width must be a positive finite number' });
      }
    } else {
      if (el.width !== undefined && (!finiteNumber(el.width) || el.width < 0)) {
        issues.push({ path: `${prefix}.width`, message: 'width must be a non-negative finite number' });
      }
      if (el.height !== undefined && (!finiteNumber(el.height) || el.height < 0)) {
        issues.push({ path: `${prefix}.height`, message: 'height must be a non-negative finite number' });
      }
    }
    if (type === 'shape' && typeof el.path === 'string' && el.path.trim().length > 0) {
      const width = finiteNumber(el.width) ? el.width : 0;
      const height = finiteNumber(el.height) ? el.height : 0;
      const viewBox = Array.isArray(el.viewBox) && el.viewBox.length === 2
        ? [el.viewBox[0] as number, el.viewBox[1] as number] as [number, number]
        : [width, height] as [number, number];
      const geometry = validateShapeGeometry(
        { path: el.path, viewBox, width, height },
        INPUT_PATH_LIMITS,
      );
      if (!geometry.ok) {
        issues.push({
          path: `${prefix}.${geometry.error.field}`,
          message: geometry.error.message,
        });
      }
    }
  }
  return issues;
}

/**
 * Recover malformed generated shapes via `@openmaic/geometry`'s `shapeToTextFallback`
 * while keeping valid shapes untouched. Returns a fresh elements array.
 */
export function sanitizeGeneratedSlideElements(elements: readonly unknown[]): unknown[] {
  const sanitized: unknown[] = [];
  for (let index = 0; index < elements.length; index += 1) {
    const raw = elements[index];
    const el = asRecord(raw);
    if (el.type === 'shape' && typeof el.path === 'string' && el.path.trim().length > 0) {
      const width = finiteNumber(el.width) ? el.width : 0;
      const height = finiteNumber(el.height) ? el.height : 0;
      const viewBox = Array.isArray(el.viewBox) && el.viewBox.length === 2
        ? [el.viewBox[0] as number, el.viewBox[1] as number] as [number, number]
        : [width, height] as [number, number];
      const check = validateShapeGeometry({ path: el.path, viewBox, width, height }, INPUT_PATH_LIMITS);
      if (!check.ok) {
        const fallback = shapeToTextFallback({
          ...(el as unknown as PPTShapeElement),
          id: typeof el.id === 'string' && el.id ? el.id : `shape-${index}`,
          left: finiteNumber(el.left) ? el.left : 0,
          top: finiteNumber(el.top) ? el.top : 0,
          width,
          height,
          rotate: finiteNumber(el.rotate) ? el.rotate : 0,
          viewBox,
          path: el.path,
          fixedRatio: false,
          fill: typeof el.fill === 'string' ? el.fill : '#5b9bd5',
        });
        if (fallback) sanitized.push(fallback);
        continue;
      }
    }
    sanitized.push(raw);
  }
  return sanitized;
}

/**
 * Convert a Chalk Live Chalkboard `wb_draw_*` action into a canonical `@openmaic/dsl`
 * `PPTElement` so the whiteboard renders through `@openmaic/renderer`.
 */
export function liveChalkboardActionToElement(
  action: Action,
  options: {
    defaultTextColor?: string;
    sanitizeHtml?: (html: string) => string;
    renderLatexHtml?: (latex: string) => string;
  } = {},
): PPTElement | null {
  const id = typeof action.elementId === 'string' && action.elementId ? action.elementId : action.id;
  const defaultTextColor = options.defaultTextColor ?? '#2b2926';
  const theme: SlideTheme = { ...DEFAULT_THEME, fontColor: defaultTextColor };

  if (action.type === 'wb_draw_line') {
    const startX = finiteNumber(action.startX) ? action.startX : 0;
    const startY = finiteNumber(action.startY) ? action.startY : 0;
    const endX = finiteNumber(action.endX) ? action.endX : 100;
    const endY = finiteNumber(action.endY) ? action.endY : 0;
    const left = Math.min(startX, endX);
    const top = Math.min(startY, endY);
    const rawPoints = Array.isArray(action.points) ? action.points : ['', ''];
    const p0: LinePoint = VALID_LINE_POINTS.has(rawPoints[0] as LinePoint) ? (rawPoints[0] as LinePoint) : '';
    const p1: LinePoint = VALID_LINE_POINTS.has(rawPoints[1] as LinePoint) ? (rawPoints[1] as LinePoint) : '';
    return {
      type: 'line',
      id,
      left,
      top,
      width: positiveFinite(action.width, 3),
      start: [startX - left, startY - top],
      end: [endX - left, endY - top],
      style: action.style === 'dashed' ? 'dashed' : action.style === 'dotted' ? 'dotted' : 'solid',
      color: typeof action.color === 'string' && action.color ? action.color : defaultTextColor,
      points: [p0, p1],
    };
  }

  const x = finiteNumber(action.x) ? action.x : 40;
  const y = finiteNumber(action.y) ? action.y : 40;

  if (action.type === 'wb_draw_text') {
    const width = positiveFinite(action.width, 400);
    const height = positiveFinite(action.height, 100);
    const fontSize = finiteNumber(action.fontSize) ? action.fontSize : 20;
    return normalizeElement(
      {
        type: 'text',
        id,
        left: x,
        top: y,
        width,
        height,
        rotate: 0,
        content: typeof action.content === 'string' ? action.content : String(action.content ?? ''),
        fontSize,
        defaultColor: typeof action.color === 'string' && action.color ? action.color : defaultTextColor,
      },
      0,
      'whiteboard',
      theme,
      options,
    );
  }

  if (action.type === 'wb_draw_latex') {
    const width = positiveFinite(action.width, 400);
    const height = positiveFinite(action.height, 80);
    return normalizeElement(
      {
        type: 'latex',
        id,
        left: x,
        top: y,
        width,
        height,
        rotate: 0,
        latex: typeof action.latex === 'string' ? action.latex : '',
        color: typeof action.color === 'string' && action.color ? action.color : defaultTextColor,
        align: 'center',
      },
      0,
      'whiteboard',
      theme,
      options,
    );
  }

  if (action.type === 'wb_draw_shape') {
    const width = positiveFinite(action.width, 160);
    const height = positiveFinite(action.height, 100);
    const label = typeof action.label === 'string' && action.label.trim() ? action.label.trim() : undefined;
    return normalizeElement(
      {
        type: 'shape',
        id,
        left: x,
        top: y,
        width,
        height,
        rotate: 0,
        shape: typeof action.shape === 'string' ? action.shape : 'rectangle',
        fill: typeof action.fillColor === 'string' && action.fillColor ? action.fillColor : 'rgba(193, 95, 60, 0.14)',
        outline: {
          width: 2,
          style: 'solid',
          color: typeof action.color === 'string' && action.color ? action.color : '#c15f3c',
        },
        ...(label ? {
          text: {
            content: `<p style="text-align: center; font-size: 16px">${escapeHtml(label)}</p>`,
            defaultFontName: theme.fontName,
            defaultColor: defaultTextColor,
            align: 'middle',
          },
        } : {}),
      },
      0,
      'whiteboard',
      theme,
      options,
    );
  }

  if (action.type === 'wb_draw_table') {
    return normalizeElement(
      {
        type: 'table',
        id,
        left: x,
        top: y,
        width: positiveFinite(action.width, 420),
        height: positiveFinite(action.height, 180),
        rotate: 0,
        data: action.data,
        outline: action.outline ?? { width: 1, style: 'solid', color: '#cfc7bc' },
        ...(action.theme ? { theme: action.theme } : {}),
      },
      0,
      'whiteboard',
      theme,
      options,
    );
  }

  if (action.type === 'wb_draw_chart') {
    return normalizeElement(
      {
        type: 'chart',
        id,
        left: x,
        top: y,
        width: positiveFinite(action.width, 420),
        height: positiveFinite(action.height, 240),
        rotate: 0,
        chartType: action.chartType,
        data: action.data,
        themeColors: action.themeColors,
      },
      0,
      'whiteboard',
      theme,
      options,
    );
  }

  if (action.type === 'wb_draw_code') {
    return normalizeElement(
      {
        type: 'code',
        id,
        left: x,
        top: y,
        width: positiveFinite(action.width, 500),
        height: positiveFinite(action.height, 300),
        rotate: 0,
        language: action.language,
        code: action.code,
        lineIds: action.lineIds,
        fileName: action.fileName,
        showLineNumbers: true,
        fontSize: 14,
      },
      0,
      'whiteboard',
      theme,
      options,
    );
  }

  return null;
}
