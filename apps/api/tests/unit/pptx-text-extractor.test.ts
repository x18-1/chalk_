import { ZipFile } from 'yazl';
import { describe, expect, it } from 'vitest';

import {
  extractPptxMarkdown,
  extractPptxSlides,
  PptxExtractionError,
} from '../../src/modules/uploads/services/pptx-text-extractor';
import { createUploadedFileReaderFromAdapters } from '../../src/agent/tools/read/uploaded-file-reader';

async function buildPptxBuffer(entries: Record<string, string>): Promise<Buffer> {
  const zip = new ZipFile();
  for (const [path, content] of Object.entries(entries)) {
    zip.addBuffer(Buffer.from(content, 'utf8'), path);
  }
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

const samplePresentationEntries: Record<string, string> = {
  'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
    <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:sldIdLst>
        <p:sldId id="256" r:id="rId2"/>
        <p:sldId id="257" r:id="rId1"/>
      </p:sldIdLst>
    </p:presentation>`,
  'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
    </Relationships>`,
  'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <p:cSld><p:spTree>
        <p:sp><p:txBody>
          <a:p><a:r><a:t>勾股定理入门</a:t></a:r></a:p>
          <a:p><a:r><a:t>公式：</a:t></a:r><m:oMath><m:r><a:t>a^2 + b^2 = c^2</a:t></m:r></m:oMath></a:p>
        </p:txBody></p:sp>
      </p:spTree></p:cSld>
    </p:sld>`,
  'ppt/slides/_rels/slide1.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
    </Relationships>`,
  'ppt/notesSlides/notesSlide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
    <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree><p:sp><p:txBody>
        <a:p><a:r><a:t>先让学生量一量直角三角形的三条边。</a:t></a:r></a:p>
      </p:txBody></p:sp></p:spTree></p:cSld>
    </p:notes>`,
  'ppt/slides/slide2.xml': `<?xml version="1.0" encoding="UTF-8"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree>
        <p:sp><p:txBody><a:p><a:r><a:t>常见勾股数</a:t></a:r></a:p></p:txBody></p:sp>
        <a:tbl>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>a</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>b</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>c</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>3</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>4</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>5</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
        </a:tbl>
      </p:spTree></p:cSld>
    </p:sld>`,
};

describe('local server-side PPTX text extractor', () => {
  it('extracts ordered slides, OMML math, Markdown tables, and speaker notes without browser DOM', async () => {
    const pptxBuffer = await buildPptxBuffer(samplePresentationEntries);
    const slides = await extractPptxSlides(pptxBuffer);

    expect(slides).toHaveLength(2);
    expect(slides[0]).toMatchObject({
      index: 1,
      title: '勾股定理入门',
      notes: ['先让学生量一量直角三角形的三条边。'],
    });
    expect(slides[0]!.paragraphs[1]).toContain('$a^2 + b^2 = c^2$');
    expect(slides[1]!.tables[0]).toContain('| a | b | c |');
    expect(slides[1]!.tables[0]).toContain('| 3 | 4 | 5 |');

    const md = await extractPptxMarkdown(pptxBuffer, 'pythagorean.pptx');
    expect(md).toContain('# pythagorean（共 2 页）');
    expect(md).toContain('## 第 1 页：勾股定理入门');
    expect(md).toContain('> 讲稿备注：先让学生量一量直角三角形的三条边。');
    expect(md).toContain('| 3 | 4 | 5 |');
  });

  it('integrates with uploaded-file-reader so AI Tutor can paginate uploaded .pptx attachments', async () => {
    const pptxBuffer = await buildPptxBuffer(samplePresentationEntries);
    const reader = createUploadedFileReaderFromAdapters(
      {
        async getById() {
          return {
            conversationId: 'conv-1',
            status: 'ready',
            fileKey: 'user-1/conv-1/lesson.pptx',
            filename: 'lesson.pptx',
            contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          };
        },
      },
      {
        async inspect() {
          return { size: pptxBuffer.byteLength, etag: 'etag-1' };
        },
        async readRange(_key, start, maxBytes) {
          return pptxBuffer.subarray(start, start + maxBytes);
        },
      },
    );

    const firstChunk = await reader.read({
      context: { ownerId: 'user-1', sessionId: 'sess-1', conversationId: 'conv-1' },
      attachmentId: 'att-1',
      startByte: 0,
      maxBytes: 4_096,
    });

    expect(firstChunk.contentType).toBe('text/markdown; charset=utf-8');
    expect(Buffer.from(firstChunk.bytes).toString('utf8')).toContain('勾股定理入门');
    expect(Buffer.from(firstChunk.bytes).toString('utf8')).toContain('| 3 | 4 | 5 |');
  });

  it('rejects non-ZIP or invalid PPTX payloads cleanly', async () => {
    await expect(extractPptxSlides(Buffer.from('not a zip file'))).rejects.toBeInstanceOf(
      PptxExtractionError,
    );
  });
});
