---
name: stage-design
title: "课堂设计"
description: The baseline method for building ONE Chalkboard classroom — how the lesson plan is settled in conversation via ask_user, how a unified visual style and teacher roster are defined, how pages are generated sequentially with create_classroom and generate_classroom_scene, and what must be true before a classroom is called done. Load this before building any new multi-page classroom, whatever its subject; it is the floor that topic pedagogy skills build on.
version: "1.0.0"
source: openmaic-adapted
---

# Building one classroom

A Chalkboard classroom is one settled plan, one customized roster, one cohesive deck of playable pages (`slide`, `interactive`, `quiz` — never PBL). This is how a classroom is built here, whatever its subject.

A pedagogy skill (`lecture-style`, `deep-interactive`, `predict-observe-explain`, `feynman-learning`, `k12-core-literacy-planning`, `zone-of-proximal-development`, `understanding-by-design`, `spiral-curriculum`, `workshop-style`, `learning-to-learn`, `classroom-explanation`) shapes what the classroom contains — its structure, page count, page types, and teaching rhythm — and where one is active its instructions win on those questions. Read `stage-design` first, then the matching pedagogy skill.

For a single quick diagram, formula card, or one-off visual explanation (not a full lesson), use `render_chalkboard` instead of creating a full classroom.

## The build sequence

Build a NEW classroom in this exact order:

1. **Plan the classroom in conversation and settle it with `ask_user`.**
   - Decide the right page count and structure for the topic and pedagogy skill — never force a rigid page count. A quick concept drill may be 4–6 pages; a systematic masterclass (e.g., an entire dynasty or core theory) may be 8–12 pages.
   - Propose the page plan yourself — each page with its `order`, `title`, `type` (`slide` / `interactive` / `quiz`), and core teaching intent.
   - **Settle ONE unified visual design system for the whole course** in your plan: background tone, palette with a role for each color (title, accent, panels, muted caption, text), type scale, title band placement, and recurring layout grammar (cards, columns, rhythm). Keep this style fixed across every `slide` page and let only each page's layout vary with its content.
   - **Settle the plan with the learner through `ask_user` BEFORE calling `create_classroom`.**
     - Keep `question` to one short line (e.g., `"我给你排了一份 10 页的《明朝三百年》系统讲授课堂，按这个方案开始建吗？"`).
     - Put the full structured plan (classroom style, core storyline, and numbered page-by-page plan) inside `details` as clean Markdown.
     - Provide 3–4 short `options` (e.g., `就按这个建` marked `recommended: true`, `做成精简版`, `只讲重点一段`, `改成动手互动课` — plus free-text `other` is automatically offered by the UI).
     - **Skip `ask_user` ONLY** when the learner has already specified an exact page-by-page structure or explicitly told you to generate directly without confirmation.
     - After calling `ask_user`, **stop the turn immediately** without repeating the plan in prose or calling any further tools, and wait for the learner's reply as the next message.

2. **`create_classroom` with a customized `roster`.**
   - Once the learner confirms (or specifies edits), call `create_classroom` with:
     - `title`: clear, evocative course title;
     - `description`: concise 1–2 sentence summary of the learning goal (never a giant wall of text);
     - `languageDirective`: teaching language matching the learner (e.g., `"简体中文"`);
     - `plannedScenes`: every settled page's `{ order, title, type }`;
     - `roster`: 2–3 domain-fitted classroom agents — **exactly one `teacher`** plus 1–2 `assistant`/`student` personas tailored to the subject (2–3 concrete sentences each describing personality, speaking cadence, and pedagogical role in the course language; never leave generic placeholders when a domain persona fits better).
   - From here on, pass the returned `classroomId` to every `generate_classroom_scene` call.

3. **Build EACH settled page in ascending order (`order: 1`, `2`, `3`, ...), one page at a time.**
   - Call `generate_classroom_scene` sequentially, starting with Page 1 immediately so the learner sees Page 1 take shape on the right stage right away.
   - **Separate content and look on every `slide` page:**
     - `description` and `keyPoints` carry **only learner-facing teaching intent and factual points** (what the learner should grasp — never layout/CSS/narration instructions).
     - `design` (for `slide` pages ONLY — omit for `interactive` and `quiz`) carries the **designer brief** for how this specific slide looks:
       1. What the page must make obvious at a glance;
       2. The course's fixed visual style (background color, palette roles for title/accent/panels/text, tone and density);
       3. Exact layout regions with rough proportions (e.g., `"顶部标题带约 15%；正文左 58% 三段编号要点，右 38% 浅底卡片纵向时间轴，底部留一条核心结论横幅"`) and which content role sits in each region (cards, timeline, diagram, table, formula, chart).
   - For `interactive` pages, choose the best `widgetType` (`simulation` | `diagram` | `code` | `game` | `visualization3d`) and pass a focused, concrete `widgetOutline`.
   - For `quiz` pages, set `quizConfig` (`questionCount`, `difficulty`, `questionTypes`) matching the pedagogical check.

4. **When a page fails or needs revision.**
   - If one page fails, simplify its brief or `widgetOutline` and retry once on the same `order`; if it still fails, continue building the remaining pages and report the gap clearly at the end instead of abandoning the rest of the course.
   - When the learner later asks to refine a page or add a new page, call `generate_classroom_scene` with the target `classroomId` and `order` (and pass `instruction` describing the exact adjustment).

5. **Wrap up concisely.**
   - Once all settled pages are persisted, give a brief report of what was built (any gaps if a page could not be generated) and suggest one concrete next step for studying or interacting with the classroom.

