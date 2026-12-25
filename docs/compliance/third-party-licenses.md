# Third-Party Licenses & Open-Source Notices

Status: Active
Last Updated: 2026-12-24

This document records notable third-party open-source packages bundled or consumed by Chalk's web client and build pipeline, including copyleft / weak-copyleft compliance obligations.

## Classroom Export & PPTX Import Packages (`apps/web`)

| Package | Locked Version | License | Notes & Compliance Obligations |
| --- | --- | --- | --- |
| `@openmaic/exporter` | `0.1.2` | MIT | Client-side classroom exporter for editable `.pptx`, offline standalone `.html` / `.zip`, narration helpers, and `.chalk.zip` packaging. |
| `mathml2omml` (vendored inside `@openmaic/exporter/dist/vendor/mathml2omml.mjs`) | bundled in `@openmaic/exporter@0.1.2` | **LGPL-3.0-or-later** | Converts Temml MathML output into Office Math Markup Language (OMML) for editable PowerPoint formulas. **Compliance**: Retained as a distinct dynamically importable ESM vendor module (`#mathml2omml`) in the client distribution so users may inspect or replace the LGPL component; attribution and upstream source references are preserved in `@openmaic/exporter/LICENSE` and this notice. |
| `pptxgenjs` (vendored inside `@openmaic/exporter`) | bundled in `@openmaic/exporter@0.1.2` | MIT | PowerPoint OOXML slide generator used by `@openmaic/exporter/pptx`. |
| `temml` | `^0.13.1` (transitive via `@openmaic/exporter`) | MIT | LaTeX-to-MathML converter used before OMML conversion. |
| `@openmaic/importer` | `0.3.3` | MIT | Browser-only lazy-loaded `.pptx` parser converting PowerPoint decks into Chalkboard `Slide[]`. **Boundary**: Loaded exclusively inside client interaction handlers in `apps/web` and never imported into `apps/api` or Next.js SSR. |
| `pdfjs-dist` (transitive via `@openmaic/importer`) | `4.8.69` | Apache-2.0 | PDF/embedded vector helper used client-side by `@openmaic/importer`. Optional native `canvas` build scripts are disabled in `pnpm-workspace.yaml` (`canvas: false`). |
| `docx` | `9.4.1` | MIT | Browser-side OOXML `.docx` lecture notes generator. |
| `jszip` | `3.10.1` | MIT / GPL-3.0 (dual-licensed; used under MIT) | Client-side archive reader/writer for `.chalk.zip` packaging and `.pptx` verification. |

## Self-Maintained Fork Provenance

- `packages/chalkboard-dsl`, `packages/chalkboard-geometry`, `packages/chalkboard-renderer`, and `packages/chalkboard-generation` are Chalk-maintained packages adapted from OpenMAIC v1.7.0 (`THU-MAIC/OpenMAIC`, commit `9cb5e31d`, MIT / Apache-2.0 upstream).

