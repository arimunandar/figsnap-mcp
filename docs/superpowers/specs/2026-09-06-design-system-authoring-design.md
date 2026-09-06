# Design-system authoring tools

Date: 2026-09-06
Status: approved design, not yet planned
Sub-project: 1 of 7 on the road to feature parity with `@vkhanhqui/figma-mcp-go`

## Why

figsnap-mcp can read a design system and consume it. `figma_list_library` reports
the components, styles and variables a file has; `figma_apply_style` and
`figma_bind_variable` point a layer at one. It cannot create any of it. A file
with no variable collection cannot be given one, a token cannot be added to a
collection that exists, and a frame cannot be promoted to a component.

That is the largest hole in our tool surface measured against
`@vkhanhqui/figma-mcp-go`, which ships 73 tools against our 39 and covers all of
this. The goal here is parity: closing the gap, not serving one workflow.

## Scope

Parity is roughly thirty tools across nine unrelated areas, which is too much for
one spec. It decomposes into seven sub-projects, each with its own spec, plan and
implementation cycle:

| # | Sub-project | New surface |
|---|---|---|
| **1** | **Design-system authoring** — this spec | `figma_variables`, `figma_styles`, `figma_component`, grown `figma_list_library` |
| 2 | Prototype reactions | `figma_reactions` (get / set / remove) |
| 3 | Page and canvas authoring | `figma_pages` gains add / delete / rename; sections |
| 4 | Node properties | rotation, blend mode, constraints, folded into existing setters |
| 5 | Bulk edits | find-and-replace text, batch rename |
| 6 | Export destinations | frames to PDF, tokens to JSON/CSS, PNG to disk |
| 7 | Reads and MCP prompts | annotations, fonts, viewport; a `prompts` capability |

This spec covers sub-project 1 only. The tool count goes from 39 to 42.

## Decisions

**Action-based tools, not one tool per verb.** The eleven variable and style
operations become two tools carrying an `action` argument, following
`figma_saved` (nine actions), `figma_pages` (two) and `figma_group` (two). A
model that has to choose between thirty near-identical tool names chooses worse
than one that reads a five-option enum, and `tools/list` stays cheap.

**One plugin command per tool, branching inside.** `figma_pages` and
`figma_group` each name a single command and branch on `action` inside their
case. `figma_saved` instead computes a command per action, which obliges
`test/contract.mjs` to carry a `PROBES` table enumerating every action so its
reachability check can resolve them. Nothing here needs that: `figma_saved` went
that way because `shared/shape.mjs` had already named those commands for the HTTP
relay, and the relay exposes only a generic `/tool` route, so these three tools
are reachable over HTTP for free either way. Three commands, three cases, no
`PROBES` maintenance.

**Variables get modes, literal values and aliases.** A variable may point at
another variable through an `aliasOf` argument. A two-layer token system is
exactly that: a primitive layer (`blue-500` is `#3B82F6`) and a semantic layer
(`button-bg` points at `blue-500`). It costs one optional field, and the package
we are matching does not appear to support it.

**No variable scopes or code syntax.** Figma lets a variable declare which
properties it may be bound to (`scopes`) and what it is called in each codebase
(`codeSyntax`). Both are useful and both are two more concepts on an already
wide schema. Past parity, so out.

**`update` generalises past paint.** Theirs renames and recolours paint styles
only. Ours renames any style type and recolours paint, because refusing to
rename a text style would be an arbitrary hole.

**Sections are not design-system material.** `create_section` organises a page,
so it belongs with page authoring in sub-project 3.

## Non-goals

- Variable `scopes` and `codeSyntax`.
- Importing variables from a token file on disk. These tools take values as
  arguments; reading `tokens.json` and calling them is the caller's job.
- Publishing a library. The Plugin API cannot publish, only author locally.
- Editing remote (published, from another file) styles and variables. Refused,
  not attempted — see Refusals.
- Sub-projects 2 through 7.

## Tool 1 — `figma_variables`

`mutates: true`. Command: `variables`.

| `action` | Arguments | Returns |
|---|---|---|
| `createCollection` | `name`, `initialMode?` | `{ collectionId, name, modes: [{ modeId, name }] }` |
| `addMode` | `collectionId`, `name` | `{ collectionId, modes }` |
| `create` | `collectionId`, `name`, `type` | `{ variableId, name, type, collection }` — `collection` is its name, matching the field `figma_list_library` already returns |
| `setValue` | `variableId`, `mode?`, `value` or `aliasOf` | `{ variableId, name, values: { <mode name>: <value> } }` |
| `delete` | `variableId` or `collectionId` | `{ deleted: { id, name, kind }, variablesRemoved? }` |

`type` is one of `COLOR`, `FLOAT`, `STRING`, `BOOLEAN`.

`mode` accepts a mode name or a `modeId`, the way `figma_pages` takes a page name
or a `pageId`. Omitted, it means the collection's default mode — the common case
of a single-mode collection, where making the caller look the mode up first
would be ceremony.

`value` is a hex string for `COLOR`, a number for `FLOAT`, a string for `STRING`,
a boolean for `BOOLEAN`. `aliasOf` is another variable's id, and is mutually
exclusive with `value`.

`delete` takes exactly one of `variableId` or `collectionId`. Deleting a
collection removes every variable inside it, so the tool description says so
plainly, in the manner of `figma_delete_node` ("say what you are deleting before
you do it"), and the return names how many went.

### Plugin API

- `createCollection` — `figma.variables.createVariableCollection(name)`. The new
  collection arrives with one mode already; `initialMode` renames it via
  `collection.renameMode(collection.modes[0].modeId, initialMode)` rather than
  adding a second.
- `addMode` — `collection.addMode(name)`.
- `create` — `figma.variables.createVariable(name, collection, type)`, where
  `collection` is the object from `figma.variables.getVariableCollectionByIdAsync(collectionId)`.
  The older signature taking a collection id string is deprecated; pass the object.
- `setValue` — `variable.setValueForMode(modeId, value)`. For `aliasOf`, the
  value is `figma.variables.createVariableAlias(target)`.
- `delete` — `variable.remove()` or `collection.remove()`.

A `COLOR` variable's value is RGBA, but the shared `parseColor` returns `{r,g,b}`
because a Figma paint carries its own `opacity` field. So a colour value is
`{ ...parseColor(hex), a: 1 }`. This is the one place the two representations
differ and it is easy to get wrong.

## Tool 2 — `figma_styles`

`mutates: true`. Command: `styles`.

| `action` | Arguments | Returns |
|---|---|---|
| `createPaint` | `name`, `color`, `opacity?` | `{ styleId, name, color }` |
| `createText` | `name`, `fontFamily`, `fontStyle`, `fontSize`, `lineHeight?`, `letterSpacing?` | `{ styleId, name, font }` |
| `createEffect` | `name`, `effects` | `{ styleId, name, effects }` |
| `createGrid` | `name`, `layoutGrids` | `{ styleId, name, layoutGrids }` |
| `update` | `styleId`, `name?`, `color?`, `opacity?` | `{ styleId, name, type }`, plus `color` when it was recoloured |
| `delete` | `styleId` | `{ deleted: { styleId, name, type } }` |

`effects` is the same argument `figma_set_effects` already declares. It is
extracted into a shared constant in `agent/lib/tools.mjs` and the plugin's
existing effect parser is reused unchanged, so one parser serves both callers and
a caller who can put a shadow on a layer already knows how to make an effect
style.

`createText` reuses the font arguments of `figma_set_text_style` and its font
handling: the font is loaded before anything is set, and a font this machine does
not have is refused rather than substituted.

`layoutGrids` is an array of `{ pattern, sectionSize?, gutterSize?, count?,
alignment?, offset?, color? }`, where `pattern` is `COLUMNS`, `ROWS` or `GRID`.

`update` changes only what is named. `color` and `opacity` apply to paint styles
only; naming them for a text, effect or grid style is refused rather than
ignored.

### Plugin API

`figma.createPaintStyle()`, `createTextStyle()`, `createEffectStyle()`,
`createGridStyle()`, then assign `name` and the payload (`paints`, `fontName` and
metrics, `effects`, `layoutGrids`). `update` and `delete` resolve the style with
`figma.getStyleByIdAsync(styleId)` and then assign or call `style.remove()`.

## Tool 3 — `figma_component`

`mutates: true`. Command: `component`.

| `action` | Arguments | Returns |
|---|---|---|
| `create` | `nodeId?` (a `FRAME`) | `{ componentId, name }` |
| `detach` | `nodeId?` (an `INSTANCE`) | `{ id, name, type: 'FRAME' }` |
| `swap` | `nodeId?` (an `INSTANCE`), `componentId` | `{ id, name, mainComponent: { id, name } }` |

`nodeId` is optional throughout and falls back to the canvas selection, which is
what the existing `nodeIdArgument` promises and what `resolveScene` already does.

### Plugin API

- `create` — `figma.createComponentFromNode(frame)`. **This replaces the frame**:
  the returned component is a new node and the frame's id is dead afterwards. The
  return therefore carries the new `componentId`, and the description says the
  old id is gone, because a caller holding it will otherwise use it next.
- `detach` — `instance.detachInstance()`, which returns the resulting frame.
- `swap` — `instance.swapComponent(component)`. The `componentId` must resolve to
  a `COMPONENT`; a `COMPONENT_SET` is refused naming what it is, since swapping
  to a variant set is not a thing Figma does.

## Growing `figma_list_library`

Not optional. Authoring needs ids that the current read shape does not carry: a
variable reports its collection by **name**, which cannot be passed to
`create`. Every change is additive, so existing callers are unaffected.

- A new `collections` section: `[{ id, name, modes: [{ modeId, name }],
  defaultModeId }]`.
- Variables gain `collectionId`, a `values` map of mode name to resolved value,
  and `aliasOf` when the value is a reference rather than a literal.
- `styles` gains `grid` alongside `paint`, `text` and `effect`, read with
  `figma.getLocalGridStylesAsync()`.
- The `only` argument accepts `collections`.

The existing `MAX_LIBRARY` cap of 200 and its `…Truncated` flags apply to
collections as they do to the rest.

`figma_list_library` stays `mutates: false`.

## Architecture

`src/code.ts` is 120 KB and about 3,100 lines. The implementations go in a new
`src/design-system.ts` — esbuild bundles `src/code.ts`, so a module costs
nothing — exporting three handlers plus the grown library reader.

The `case` labels stay inside `handleRequest` in `src/code.ts`. This is a hard
constraint, not a preference: `test/contract.mjs` finds the reachable commands by
regex-scanning that function in that file for `case '<lowercase_name>':`. Moving
a case out of it makes the command invisible to the contract test, which then
reports it as an unreachable tool. Dispatch stays; bodies move.

Argument validation splits along a clean line:

- **Shape errors in the daemon.** `agent/lib/tools.mjs` validates the `action`
  name and the arguments that action requires, throwing the way `savedCall` does
  (`Unknown action: x. Use one of: …`). A malformed call never costs a round trip
  through Figma.
- **Existence errors in the plugin.** No collection with that id, no such mode,
  wrong node type, a font this machine lacks — these can only be known where the
  document is.

## Constraints carried from the codebase

- **`documentAccess: "dynamic-page"`** in `manifest.json`. Every node, style and
  variable lookup must use the async variant: `getNodeByIdAsync`,
  `getStyleByIdAsync`, `getVariableByIdAsync`,
  `getLocalVariableCollectionsAsync`, `getLocalGridStylesAsync`. A synchronous
  lookup throws at runtime.
- **`afterMutation(structural)`** ends every write. `structural: true` re-sends
  the page tree, so `figma_component`'s `create` and `detach` pass it — they
  change what the canvas holds. Variable and style writes do not touch the tree
  and pass nothing.
- **`parseColor`** is the only hex parser. See the RGBA note under
  `figma_variables`.
- **`toHex`** produces the colour readbacks.
- All three tools are `mutates: true`, so the existing Edits gate refuses them
  until the designer turns writes on. `agent/lib/gate.mjs` needs no change.

## Refusals

The house style is to refuse rather than substitute, and to name what does exist
when refusing. Specifically:

- An unknown `action`, listing the valid ones.
- A `nodeId` whose node is the wrong type, naming the type it actually is.
- An unknown `mode`, listing the modes the collection has — the
  `figma_set_instance_properties` precedent.
- A font this machine does not have, rather than a silent substitution.
- A **remote** style or variable (published from another file) on `update`,
  `delete` or `setValue`. `getStyleByIdAsync` will return one happily and the
  assignment then fails obscurely; `style.remote === true` is the check.
- `value` and `aliasOf` given together.
- `color` or `opacity` on `update` for a style that has no paints.

One refusal is Figma's rather than ours and needs its own message: **more than
one variable mode requires a paid Figma plan.** `collection.addMode` throws on a
Starter file. Since the whole premise of this server is that it works on a free
plan without an API token, `addMode` catches that and says which limit was hit,
rather than surfacing a raw Plugin API error.

## Testing

`npm run typecheck && npm test` is the gate. Tests are written first.

- **`test/contract.mjs`** — the hard-coded `toolManifest().length === 39`
  assertion becomes 42. Its two-way check (every command a tool names is a case;
  every case is reachable from a tool) covers the wiring for free once the three
  commands are added on both sides.
- **`test/e2e-mcp.mjs`** — one case per action: the happy path and its readback,
  plus the refusals listed above. This is where the daemon-side shape validation
  is exercised, since it can be reached without Figma.
- **`test/e2e-plugin.mjs`** — the plugin handlers against the existing fake
  Figma, including the RGBA colour conversion, the mode-by-name lookup, and
  `createComponentFromNode` returning an id that differs from the frame's.

## Files

Touched:

- `agent/lib/tools.mjs` — three tool definitions, the extracted shared `effects`
  argument, the grown `only` enum, the action validators.
- `src/design-system.ts` — new. The three handlers and the library reader.
- `src/code.ts` — three `case` labels in `handleRequest`, plus `case 'list_library'`
  left in place while its body moves to the new module.
- `test/contract.mjs`, `test/e2e-mcp.mjs`, `test/e2e-plugin.mjs`.
- `README.md` — the tool table.

Not touched: `agent/lib/gate.mjs`, `agent/lib/http.mjs`, `shared/shape.mjs`,
`manifest.json`, `build.mjs`.

## Risks

1. **`createComponentFromNode` invalidates the frame's id.** A caller that keeps
   using the old id gets "no exportable node". Mitigated by returning the new id
   and saying so in the description; there is no way to avoid it in the API.
2. **Multiple modes are a paid feature.** See Refusals. It means the Light/Dark
   half of variable authoring simply does not work on a Starter file, which is
   worth stating in the README rather than discovering.
3. **Deleting a style leaves the layers that used it holding raw values.** Not
   reversible except by undo. The description warns; the tool does not scan for
   users first, because that is a full-page walk on every delete.
4. **`figma_list_library`'s output grows.** Additive, but a caller parsing it
   strictly will see new keys. The `MAX_LIBRARY` cap means a file with hundreds of
   variables was already returning a truncated answer, and per-mode values make
   each row bigger — worth watching that `only` remains the way to keep the
   answer small.
