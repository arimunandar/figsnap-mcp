# An iOS output, and the loop that proves it

Date: 2026-09-06
Status: approved design, measured against a real screen, not yet planned
Sub-projects: iOS-1 the spec output, iOS-2 the assets, iOS-3 the verify loop

## Why

figsnap-mcp emits HTML, React, CSS and `figmaCss`. An iOS developer reading
`figmaCss` gets a screen that is close and not the design, and cannot tell from
the output why. This spec exists because the gap was measured rather than
guessed: a UIKit reproduction of one real screen, built twice, diffed against
the Figma render at @3x.

## What was measured

Figma node `69:43261` — an article screen, 375×812, Inter throughout, a 2-line
bold headline, a bordered card with a 12pt radius, and a 16-line paragraph at
14pt on a 24pt line height. Reproduced in UIKit with `UIStackView`s mirroring
Figma's auto layout, run on iPhone 11 Pro (375×812pt, 1125×2436px @3x, an exact
match for the artboard), and compared by row-wise ink profiling of the text
column plus per-region pixel diffs.

| Metric | Figma | Naive from `figmaCss` | Corrected (all fixes, SF Pro) |
|---|---|---|---|
| Body line pitch | 24.0pt | **16.67pt** | **24.0pt** |
| Card top edge | 230.0pt | 216.67pt | **230.0pt** |
| Card bottom edge | 707.0pt | **553.0pt** | **707.0pt** |
| Card height | 477.7pt | 336.3pt (−30%) | **477.7pt** |
| Body first line centre | 301.17pt | 301.0pt † | 301.33pt |

† The naive build's first line lands in about the right place by coincidence:
the card above it sits 13.3pt too high, and its tighter leading puts the first
baseline back near Figma's. The second line is already 7.3pt out, and it
compounds from there — which is why a single-landmark check is not a check.

Differing pixels over the whole screen, at 12% fuzz:

| Build | Differing |
|---|---|
| Naive | 12.65% |
| + line height, FIXED height, baseline corrections | 10.12% |
| + icons extracted from Figma rather than SF Symbol lookalikes | 9.96% |
| + the design's own font bundled | **6.89%** |

And by region — this is the part that matters. Two builds, both with the layout
corrections applied, differing only in the font:

| Region | SF Pro, real icons (9.96%) | Inter bundled (6.89%) |
|---|---|---|
| Card top border | **0.00%** | **0.00%** |
| Card bottom border, no text | **0.00%** | **0.00%** |
| Card interior, no text | 1.02% | not re-measured |
| Headline | 14.90% | 7.91% |
| Body paragraph | 19.14% | 13.79% |
| Ringkasan row (text + icon) | 21.20% | not re-measured |

Geometry, borders, radii, gradients and colours reach zero. Everything left is
inside glyphs, and it decays slowly as fuzz rises (7.75% at 5%, 4.12% at 40%),
which makes it Figma's text engine against CoreText — a renderer difference no
tool output can remove.

## Root cause

`buildLayer` in `src/code.ts` stores `css: [string, string][]`, the output of
`node.getCSSAsync()` — Dev Mode CSS. Every renderer consumes those strings, and
`paddingOf` regexes numbers back out of them with `pixels()`. So the extraction's
source of truth is CSS, and the Figma properties UIKit needs are gone before any
renderer runs. A `swift` format written over today's `Layer` would inherit every
one of the losses above.

The fix is at the model, not the renderer.

## iOS-1 — the spec output

This is the sub-project the next implementation plan covers. iOS-2 and iOS-3
below are sketched to the depth needed to keep iOS-1 from painting them into a
corner, and each gets its own plan.

### Decisions

**Carry the Figma properties on `Layer` additively.** `buildLayer` gains a
second reader producing a typed `NodeSpec`, populated only when the caller asked
for the iOS output. `css` is untouched, so the four existing renderers and the
advertised byte-exact `figmaCss` carry no risk, and the walk's existing depth
caps, instance handling and SVG collapsing come for free.

Rejected: replacing `css` with a typed model and generating CSS from it. Purer,
and `src/figma-css.ts` proves it is possible, but it rewrites four working
renderers to buy nothing this task needs. Also rejected: a separate walk, which
duplicates the caps and the asset logic.

**A format and a thin tool.** `ios` joins `OUTPUTS`, so `figma_extract` gets
batch, `nodeIds`, `urls`, `saved` and folder-writing for free. A thin
`figma_ios_spec` tool wraps it with fixed options, because an agent doing iOS
work will not guess `formats:["ios"]`, and a tool description is where it will
actually read the rules. It names its own command, `ios_spec`, rather than a
computed one — that keeps `test/contract.mjs` free of another `PROBES` entry,
following `figma_pages` rather than `figma_saved`.

**No code generation.** A generator emitting `UIColor(...)` and `UIFont(...)`
fails the house lint rules, and a spec lets the caller apply its own tokens.

### The translations, as measured

These are the contents of the iOS output. Each row is a thing CSS cannot say.

| Figma property | What the spec emits | Evidence |
|---|---|---|
| `lineHeight` | `minimumLineHeight` = `maximumLineHeight` = the value in points | A plain `UILabel` uses the font's own line height — 16.67pt for 14pt SF Pro against Figma's 24pt. Over 16 lines that is 117pt of drift and a card 30% short. |
| `lineHeight`, again | `baselineOffset = (lineHeight − font.lineHeight) / 2`, computed **on device** | UIKit hangs all the extra leading above the baseline; Figma splits it. Measured in one configuration: an offset of 0 left **+4.0pt**, `/2` left **+0.17pt**. The `/4` that circulates widely closes roughly half — it measured +1.83pt in the hugging-layout build. |
| `height` on a text node | the height **and** `layoutSizingVertical`, so the caller can tell authored from measured | `height: 408px` on content needing 384pt is FIXED, not measured. A hugging label loses 24pt. Constraining the *label* is also wrong: UIKit centres glyphs in the slack and Figma leaves it at the bottom, which measured **+15.5pt**. The height belongs to the text's container with the label pinned to its top. |
| `letterSpacing` | `kern`, in points | Figma's PERCENT unit is a percent of font size. |
| `strokeAlign` | `borderWidth` plus both `layoutFrame` and `visualFrame` | UIKit's border is always inside. A CENTER stroke puts half the weight outside the bounds, OUTSIDE all of it. |
| shadow `blur`, `spread` | `shadowRadius` = blur ÷ 2, and `spread` reported separately | A non-zero spread needs a `shadowPath`; saying so beats a silently wrong shadow. |
| `cornerSmoothing` | `cornerCurve`, `.continuous` only when smoothing is non-zero | CSS cannot express it. Figma's default is circular — the naive answer is right here, and the spec must report the property rather than let anyone assume. |
| `layoutSizingHorizontal/Vertical` | HUG / FILL / FIXED per axis | Flattens to `flex-grow`, losing the intrinsic-size vs constrain-to-superview vs explicit distinction SnapKit is written in. |
| `constraints` | LEFT / RIGHT / CENTER / STRETCH / SCALE per axis | The constraint intent for a child outside auto layout. |
| `textAutoResize`, truncation | `numberOfLines`, `lineBreakMode` | Dropped by CSS entirely. |

**What the spec must not fabricate.** Figma cannot read iOS font metrics —
`font.lineHeight` exists only on device — so the output carries
`minimum/maximumLineHeight` (which it knows exactly) and names the baseline
formula with its inputs, rather than a number that would be wrong for every
font. Same for a font's PostScript name: reported as a guess, because the real
name depends on what the app bundles.

### Devices and scale

An artboard's width is points at @1x. The spec matches the root frame against
logical point widths × {1, 2, 3}, reports `scale`, the device guess and
`inferred: true`, and takes a `scale` override.

| Points | Devices |
|---|---|
| 375×812 | iPhone X / XS / 11 Pro |
| 360×780 | iPhone 12 mini / 13 mini |
| 390×844 | iPhone 12 / 13 / 14 |
| 393×852 | iPhone 14 Pro / 15 / 16 |
| 402×874 | iPhone 16 Pro |
| 375×667 | iPhone SE 2nd / 3rd |

This table is in the spec because getting it wrong cost real time during the
measurement: iPhone 13 mini looks like the 375×812 device and is 360×780, which
silently narrowed every text column and changed every line wrap.

### The token bridge

When a fill, stroke, text style or radius is bound to a Figma variable or shared
style, the spec reports **that name** alongside the literal value — so a caller
can map `color/surface/raised` onto its own token and needs no mapping file. It
degrades to a plain hex when the designer hard-coded the value, which is itself
worth seeing.

### Fonts

The spec reports the family and style verbatim, a suggested PostScript name
marked as a guess, and whether the family is one iOS ships. Design systems
routinely use Inter or Lato, neither of which is on iOS, and substituting SF Pro
changes glyph widths and therefore every line wrap. Bundling the real font took
the measured screen from 9.96% to 6.89%, and made the headline break where
Figma breaks it.

A caveat worth emitting: Inter's per-weight family names differ — `Inter`,
`Inter Medium`, `Inter SemiBold` — so a face must be addressed by PostScript
name. Asking by family and weight trait picks the wrong one.

## iOS-2 — assets

`figma_ios_assets`. Extraction already returns icons as real SVG with correct
paths and stroke widths; what is missing is any iOS-shaped output.

**Export at the frame box, not the glyph box.** Measured: the icons on that
screen are 20×20 glyphs inside 24×24 frames with 2pt of padding. Dropping it
renders every icon 20% oversized. The exporter wraps the glyph in a frame-sized
canvas offset by `(frame − glyph) / 2`.

**The format is chosen per node, from properties the plugin already reads:**

| Format | Condition |
|---|---|
| Vector PDF, template intent | `isVectorOnly` (already in `src/code.ts`) and a single flat colour |
| Vector PDF, original intent | vector-only, multi-colour |
| SVG | same conditions, when the target is iOS 13+ and a text-diffable asset is wanted |
| PNG @2x/@3x | any image fill, layer or background blur, non-normal blend mode, text baked into the artwork, or an SVG past the existing `MAX_SVG_BYTES` / `MAX_SVG_LAYERS` caps |
| @1x | only for macOS or legacy iPad — dead weight on iOS |

Output is a `.xcassets` directory with `Contents.json` per imageset, carrying
`preserves-vector-representation` and the rendering intent. This was done by
hand during the measurement and worked; the tool is that pipeline.

## iOS-3 — the verify loop

`figma_compare`: the Figma render, the simulator screenshot, and the pt delta
per region. It is a **local** tool — the diff needs both images in one place and
only the daemon has them.

That prerequisite is already shipped: `local: true` landed in `78faa57`, so
`runTool` answers local tools ahead of the Edits gate and the panel check, and
`test/contract.mjs` leaves them out of the command mapping. PNG decoding uses
Node's built-in `zlib.inflateSync` plus scanline un-filtering, so the dependency
allowlist stays intact.

It reports deltas and leaves causes to the caller. The method that worked during
the measurement, and what the tool should implement: row-wise ink profiling of a
text column gives line pitch and border positions in points, and checking that
non-text regions diff to ~0% first tells you whether to blame layout or type.

## Architecture

`src/code.ts` is 120 KB. Implementations go in `src/ios-spec.ts` — esbuild
bundles `src/code.ts`, so a module is free — but the `case` labels stay inside
`handleRequest` in `code.ts`, because `test/contract.mjs` regex-scans that
function in that file for reachable commands. Dispatch stays; bodies move.

Validation splits as it does for the design-system tools: argument shape in
`agent/lib/tools.mjs`, existence in the plugin.

## Constraints carried from the codebase

- **`documentAccess: "dynamic-page"`** — every node, style and variable lookup
  must use the async variant or it throws at runtime.
- **`parseColor` returns `{r,g,b}`** because a paint carries its own `opacity`.
- **`afterMutation(structural)`** is irrelevant here: the iOS output is read-only
  and `mutates: false`.
- **`MAX_LAYERS` 500** already bounds the walk the spec reader rides on.

## Testing

`npm run typecheck && npm test` is the gate; tests first.

- `test/contract.mjs` — the hard-coded tool count moves with each sub-project:
  40 today, 41 with `figma_ios_spec`, 42 with `figma_ios_assets`, 43 with
  `figma_compare`. That last one is local, so it also needs a `LOCAL` handler
  entry, which the existing checks already enforce.
- `test/e2e-mcp.mjs` — the spec output's shape, the scale inference including a
  750-wide artboard resolving to scale 2, and the refusals.
- `test/e2e-plugin.mjs` — the `NodeSpec` reader against the fake Figma:
  per-axis sizing, `strokeAlign` producing two frames, and a text node whose
  authored height exceeds its content.

## Files

Touched: `agent/lib/tools.mjs`, new `src/ios-spec.ts`, `src/code.ts` (`Layer`,
`buildLayer`, `case` labels), the three test files, `README.md`, and
`skills/figsnap/SKILL.md` — which already carries these rules and must not drift
from them.

Not touched: `agent/lib/gate.mjs`, `shared/shape.mjs`, `manifest.json`.

## Risks

1. **`NodeSpec` reading costs a second pass per layer.** Bounded by only
   populating it when the iOS output was asked for.
2. **The baseline formula is font-dependent.** `/2` is measured for SF Pro and
   Inter at these sizes. The spec emits the formula and its inputs, so a caller
   who measures a different font is not fighting a hard-coded number.
3. **The residual is a renderer difference.** 6.89% of pixels differ with
   identical geometry and identical wrapping. Nobody should read this spec as a
   promise of a zero-pixel diff; the promise is zero on geometry.
4. **`skills/figsnap/SKILL.md` states these rules already.** Two sources for one
   set of numbers. The skill is the caller-facing copy and this spec is the
   reasoning; if they disagree, the measurement in this document is the record.
