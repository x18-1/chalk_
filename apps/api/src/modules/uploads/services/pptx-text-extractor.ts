import { fromBufferPromise } from 'yauzl';

const MAX_ENTRIES = 512;
const MAX_SLIDES = 200;
const MAX_XML_ENTRY_BYTES = 4 * 1_024 * 1_024;
const MAX_TOTAL_XML_BYTES = 32 * 1_024 * 1_024;

export class PptxExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PptxExtractionError';
  }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractMathText(ommlXml: string): string {
  const runs: string[] = [];
  const tokenPattern = /<(?:m|a):t(?:\s[^>]*)?>([\s\S]*?)<\/(?:m|a):t>/g;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(ommlXml)) !== null) {
    const value = decodeXmlEntities(match[1] ?? '').trim();
    if (value) runs.push(value);
  }
  return runs.join(' ').replace(/\s+/g, ' ').trim();
}

function extractParagraphText(paragraphXml: string): string {
  const fragments: string[] = [];
  const tokenPattern =
    /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<m:oMath(?:\s[^>]*)?>([\s\S]*?)<\/m:oMath>|<a:br\s*\/>/g;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(paragraphXml)) !== null) {
    if (match[1] !== undefined) {
      fragments.push(decodeXmlEntities(match[1]));
    } else if (match[2] !== undefined) {
      const math = extractMathText(match[2]);
      if (math) fragments.push(`$${math}$`);
    } else {
      fragments.push(' ');
    }
  }
  return fragments.join('').replace(/[ \t]+/g, ' ').trim();
}

function extractTableMarkdown(tableXml: string): string {
  const rows: string[][] = [];
  const rowPattern = /<a:tr(?:\s[^>]*)?>([\s\S]*?)<\/a:tr>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(tableXml)) !== null) {
    const cells: string[] = [];
    const cellPattern = /<a:tc(?:\s[^>]*)?>([\s\S]*?)<\/a:tc>/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(rowMatch[1] ?? '')) !== null) {
      const cellParagraphs: string[] = [];
      const pPattern = /<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g;
      let pMatch: RegExpExecArray | null;
      while ((pMatch = pPattern.exec(cellMatch[1] ?? '')) !== null) {
        const text = extractParagraphText(pMatch[1] ?? '');
        if (text) cellParagraphs.push(text);
      }
      cells.push(cellParagraphs.join(' ').replace(/\|/g, '\\|'));
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  const normalize = (row: string[]) =>
    Array.from({ length: colCount }, (_, idx) => row[idx] ?? '');
  const header = normalize(rows[0]!);
  const divider = Array.from({ length: colCount }, () => '---');
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${divider.join(' | ')} |`,
    ...rows.slice(1).map((row) => `| ${normalize(row).join(' | ')} |`),
  ];
  return lines.join('\n');
}

function extractSlideBody(slideXml: string): { paragraphs: string[]; tables: string[] } {
  const tables: string[] = [];
  const withoutTables = slideXml.replace(/<a:tbl(?:\s[^>]*)?>([\s\S]*?)<\/a:tbl>/g, (full) => {
    const md = extractTableMarkdown(full);
    if (md) tables.push(md);
    return '';
  });

  const paragraphs: string[] = [];
  const pPattern = /<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g;
  let match: RegExpExecArray | null;
  while ((match = pPattern.exec(withoutTables)) !== null) {
    const text = extractParagraphText(match[1] ?? '');
    if (text) paragraphs.push(text);
  }
  return { paragraphs, tables };
}

function parseRelationships(relsXml: string): Map<string, { type: string; target: string }> {
  const map = new Map<string, { type: string; target: string }>();
  const relPattern = /<Relationship\b([^>]+?)\/?>(?:<\/Relationship>)?/g;
  let match: RegExpExecArray | null;
  while ((match = relPattern.exec(relsXml)) !== null) {
    const attrs = match[1] ?? '';
    const id = attrs.match(/\bId="([^"]+)"/)?.[1];
    const type = attrs.match(/\bType="([^"]+)"/)?.[1] ?? '';
    const target = attrs.match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) {
      map.set(id, { type, target });
    }
  }
  return map;
}

function resolvePptPath(baseDir: string, target: string): string {
  const cleaned = target.replace(/^\/+/, '');
  if (target.startsWith('/')) return cleaned;
  const segments = [...baseDir.split('/').filter(Boolean), ...cleaned.split('/')];
  const resolved: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  return resolved.join('/');
}

async function readZipEntryBuffer(
  archive: Awaited<ReturnType<typeof fromBufferPromise>>,
  entry: Parameters<typeof archive.openReadStreamPromise>[0],
  limit: number,
): Promise<Buffer> {
  const stream = await archive.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.from(chunk);
    total += buf.byteLength;
    if (total > limit) {
      throw new PptxExtractionError('PPTX XML entry exceeds allowed size limit');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function naturalSlideNumber(path: string): number {
  const match = path.match(/slide(\d+)\.xml$/i);
  return match ? Number.parseInt(match[1]!, 10) : Number.MAX_SAFE_INTEGER;
}

export type ExtractedPptxSlide = {
  index: number;
  title: string;
  paragraphs: string[];
  tables: string[];
  notes: string[];
};

/**
 * Lightweight, server-safe local `.pptx` text/table/math/notes extractor.
 * Never imports browser-only `@openmaic/importer` or DOM shims.
 */
export async function extractPptxSlides(bytes: Uint8Array): Promise<ExtractedPptxSlide[]> {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let archive;
  try {
    archive = await fromBufferPromise(buffer, {
      decodeStrings: true,
      strictFileNames: true,
      validateEntrySizes: true,
    });
  } catch {
    throw new PptxExtractionError('Uploaded PPTX is not a valid ZIP archive');
  }

  if (archive.entryCount > MAX_ENTRIES) {
    throw new PptxExtractionError('PPTX archive contains too many entries');
  }

  const xmlEntries = new Map<string, string>();
  let totalXmlBytes = 0;
  for await (const entry of archive.eachEntry()) {
    if (entry.fileName.endsWith('/')) continue;
    const isRelevantXml =
      entry.fileName === 'ppt/presentation.xml' ||
      entry.fileName === 'ppt/_rels/presentation.xml.rels' ||
      /^ppt\/slides\/slide\d+\.xml$/i.test(entry.fileName) ||
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/i.test(entry.fileName) ||
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(entry.fileName);
    if (!isRelevantXml) continue;
    if (entry.isEncrypted() || !entry.canDecodeFileData()) {
      throw new PptxExtractionError('Encrypted PPTX archives are not supported');
    }
    totalXmlBytes += entry.uncompressedSize;
    if (entry.uncompressedSize > MAX_XML_ENTRY_BYTES || totalXmlBytes > MAX_TOTAL_XML_BYTES) {
      throw new PptxExtractionError('PPTX XML payload exceeds safety limits');
    }
    const content = await readZipEntryBuffer(archive, entry, MAX_XML_ENTRY_BYTES);
    xmlEntries.set(entry.fileName, content.toString('utf8'));
  }

  const orderedSlidePaths: string[] = [];
  const presentationXml = xmlEntries.get('ppt/presentation.xml');
  const presentationRelsXml = xmlEntries.get('ppt/_rels/presentation.xml.rels');
  if (presentationXml && presentationRelsXml) {
    const rels = parseRelationships(presentationRelsXml);
    const sldIdPattern = /<p:sldId\b[^>]*r:id="([^"]+)"[^>]*\/?>/g;
    let match: RegExpExecArray | null;
    while ((match = sldIdPattern.exec(presentationXml)) !== null) {
      const rel = rels.get(match[1]!);
      if (!rel) continue;
      const slidePath = resolvePptPath('ppt', rel.target);
      if (xmlEntries.has(slidePath) && !orderedSlidePaths.includes(slidePath)) {
        orderedSlidePaths.push(slidePath);
      }
    }
  }

  if (orderedSlidePaths.length === 0) {
    const fallbackSlides = [...xmlEntries.keys()]
      .filter((key) => /^ppt\/slides\/slide\d+\.xml$/i.test(key))
      .sort((a, b) => naturalSlideNumber(a) - naturalSlideNumber(b));
    orderedSlidePaths.push(...fallbackSlides);
  }

  if (orderedSlidePaths.length === 0) {
    throw new PptxExtractionError('No slides found in PPTX file');
  }
  if (orderedSlidePaths.length > MAX_SLIDES) {
    throw new PptxExtractionError(`PPTX exceeds maximum supported slide count (${MAX_SLIDES})`);
  }

  return orderedSlidePaths.map((slidePath, idx) => {
    const slideXml = xmlEntries.get(slidePath) ?? '';
    const { paragraphs, tables } = extractSlideBody(slideXml);
    const title = paragraphs[0] ?? `第 ${idx + 1} 页`;

    const slideFile = slidePath.split('/').pop()!;
    const relsPath = `ppt/slides/_rels/${slideFile}.rels`;
    const slideRelsXml = xmlEntries.get(relsPath);
    const notes: string[] = [];
    if (slideRelsXml) {
      const slideRels = parseRelationships(slideRelsXml);
      for (const rel of slideRels.values()) {
        if (rel.type.toLowerCase().includes('notesslide') || /notesSlide\d+\.xml$/i.test(rel.target)) {
          const notesPath = resolvePptPath('ppt/slides', rel.target);
          const notesXml = xmlEntries.get(notesPath);
          if (notesXml) {
            const parsedNotes = extractSlideBody(notesXml).paragraphs.filter(
              (line) => !/^\d+$/.test(line.trim()),
            );
            notes.push(...parsedNotes);
          }
        }
      }
    }

    return {
      index: idx + 1,
      title,
      paragraphs,
      tables,
      notes,
    };
  });
}

export async function extractPptxMarkdown(
  bytes: Uint8Array,
  filename?: string,
): Promise<string> {
  const slides = await extractPptxSlides(bytes);
  const heading = filename?.trim()
    ? filename.trim().replace(/\.pptx$/i, '')
    : 'PPTX 文档';
  const sections: string[] = [`# ${heading}（共 ${slides.length} 页）`];

  for (const slide of slides) {
    const lines: string[] = [`## 第 ${slide.index} 页：${slide.title}`];
    const bodyParagraphs = slide.paragraphs[0] === slide.title
      ? slide.paragraphs.slice(1)
      : slide.paragraphs;
    for (const p of bodyParagraphs) {
      lines.push(`- ${p}`);
    }
    for (const table of slide.tables) {
      lines.push('', table);
    }
    if (slide.notes.length > 0) {
      lines.push('', `> 讲稿备注：${slide.notes.join(' ')}`);
    }
    sections.push(lines.join('\n'));
  }

  return `${sections.join('\n\n')}\n`;
}
