---
name: figsnap
description: Use when reading a Figma design through figsnap-mcp or implementing one as code — especially iOS/UIKit. Covers which tool to reach for, the figmaCss→UIKit translations Dev Mode CSS silently loses, matching the artboard to a simulator, exporting icons and images, and bundling the design's fonts.
---

# Reading and implementing a Figma design with figsnap-mcp

## Reading a design cheaply

Walking the tree costs a round trip per level and returns every sibling. Prefer, in order:

1. `figma_get_selection` — when the request says "this" or names nothing.
2. `figma_resolve_url` — when given a Figma link.
3. `figma_find_nodes` — to locate something by type, name or the words in it. One call
   instead of a walk.
4. `figma_get_children` — one branch at a time, when you must walk.
5. `figma_extract` — the numbers. `figmaCss` is the format to read geometry and type from.
6. `figma_export_png` — look at it. Do this before writing code; a description is not a design.

`figma_list_library` before "make it match our button": instantiating the real component
or binding the real variable survives a redesign where a copied hex does not.

## Match the artboard to the device first

An artboard's width is in points at @1x. Compare it against the device's **logical points**,
never its marketing name:

| Points | Devices |
|---|---|
| 375×812 | iPhone X / XS / 11 Pro — and `iPhone 13 mini` is **not** one of these |
| 360×780 | iPhone 12 mini / 13 mini |
| 390×844 | iPhone 12 / 13 / 14 |
| 393×852 | iPhone 14 Pro / 15 / 16 |
| 402×874 | iPhone 16 Pro |
| 375×667 | iPhone SE 2nd / 3rd gen |

Running a 375pt design on a 360pt device silently narrows every text column and changes
every line wrap. If the artboard is 750 or 1125 wide it was drawn at @2x/@3x — divide.

## figmaCss → UIKit: what CSS loses

`figmaCss` is Dev Mode CSS. These translations are measured against a Figma render at @3x,
not guessed. Getting them wrong is the usual reason a build "looks close but is off".

| CSS says | Do this in UIKit | Why |
|---|---|---|
| `line-height: 24px` | `NSParagraphStyle.minimumLineHeight = maximumLineHeight = 24` | A plain `UILabel` uses the font's own line height. SF Pro at 14pt gives 16.67pt, so 16 lines drift 117pt and the card ends 30% short. |
| `line-height` again | `.baselineOffset = (lineHeight - font.lineHeight) / 2` | UIKit hangs all the extra leading **above** the baseline; Figma splits it evenly. The widely-cited `/4` closes only half the gap — measured +4.0pt residual with `/4`, +0.17pt with `/2`. |
| `height: 408px` on a text node | Constrain the text's **container** to 408 and pin the label to its top | A height larger than the content is authored (`FIXED`), not measured. A hugging label loses it; constraining the *label* is also wrong, because UIKit centres glyphs in the slack while Figma leaves it at the bottom. |
| `letter-spacing: -0.3px` | `.kern`, in points | Figma's percent unit is a percent of font size. |
| `border: 1px solid` | `layer.borderWidth = 1` — but check `strokeAlign` | UIKit's border is always inside. A CENTER stroke puts half the weight outside the bounds, so the design is 1pt wider than your view; OUTSIDE, 2pt. |
| `box-shadow: 0 0 12px` | `shadowRadius = 6` | UIKit's radius is half the CSS blur. A non-zero spread needs a `shadowPath`. |
| `border-radius` | `cornerRadius`, plus `cornerCurve = .continuous` **only** if the node has corner smoothing | CSS cannot express Figma's smoothing. Default Figma is circular — do not add `.continuous` reflexively. |
| `flex-grow: 1` / `flex: none` | HUG → intrinsic size, FILL → constrain to superview, FIXED → explicit constraint | Figma's per-axis `layoutSizing` flattens into flex and the distinction is lost. |

With these applied, geometry matched the Figma render to **0.0pt** on borders and card
edges, and text line pitch to 0.0pt.

## Icons and images

`figma_extract` already returns icons as real SVG — clean paths, correct stroke width —
inlined in the `html` output. Two rules:

**Export at the frame box, not the glyph box.** A 20×20 glyph often sits in a 24×24 frame
with 2pt of padding. Drop the padding and the icon renders 20% oversized. Wrap the glyph
SVG in a frame-sized canvas offset by `(frame - glyph) / 2`.

**Choose the format from the node, not by habit:**

| Format | When |
|---|---|
| Vector PDF, template intent | vector-only node, one flat colour — the default for line icons; tint with `.alwaysTemplate` |
| Vector PDF, original intent | vector-only, multi-colour |
| SVG | same conditions, iOS 13+; git-diffable, younger support than PDF |
| PNG @2x/@3x | any image fill, layer or background blur, non-normal blend mode, text baked into the artwork, or an SVG too large to be sane |
| @1x | only for macOS or legacy iPad — dead weight on iOS |

## Fonts

Read the family off `figmaCss` and check it is actually on the device. Design systems
routinely use Inter, Lato or similar, **none of which ship with iOS**. Substituting SF Pro
changes glyph widths and therefore every line wrap.

Bundle the real font, register it in `UIAppFonts`, and address faces by **PostScript name**
(`Inter-SemiBold`), because per-weight family names differ (`Inter`, `Inter Medium`,
`Inter SemiBold`) and asking by family + trait picks the wrong face. Make a missing font
assert rather than fall back — a silent fallback makes a mismatch look like a match.

Measured on one screen: correcting layout alone left 9.96% of pixels differing; bundling the
real font took it to 6.89%, with the remainder being Figma-vs-CoreText glyph rasterisation.

## Verify, don't assume

Render the node with `figma_export_png`, screenshot the running app at the same scale, and
compare. Row-wise ink profiling of a text column gives line pitch and border positions in
points, which turns "looks off" into a number. Check that non-text regions diff to ~0%
before blaming anything else: if borders and backgrounds are exact, what is left is type.
