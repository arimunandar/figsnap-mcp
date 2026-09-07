---
name: figsnap
description: Use when reading a Figma design through figsnap-mcp or implementing one as code — especially iOS/UIKit. Covers which tool to reach for, which UIKit component a node should become, the figmaCss→UIKit translations Dev Mode CSS loses, the places it contradicts the render outright, matching the artboard to a simulator, wrapping rows that outgrow their width, exporting icons and images, bundling the design's fonts, and measuring the result in points.
---

# Reading and implementing a Figma design with figsnap-mcp

## Reading a design cheaply

Walking the tree costs a round trip per level and returns every sibling. Prefer, in order:

1. `figma_get_selection` — when the request says "this" or names nothing.
2. `figma_resolve_url` — when given a Figma link.
3. `figma_find_nodes` — to locate something by type, name or the words in it. One call
   instead of a walk.
4. `figma_get_children` — one branch at a time, when you must walk.
5. `figma_ios_spec` — the node's own properties, in points, when the answer
   becomes code. Per-axis sizing, stroke alignment, corner smoothing, the text
   block, and every fill and stroke marked `painted`.
6. `figma_extract` — the numbers as Dev Mode CSS. Good for geometry; see the
   warning below before trusting it about paint.
7. `figma_export_png` — look at it. Do this before writing code; a description is not a design.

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

## Choosing the UIKit component

Decide this from the node before writing any numbers. `figma_get_children` gives
the type and the repeats; `figmaCss` gives the layout mode.

| What the node is | Use | Not |
|---|---|---|
| FRAME, auto layout, `flex-direction: column` | `UIStackView` vertical | a wrapping flow — the design means a stack |
| FRAME, auto layout, `flex-direction: row` | `UIStackView` horizontal; a stack-composed wrapping row where the content can outgrow the width | a frame-positioning flow layout |
| FRAME with absolutely positioned children (`left:`/`top:`), or children that overlap | frame-based subviews | a stack — it cannot express overlap |
| TEXT | `UILabel` | `UITextView`, unless the copy needs selection or links |
| TEXT that looks like a placeholder in a bordered box | `UITextField` | a `UILabel` that cannot be typed into |
| Node with an image fill, or vector-only | `UIImageView` from an exported asset | reconstructing the paths as views |
| Circle avatar (`border-radius` ≥ half the width) | `UIImageView`, `cornerRadius = width / 2` | a mask layer |
| Pill or chip containing icon + label, one of a set highlighted | `UIButton`/`UIControl` per chip, selection held in the view controller | `UISegmentedControl`, unless it actually looks like one |
| A single pill with icon + label | `UIButton` | a tap gesture on a `UIView`, which gets no highlight state for free |
| Thin full-width rectangle, 1–8pt tall | `UIView` with a height constraint | a stack separator, which you cannot colour per instance |
| Circle on a shadow, floating over content | `UIButton` outside the scroll view | a cell accessory |
| Content taller than the artboard | `UIScrollView` | a static screen — see below |

**Two rules do most of the work.**

*Repeats mean reuse.* If a subtree appears more than once — two feed cards with
the same structure — build it once and instantiate it, taking the differences as
parameters. If the real screen would show an unbounded number of them, it is a
`UITableView` or `UICollectionView` with one cell type, not hand-stacked views.
An `INSTANCE` node is Figma saying the same thing; `figma_component_properties`
gives the variants, which become that view's configuration.

*Scrolling is derivable, not a guess.* Add the content frame's `top` to its
height and compare with the artboard: a 664pt column at `top: 196` in an 812pt
frame is 860, so the screen scrolls by 48pt. Put the content in a
`UIScrollView`, keep the chrome and any floating button outside it, and screenshot
at `contentOffset` zero when comparing.

Match the appearance the design draws, not the semantics of the nearest system
control. A tab row drawn as rounded chips is chips; reaching for
`UISegmentedControl` because it is "a tab row" loses the design.

## The structure a screen has to be built in

A Figma file says nothing about component boundaries, and the default is wrong:
one view controller holding the whole screen renders correctly and is
unmaintainable. If the project states its own conventions — a knowledge base, a
CONTRIBUTING file, a linter config, or simply an existing screen to copy — read
them before writing Swift, because they settle what the design cannot.

Failing that, these are the ones that matter, and they are easy to get wrong:

- **A repeated card is a table row, not a stacked view.** Build the feed as a
  `UITableView`: the profile block, divider and tabs are its `tableHeaderView`,
  each card is a row, and the band Figma draws between cards is a section footer.
  A `UIScrollView` full of stacked views renders identically and is the wrong
  component.
- **Every reusable component is its own `UIView` subclass in its own file**, with
  a `configure(_:)` taking a separate `{Component}ViewData` **struct** — never
  nested in the view, and never a domain model.
- **Cells:** `static let reuseIdentifier`, all subviews built in `init`,
  `configure` only assigns values and toggles `isHidden`, `prepareForReuse()`
  clears state, and a cache check skips identical data.
- **Zero computation in `cellForRowAt`.** Every string, height and flag is
  computed before the cell is asked for it — in a presenter, a view model, or
  whatever the project calls that layer. Row heights come from the ViewData, and
  `estimatedRowHeight` is the average card height rather than the default 44.
- If the project sets line limits, they bite — 30 per function, 300 per type and
  400 per file is a common set. Composing a screen out of components satisfies
  them without trying; one view controller holding everything cannot.

Finish with whatever linter the project has, and clear its blocking findings.
On a freshly built screen that caught two things a screenshot cannot show: a raw
`UIColor.black` behind a shadow where the design system has a token for it, and
no accessibility identifier on the scene root, which is what UI tests wait on.

### Three UIStackView traps this structure walks into

**A required height constraint on a view that can be hidden.** A stack forces a
hidden arranged subview to zero size at required priority; a required height then
conflicts, and what compresses is *something else* — here a hidden 46pt row made
a sibling **title label collapse to nothing**, two cards away from the cause.
Give any hideable view a height at priority 999.

**Pinning a fixed-height cell's content on all four edges.** Pin top, leading and
trailing only. With the bottom pinned too, the stack squeezes its contents to
reach the row height and the damage looks like a text bug; unpinned, a mismatch
shows as a gap, which is diagnosable.

**Not deciding what yields.** When a card's content and its stated height are
equal to the point, something must absorb any error. Say which: text gets
`.required` compression resistance, and the authored fixed height gets 999. Left
unsaid, the stack picks — and it picks the text.

## figmaCss can contradict the render, not just omit

The table above is about information CSS *drops*. Worse happens: on one screen
`figmaCss` reported properties the render does not paint, and omitted ones it does.

- A card came back as `border: 1px solid #EDEEF0`. The render is pure white at
  that card's top **and** left edge — there is no border. The hairline visible
  just below it belonged to the divider underneath, which is what makes this easy
  to "confirm" wrongly.
- A row came back as `background: #FFFFFF` with no stroke. The render is a flat
  `#FBFBFF` with a ~1pt `#C9C1FF` border, edge samples peaking at `(202,194,255)`.

`figma_ios_spec` exists for this: it reports the node's own properties and marks
every fill and stroke `painted` or not, so a border that is never drawn cannot be
mistaken for one that is. Where it does not reach — a gradient's stops, a blend
mode, anything you want to confirm independently — **sample the PNG** rather than
trusting a declaration:

```python
from PIL import Image
render = Image.open("figma.png").convert("RGB")   # exported at scale 3
at = lambda xpt, ypt: render.getpixel((int(xpt*3), int(ypt*3)))
at(180, 349)   # is that reported border actually painted?
at(200, 557)   # what colour is this box really?
```

Sample two or three points inside a fill to tell flat from gradient, and sample
one pixel either side of an edge to tell a stroke from anti-aliasing.

## Getting bytes out of Figma

There is no tool that writes files. `figma_extract`'s `folder` argument is **not**
a filesystem path — it narrows `saved: true` to one folder of the designer's
curated set. To put an asset on disk, ask for the bytes and write them yourself.
`pngData` is off the MCP schema but the daemon's HTTP relay accepts it, which
also keeps a 400 kB base64 string out of the transcript:

```bash
curl -s -X POST http://127.0.0.1:3058/tool \
  -H 'content-type: application/json' \
  -H "x-figsnap-token: $(cat ~/.figsnap-mcp/agent-token)" \
  -d '{"name":"figma_extract","arguments":{"nodeId":"1:23","formats":["pngData"],"scale":3}}'
```

The header is `x-figsnap-token`, not `Authorization`.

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

Triggers that came up in practice, all PNG: a decorative background pattern of
sixty rotated rectangles over a gradient; the design's own mock status bar, whose
signal and battery glyphs are not worth rebuilding; a multi-colour brand mark
used at two fixed sizes.

**Namespace assets per screen.** Icon names repeat across screens at different
sizes — `chat-bubble-line` was 24pt on one and 17pt on another. One asset
catalogue with unprefixed names means the second screen silently resizes the
first one's icons. Prefix per screen and the collision cannot happen.

Also remember `@2x`/`@3x` slots in `Contents.json`. A lone PNG with no scale
declared is treated as `@1x` and renders at triple size.

## Naming the assets you export

Exports accumulate fast — three screens produced 33 imagesets here — and without
a convention you end up with three competing schemes, abbreviations only the
exporter understands, and no way to tell a vector glyph from a rastered chart.

**`<type>-<scope>-<subject>[-<size>]`**, kebab-case:

| Segment | Values | Notes |
|---|---|---|
| `type` | `icon`, `logo`, `img`, `bg` | `icon` is a single-colour vector glyph; `logo` a brand mark; `img` rastered artwork or a data snapshot; `bg` decoration |
| `scope` | the screen it was exported for | `profile`, `orderbook`, … Not a two-letter abbreviation: `pc-` and `ob-` are unreadable a week later |
| `subject` | the designer's own glyph name | `heart-line`, `share-box-line`, `verify-fill` — the `-line`/`-fill` pair is real information, keep it |
| `size` | points | **Only** when the same subject exists at more than one size within a scope |

So: `icon-profile-share-box-line-17` and `icon-profile-share-box-line-24`, but
plain `icon-orderbook-moon-line` because there is only one of it.

**Expand abbreviations.** `chev` → `arrow-down`, `fab-edit` → `compose`. Domain
jargon ages worst of all: whoever exported it knew what the term meant, and
nobody reading the catalogue months later will.

**Name for what the glyph is, not what the layer is called.** One icon was
`keyboard_arrow_up` in Figma and draws a right-pointing chevron. The designer's
vocabulary is worth keeping right up to the point where it is wrong.

**Watch for the same glyph exported several times.** Compare the path data, not
the file bytes — two exports of one glyph differ in bytes but have identical
`d` attributes:

```bash
python3 -c "import re,sys,hashlib
s=open(sys.argv[1]).read()
print(hashlib.sha256(''.join(re.findall(r'\sd="([^"]+)"',s)).encode()).hexdigest()[:10])" icon.svg
```

Here that found `arrow-left` at 24pt exported **three times** with identical
geometry and three different baked colours, and `share-box-line` twice. That is
a smell rather than a naming problem: exporting as a template asset and tinting
at the call site collapses all three into one. Until that is done, the names
should at least make the duplication visible.

**Verify a rename by diffing the screen.** Renaming must move zero pixels. It
touches three things that have to stay in step — the `.imageset` directory, the
files inside it, and the `filename` fields in its `Contents.json` — and a missed
one produces a silently blank image rather than a build error, so screenshot
before and after and check the difference is nil.

## Horizontal-first layout, and wrapping

**Prefer `UIStackView`, including for the rows that wrap.** A stack cannot wrap
by itself — `axis` picks one direction and a stack never breaks a line — but it
does not have to be replaced to get wrapping. Compose it: a **vertical**
`UIStackView` whose arranged subviews are **horizontal** `UIStackView`s, one per
row, with the line breaks recomputed when the available width changes.

```swift
final class WrapStackView: UIStackView {          // axis = .vertical
    private var flowedFor: CGFloat = -1           // width the rows were built for
    override func layoutSubviews() {
        if bounds.width > 0, abs(bounds.width - flowedFor) > 0.5 {
            reflow(width: bounds.width)           // rebuild the row stacks
        }
        super.layoutSubviews()
    }
}
```

Three things this gets right that a hand-rolled flow does not. Every child stays
inside Auto Layout, so the stack's own spacing, alignment and hugging still
apply. Measuring a child is just
`systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)`, which respects its
internal constraints. And there is no intrinsic size to fake: a flow that
positions children by frame must report an intrinsic **width**, or a nested one
is measured before it has bounds, collapses to zero, and piles every child at the
origin — that single omission produced four separate visible symptoms on one
screen (overlapping labels, a badge over a date, clipped counts in two places).

Guard the reflow on the width actually changing. Rebuilding the rows mutates the
hierarchy, and doing it on every layout pass loops. Detach the items from a row
before tearing the row down, or they go with it.

**Reserve the wrapping variant for rows that might overflow** — a handle beside a
badge, a stats row, a chip row, a set of counted actions. Everything else is a
plain `UIStackView`. On one screen that was five wrapping rows to six plain ones,
and swapping a frame-based flow for this composed one moved 0.001% of pixels: the
two are equivalent at the design's own width.

Check the design before assuming any of it. One screen had 45 row containers to
17 column and used `flex-wrap` **zero** times, so wrapping is a robustness choice
for its rows while the columns stay columns. Forcing a genuine vertical stack
horizontal breaks the match.

One tension to decide deliberately: a container pinned to the design's stated
height will *clip* a row that wraps. Fixed height is right for a pixel
comparison; hugging is right for a screen that must survive longer content. Pick
per container and say which you picked.

**Frames and stack helpers do not mix quietly.** A helper that sets
`translatesAutoresizingMaskIntoConstraints = false` — which every stack inside a
stack wants — silently discards any frame you then assign. The pieces Figma
positions absolutely still need frames, so set that property back to `true` for
those. The symptom is a whole subtree at the wrong offset with no constraint
warnings to explain it.

**Convert one container at a time, and measure after each.** Turning a screen
that already measured exact into stacks all at once took it from 4.23% to 29%
differing, with at least two interacting causes and no way to attribute either.
Reverting to the verified build and converting a single container reproduced
**0 pixels moved**, which is the only result that tells you the conversion was
faithful. Keep the verified build on disk to diff against; a bit-identical
screenshot is the pass condition, not "it still looks right".

Also note `UIStackView`'s `init(coder:)` is non-failable, unlike `UIView`'s, so
an override cannot be `init?`.

## Fonts

Read the family off `figmaCss` and check it is actually on the device. Design systems
routinely use Inter, Lato or similar, **none of which ship with iOS**. Substituting SF Pro
changes glyph widths and therefore every line wrap.

Bundle the real font, register it in `UIAppFonts`, and address faces by **PostScript name**
(`Inter-SemiBold`), because per-weight family names differ (`Inter`, `Inter Medium`,
`Inter SemiBold`) and asking by family + trait picks the wrong face. Make a missing font
assert rather than fall back — a silent fallback makes a mismatch look like a match.

Measured on one screen: correcting layout alone left 9.96% of pixels differing;
bundling the real font took it to 6.89%, with the remainder being
Figma-vs-CoreText glyph rasterisation. Check **every** family the screen uses —
one design used Inter for text and **Lato** for numerals, and leaving Lato
unbundled left that one row 16.2% different while its position was exact to
0.33pt. Make the fallback assert or log, so a substitution is visible.

The design's own status bar is often a mock inside the artboard. Hide the real
one (`prefersStatusBarHidden`) so those 40pt are yours to place, and export the
mock rather than rebuilding its glyphs.

## Verify, don't assume

Render the node with `figma_export_png`, screenshot the running app at the same
scale, and compare. Two measurements, in this order:

1. **Text-free regions first.** Margins, dividers, the gaps between elements, any
   flat band. These should reach **0.00%** differing. Until they do, the problem
   is layout and looking at glyphs is a distraction.
2. **Landmarks, in points.** Find rows that are almost entirely one known colour
   — a divider, a border, the bottom edge of a header image — and report their y
   in points. Row-wise ink profiling does the same for text line pitch. This is
   what turns "looks off" into "24.0 against 16.67".

Screenshot at `contentOffset` zero. A scroll view that has bounced by 9pt makes
every landmark wrong and nothing looks like the cause.

Two screens measured this way reached 0.00% on every structural edge, fill and
margin, with the entire remaining difference inside glyphs — Figma's text engine
against CoreText, which no code change removes. Expect a floor of a few percent
of pixels and judge the geometry, not the total.
