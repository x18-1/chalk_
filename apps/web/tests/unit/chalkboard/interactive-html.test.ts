import { describe, expect, it } from 'vitest';
import { patchInteractiveHtml } from '../../../src/features/chalkboard/lib/interactive-html';

describe('patchInteractiveHtml hosted interactive library rewriting', () => {
  it('rewrites public CDN URLs and relative /vendor/interactive paths to the host origin', () => {
    const html = `<!DOCTYPE html><html><head>
      <link rel="stylesheet" href="/vendor/interactive/katex@0.16.38/dist/katex.min.css">
      <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.8/dist/chart.umd.min.js"></script>
    </head><body><canvas id="c"></canvas></body></html>`;

    const patched = patchInteractiveHtml(html, 'http://localhost:3002');
    expect(patched).toContain('http://localhost:3002/vendor/interactive/katex@0.16.38/dist/katex.min.css');
    expect(patched).toContain('http://localhost:3002/vendor/interactive/chart.js@4.4.8/dist/chart.umd.js');
    expect(patched).not.toContain('cdn.jsdelivr.net');
    expect(patched).toContain('data-chalkboard-iframe-patch');
  });
});
