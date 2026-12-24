export const SLIDE_DESIGN_DESCRIPTION =
  'Slide pages only: the designer brief for how this page looks, written the way a designer hands a layout to a production artist. Say (1) what the page must make obvious at a glance; (2) the visual style: background, palette with its roles (title, accent, panels, text), tone and density; (3) the layout: the regions with rough proportions (for example a title band across the top 15%, then a 60/40 split) and which piece of content sits in each region and in what form (table, numbered steps, cards, diagram, chart, formula). Refer to the content by role ("the comparison table", "the three steps"); do not restate it: the words on the page come from description and keyPoints, and this text is never written onto the page. Write a detailed, course-consistent design brief for every slide you generate; omit for interactive and quiz pages.';

export const CREATE_CLASSROOM_PROMPT = `Create a new multi-scene Chalkboard classroom owned by the learner and open it live on the right Chalkboard stage.

Use this tool when building a full lesson, structured course, or multi-page interactive classroom (instead of a single quick diagram via render_chalkboard).
Follow the stage-design skill sequence:
1. Call read_skill to load "stage-design" and at least one matching pedagogy skill (such as "lecture-style", "predict-observe-explain", "feynman-learning", "k12-core-literacy-planning", "deep-interactive", "zone-of-proximal-development", "understanding-by-design", "spiral-curriculum", or "workshop-style").
2. Choose the natural page count and mix (slide / interactive / quiz — never PBL) plus a unified course visual style. Call ask_user FIRST with the concise question, full structured plan in \`details\`, and 3–4 short \`options\` (marking the proposed plan \`recommended: true\`), unless the learner already gave an exact page structure or explicitly asked to skip confirmation.
3. Once confirmed, call create_classroom with the course title, a concise 1–2 sentence description, languageDirective, plannedScenes, and a domain-tailored classroom \`roster\` (1 teacher + 1–2 assistant/student personas).
4. Immediately follow up by calling generate_classroom_scene sequentially for order 1, 2, 3, ... so each page renders live on the right Chalkboard stage.`;

export const GENERATE_CLASSROOM_SCENE_PROMPT = `Generate or update one complete, playable scene (content + synchronized teacher narration and highlights) for an owned Chalkboard classroom and save it live to the right Chalkboard stage.

Call this sequentially (order 1, then 2, then 3, ...) right after create_classroom. Each completed call immediately persists a new versioned Classroom Artifact and updates the learner's right Chalkboard stage in real time.
Separate content and look:
- \`description\` and \`keyPoints\` carry learner-facing teaching intent and factual points only (never layout or narration rules).
- For \`slide\` pages, pass a rich \`design\` brief describing the unified course visual style and exact layout regions/proportions (rejected on non-slide pages).
- For \`interactive\` pages, pass \`widgetType\` (simulation | diagram | code | game | visualization3d) and a concrete \`widgetOutline\`.
- For \`quiz\` pages, pass \`quizConfig\`.
You can also call this with an existing page's \`order\` (and optional \`instruction\`) to refine or replace that page. Never request PBL.`;

export const START_CLASSROOM_GENERATION_PROMPT = `Start a draft visual outline review workflow on the right Chalkboard stage.

ONLY use this tool when the learner EXPLICITLY asks to use the side-panel visual outline editor before generating scenes. For normal lesson requests, follow stage-design: ask_user → create_classroom → generate_classroom_scene.`;

export const OPEN_CLASSROOM_PROMPT = `List or open an existing Chalkboard classroom owned by the current learner on the right Chalkboard stage.

- Call with classroomId when you already know the exact classroom ID to open.
- Call with query to search by title keyword; if exactly one classroom matches, it opens automatically on the right stage.
- Call with no arguments to list the learner's recent classrooms.`;
