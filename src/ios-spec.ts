// The node's own properties, rather than Dev Mode CSS.
//
// `figmaCss` answers "what would this look like on the web", which is the wrong
// question twice over. It drops what an implementation needs — which side of the
// bounds a stroke sits on, whether a size was authored or measured, whether the
// corners are smoothed — and it describes paint that is not painted: a stroke
// switched off still comes back as `border: 1px solid …`, and an agent reading
// that draws a border the design does not have.
//
// So this reads `fills`, `strokes`, `strokeAlign`, `layoutSizing*`,
// `cornerSmoothing`, `constraints` and the text block directly, and says of
// every paint whether it is actually painted.

/** The walk is bounded the way extraction's is; a screen is hundreds of nodes. */
const MAX_SPEC_NODES = 500

/** iPhone logical widths, for reading the scale off the artboard. */
const DEVICE_WIDTHS: Record<number, string> = {
  320: 'iPhone SE (1st gen)',
  360: 'iPhone 12 mini / 13 mini',
  375: 'iPhone X / XS / 11 Pro / SE 2nd–3rd',
  390: 'iPhone 12 / 13 / 14',
  393: 'iPhone 14 Pro / 15 / 16',
  402: 'iPhone 16 Pro',
  430: 'iPhone 14 Pro Max / 15 Plus',
  440: 'iPhone 16 Pro Max',
}

type Painted = {
  type: string
  hex?: string
  opacity: number
  visible: boolean
  /** The whole point: `visible` and non-transparent, so it reaches the screen. */
  painted: boolean
  variable?: string
}

function channel(value: number): string {
  return Math.round(Math.max(0, Math.min(1, value)) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase()
}

function hexOf(color: RGB): string {
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`
}

const names = new Map<string, string>()

/** A bound variable's name, so a caller can map it to its own token. */
async function variableName(id: string): Promise<string | undefined> {
  if (names.has(id)) return names.get(id)
  try {
    const variable = await figma.variables.getVariableByIdAsync(id)
    if (variable) names.set(id, variable.name)
    return variable?.name
  } catch {
    return undefined
  }
}

async function paints(list: readonly Paint[] | typeof figma.mixed, bound: unknown): Promise<Painted[]> {
  if (list === figma.mixed || !Array.isArray(list)) return []
  const aliases = Array.isArray(bound) ? (bound as VariableAlias[]) : []
  const out: Painted[] = []
  for (const [index, paint] of list.entries()) {
    const opacity = paint.opacity === undefined ? 1 : paint.opacity
    const visible = paint.visible !== false
    out.push({
      type: paint.type,
      hex: paint.type === 'SOLID' ? hexOf((paint as SolidPaint).color) : undefined,
      opacity,
      visible,
      painted: visible && opacity > 0,
      variable: aliases[index]?.id ? await variableName(aliases[index].id) : undefined,
    })
  }
  return out
}

/** `HUG` | `FILL` | `FIXED` per axis — what CSS flattens into `flex-grow`. */
function sizing(node: SceneNode): { horizontal: string; vertical: string } {
  const any = node as SceneNode & { layoutSizingHorizontal?: string; layoutSizingVertical?: string }
  return {
    horizontal: any.layoutSizingHorizontal ?? 'FIXED',
    vertical: any.layoutSizingVertical ?? 'FIXED',
  }
}

function layoutOf(node: SceneNode): unknown {
  const frame = node as SceneNode & BaseFrameMixin
  if (!('layoutMode' in frame) || frame.layoutMode === 'NONE') return undefined
  return {
    mode: frame.layoutMode,
    itemSpacing: frame.itemSpacing,
    wrap: (frame as unknown as { layoutWrap?: string }).layoutWrap ?? 'NO_WRAP',
    padding: {
      top: frame.paddingTop,
      trailing: frame.paddingRight,
      bottom: frame.paddingBottom,
      leading: frame.paddingLeft,
    },
    primaryAxisAlignItems: frame.primaryAxisAlignItems,
    counterAxisAlignItems: frame.counterAxisAlignItems,
  }
}

/**
 * The stroke, with the two rectangles a UIKit border has to choose between.
 *
 * UIKit draws a border inside the bounds always. Figma's CENTER puts half the
 * weight outside and OUTSIDE puts all of it, so the node's visual size is not
 * its layout size — which is the 1pt-narrower bug in every naive port.
 */
async function strokeOf(node: SceneNode, scale: number): Promise<unknown> {
  if (!('strokes' in node)) return undefined
  const list = await paints(node.strokes, (node.boundVariables as { strokes?: unknown })?.strokes)
  if (list.length === 0) return undefined
  const weightRaw = typeof node.strokeWeight === 'number' ? node.strokeWeight : 0
  const weight = weightRaw / scale
  const align = (node as SceneNode & { strokeAlign?: string }).strokeAlign ?? 'INSIDE'
  const grow = align === 'CENTER' ? weight : align === 'OUTSIDE' ? weight * 2 : 0
  const width = node.width / scale
  const height = node.height / scale
  return {
    paints: list,
    painted: list.some((paint) => paint.painted) && weight > 0,
    weight,
    align,
    layoutFrame: { width, height },
    visualFrame: { width: width + grow, height: height + grow },
  }
}

function cornerOf(node: SceneNode, scale: number): unknown {
  if (!('cornerRadius' in node)) return undefined
  const corners = node as SceneNode & CornerMixin & RectangleCornerMixin
  const smoothing = (node as SceneNode & { cornerSmoothing?: number }).cornerSmoothing ?? 0
  if (corners.cornerRadius === figma.mixed) {
    return {
      topLeading: corners.topLeftRadius / scale,
      topTrailing: corners.topRightRadius / scale,
      bottomTrailing: corners.bottomRightRadius / scale,
      bottomLeading: corners.bottomLeftRadius / scale,
      smoothing,
    }
  }
  if (corners.cornerRadius === 0 && smoothing === 0) return undefined
  return { radius: corners.cornerRadius / scale, smoothing }
}

/** Effects, with the halving UIKit needs stated rather than left to be found. */
function effectsOf(node: SceneNode, scale: number): unknown[] {
  if (!('effects' in node) || !Array.isArray(node.effects)) return []
  return node.effects.map((effect) => {
    const shadow = effect as DropShadowEffect
    const base: Record<string, unknown> = { type: effect.type, visible: effect.visible !== false }
    if (typeof (effect as { radius?: number }).radius === 'number') {
      base.blur = (effect as { radius: number }).radius / scale
      // UIKit's shadowRadius is half the CSS/Figma blur.
      base.uikitShadowRadius = (effect as { radius: number }).radius / scale / 2
    }
    if (shadow.offset) base.offset = { x: shadow.offset.x / scale, y: shadow.offset.y / scale }
    if (typeof shadow.spread === 'number') base.spread = shadow.spread / scale
    if (shadow.color) {
      base.hex = hexOf(shadow.color as unknown as RGB)
      base.alpha = shadow.color.a
    }
    return base
  })
}

/** Everything about the type that a label has to be told. */
function textOf(node: SceneNode, scale: number): unknown {
  if (node.type !== 'TEXT') return undefined
  const text = node as TextNode & { textTruncation?: string; maxLines?: number | null }
  const lineHeight = text.lineHeight === figma.mixed ? undefined : text.lineHeight
  const letterSpacing = text.letterSpacing === figma.mixed ? undefined : text.letterSpacing
  const font = text.fontName === figma.mixed ? undefined : text.fontName
  return {
    characters: text.characters,
    family: font?.family,
    style: font?.style,
    // A guess on purpose: the real name depends on what the app bundles.
    postScriptNameGuess: font ? `${font.family.replace(/\s+/g, '')}-${font.style.replace(/\s+/g, '')}` : undefined,
    fontSize: text.fontSize === figma.mixed ? undefined : (text.fontSize as number) / scale,
    lineHeight: lineHeight === undefined
      ? undefined
      : { unit: lineHeight.unit, value: lineHeight.unit === 'AUTO' ? undefined : (lineHeight as { value: number }).value / (lineHeight.unit === 'PERCENT' ? 1 : scale) },
    letterSpacing: letterSpacing === undefined
      ? undefined
      : { unit: letterSpacing.unit, value: letterSpacing.unit === 'PERCENT' ? letterSpacing.value : letterSpacing.value / scale },
    align: text.textAlignHorizontal,
    verticalAlign: text.textAlignVertical,
    autoResize: text.textAutoResize,
    truncation: text.textTruncation,
    maxLines: text.maxLines ?? undefined,
    hasMissingFont: text.hasMissingFont,
  }
}

type SpecState = { count: number; truncated: boolean; scale: number }

async function specOf(node: SceneNode, state: SpecState): Promise<unknown> {
  state.count++
  const scale = state.scale
  const spec: Record<string, unknown> = {
    id: node.id,
    name: node.name,
    type: node.type,
    visible: node.visible,
    opacity: 'opacity' in node ? node.opacity : 1,
    frame: {
      x: node.x / scale,
      y: node.y / scale,
      width: node.width / scale,
      height: node.height / scale,
    },
    sizing: sizing(node),
    fills: 'fills' in node
      ? await paints(node.fills, (node.boundVariables as { fills?: unknown })?.fills)
      : [],
  }

  const layout = layoutOf(node)
  if (layout) spec.layout = layout
  if ('constraints' in node) spec.constraints = node.constraints
  const stroke = await strokeOf(node, scale)
  if (stroke) spec.stroke = stroke
  const corner = cornerOf(node, scale)
  if (corner) spec.corner = corner
  const effects = effectsOf(node, scale)
  if (effects.length > 0) spec.effects = effects
  const text = textOf(node, scale)
  if (text) spec.text = text

  if ('children' in node && node.children.length > 0) {
    const children: unknown[] = []
    for (const child of node.children) {
      if (state.count >= MAX_SPEC_NODES) {
        state.truncated = true
        break
      }
      if (!child.visible) continue
      children.push(await specOf(child, state))
    }
    if (children.length > 0) spec.children = children
  }
  return spec
}

/**
 * The scale the artboard was drawn at.
 *
 * A 375pt-wide design and a 750px-wide one are the same design; treating the
 * second as points is a silent doubling of every number. So the root width is
 * matched against the logical widths a phone actually has.
 */
function inferScale(width: number): { scale: number; device?: string; inferred: boolean } {
  for (const factor of [1, 2, 3]) {
    const logical = width / factor
    const device = DEVICE_WIDTHS[Math.round(logical)]
    if (device !== undefined) return { scale: factor, device, inferred: true }
  }
  return { scale: 1, inferred: false }
}

export async function buildIosSpec(node: SceneNode, requested?: unknown): Promise<unknown> {
  const asked = typeof requested === 'number' && requested > 0 ? requested : undefined
  const read = asked === undefined ? inferScale(node.width) : { scale: asked, inferred: false }
  const state: SpecState = { count: 0, truncated: false, scale: read.scale }
  const root = await specOf(node, state)
  return {
    scale: read.scale,
    device: 'device' in read ? read.device : undefined,
    scaleInferred: read.inferred,
    nodeCount: state.count,
    truncated: state.truncated,
    // Said out loud because it is the one number that silently doubles everything.
    units: 'points',
    root,
  }
}
