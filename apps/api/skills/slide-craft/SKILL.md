---
name: slide-craft
title: "页面设计"
description: The design law of a slide page — canvas geometry (1000 x 562.5), the text height table, the type scale, contrast pairs, spacing rhythm, and which element type carries which content. Load it before calling render_chalkboard for a non-trivial slide or when crafting detailed slide design briefs for generate_classroom_scene so pages stay crisp, balanced, and free of overlap.
version: "1.0.0"
source: openmaic-adapted
---

# The design law of a slide page

Every Chalkboard slide renders on a **1000 × 562.5** canvas. Following these exact geometry, typography, contrast, and spacing laws keeps every slide legible, structured, and free of overlapping text.

## The canvas you are designing inside

The canvas is **1000 × 562.5**. All elements respect a **50px margin**, so the live area is `left ∈ [50, 950]`, `top ∈ [50, 512.5]`, and an element's right edge (`left + width`) stays ≤ 950, its bottom edge ≤ 512.5.

Keep content locked to a clean alignment grid:

- Left-aligned content sits at `left = 60` or `left = 80`.
- Centered content uses `left = (1000 - width) / 2` — computed, never guessed.
- Right-aligned content uses `left = 1000 - width - 60`.

## Text is sized by table, not by eye

A text element has **10px padding on all four sides**, so its usable area is `(width - 20) × (height - 20)`, and heights come from one table (line-height 1.5, padding included):

| Font size | 1 line | 2 lines | 3 lines | 4 lines | 5 lines |
| --------- | ------ | ------- | ------- | ------- | ------- |
| 14px      | 43     | 64      | 85      | 106     | 127     |
| 16px      | 46     | 70      | 94      | 118     | 142     |
| 18px      | 49     | 76      | 103     | 130     | 157     |
| 20px      | 52     | 82      | 112     | 142     | 172     |
| 24px      | 58     | 94      | 130     | 166     | 202     |
| 28px      | 64     | 106     | 148     | 190     | 232     |
| 32px      | 70     | 118     | 166     | 214     | 262     |
| 36px      | 76     | 130     | 184     | 238     | 292     |

Sizing rules:

1. `characters_per_line = (width - 20) / font_size`. Keep the longest line at **≤ 75%** of that so text does not wrap into an unbudgeted row.
2. Count the lines your content needs — one per `<p>`, plus a wrap for any line over `characters_per_line` — then add ~0.8 of a line of slack and round up.
3. Look the height up against the **largest font size present in the content**.
4. Height is a container, not a clamp: overflowing text spills past the box. Fix order: **shorten the words → step to the next table row → widen the box**.

## The type scale

| Content     | Size    |
| ----------- | ------- |
| Main title  | 32–36px |
| Subtitle    | 24–28px |
| Key points  | 18–20px |
| Body        | 16–18px |
| Caption     | 14–16px |

Levels stay 2–4px apart and everything at one level uses one size. Size lives in the content HTML as inline `font-size` on `<p>`.

## What the renderer does with HTML

- **`<ul>` / `<ol>` render without markers.** Write bullets as one `<p>` per item with explicit markers (`<p style="font-size:18px;">• First point</p>`).
- **`<h1>`–`<h6>` have reset font size/weight.** Use inline `font-size` and `<strong>`.
- **Stacked `<p>` tags have no extra margin between them** — only line-height separates them.
- **Plain newlines collapse to spaces.** Multi-line content must use explicit `<p>` tags.
- Supported inline styles: `font-size`, `color`, `text-align`, `line-height`, `font-weight`, `font-family`. Supported tags: `<p>`, `<span>`, `<strong>`/`<b>`, `<em>`/`<i>`, `<u>`.

## Contrast is a pair, never a single color

Text legibility depends on its immediate backdrop (shape `fill`, text `fill`, or page background):

- Aim for **≥ 4.5:1** on body text and **≥ 3:1** on 24px+ titles.
- Pale tint fill + dark same-hue text always works: `#1e40af` on `#dbeafe`, `#166534` on `#dcfce7`, `#92400e` on `#fef3c7`, `#7c2d12` on `#ffedd5`.
- Never recolor only one half of a foreground/background pair.

## Text on a shape is one object

Derive a label's box directly from its backing shape:

```
text.width  = shape.width - 40            (20px padding each side)
text.height = a table value ≤ shape.height - 40
text.left   = shape.left + (shape.width  - text.width)  / 2
text.top    = shape.top  + (shape.height - text.height) / 2
```

## Rhythm, in exact numbers

- Parallel cards share identical `width`, `height`, `top`, and horizontal gap.
- Title → subtitle: 30–40px; title → body: 35–50px; paragraph blocks: 20–30px; multi-column gap: 40–60px; gap crossed by a connector arrow: **60–80px**.
- Nothing closer than 50px to a canvas edge.

## One kind of content, one kind of element

- **Any mathematics is a `latex` element** — never raw `\frac{a}{b}` inside a `text` or `table` cell.
- **Table cells are plain text.**
- **A `line` element's `width` is stroke thickness (2–4px)**, never length (`start`/`end` define length).
- **Depth is array order**: background shapes come BEFORE the text elements that sit on top of them.

## Hard rules

- **Nothing inside 50px of an edge, ever.**
- **Heights come from the table**, recomputed for the actual text length.
- **Cut words before growing boxes** — keep slides to concise keywords and short phrases (under ~20 words or ~30 Chinese characters per line); spoken prose belongs in narration actions, never dumped on the slide.

