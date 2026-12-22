// How an event's overlay looks. Separate from the main overlay's theme: it
// starts out matching that one, until the streamer saves a design here.

import {
  blend,
  DEFAULT_FONTS,
  fontStack,
  hexToRgb,
  normalizeHex,
  PALETTES,
  paletteToOverlayColors,
  resolveOverlayColors,
  sanitizeFontFamily,
  type OverlayColors,
  type OverlayTheme,
} from './theme';

export const DESIGN_COLORS = ['background', 'text', 'title', 'border', 'barFill', 'barEmpty'] as const;
export type DesignColor = (typeof DESIGN_COLORS)[number];

/** Sliders: the lowest, highest and starting value of each. */
export const DESIGN_RANGES = {
  /** Background, percent. */
  opacity: { min: 0, max: 100, start: 100 },
  corners: { min: 0, max: 32, start: 0 },
  borderWidth: { min: 0, max: 8, start: 2 },
  barHeight: { min: 6, max: 40, start: 12 },
} as const;
export type DesignRange = keyof typeof DESIGN_RANGES;

export type SubathonDesign = {
  colors: Record<DesignColor, string>;
  fonts: Partial<Record<'display' | 'mono', string>>;
  shadow: boolean;
  /** Outlines the text in the background colour, for see-through cards. */
  outline: boolean;
  showTitle: boolean;
  showTotal: boolean;
} & Record<DesignRange, number>;

const fromOverlayColors = (c: OverlayColors): SubathonDesign['colors'] => ({
  background: c.cardBg,
  text: c.cardText,
  title: c.accent,
  border: c.border,
  barFill: c.accent,
  barEmpty: blend(c.cardBg, c.cardText, 0.08),
});

export const presetColors = (preset: string) => fromOverlayColors(paletteToOverlayColors(PALETTES[preset]));

/** What an event gets before a design is saved for it: its main overlay's look. */
export function defaultDesign(theme: OverlayTheme): SubathonDesign {
  return {
    colors: fromOverlayColors(resolveOverlayColors(theme)),
    fonts: theme.fonts,
    shadow: !theme.flat,
    outline: false,
    showTitle: true,
    showTotal: true,
    opacity: DESIGN_RANGES.opacity.start,
    corners: DESIGN_RANGES.corners.start,
    borderWidth: DESIGN_RANGES.borderWidth.start,
    barHeight: DESIGN_RANGES.barHeight.start,
  };
}

/** A design off the wire or out of the database. Anything missing or
 *  unusable takes the fallback's value. */
export function cleanDesign(raw: unknown, fallback: SubathonDesign): SubathonDesign {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const colors = (o.colors && typeof o.colors === 'object' ? o.colors : {}) as Record<string, unknown>;
  const fonts = (o.fonts && typeof o.fonts === 'object' ? o.fonts : {}) as Record<string, unknown>;
  const flag = (k: 'shadow' | 'outline' | 'showTitle' | 'showTotal') =>
    typeof o[k] === 'boolean' ? (o[k] as boolean) : fallback[k];
  const range = (k: DesignRange) => {
    const v = o[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback[k];
    return Math.round(Math.min(DESIGN_RANGES[k].max, Math.max(DESIGN_RANGES[k].min, v)));
  };
  const display = sanitizeFontFamily(fonts.display);
  const mono = sanitizeFontFamily(fonts.mono);
  return {
    colors: Object.fromEntries(
      DESIGN_COLORS.map((k) => [k, normalizeHex(colors[k]) ?? fallback.colors[k]]),
    ) as SubathonDesign['colors'],
    fonts: { ...(display ? { display } : {}), ...(mono ? { mono } : {}) },
    shadow: flag('shadow'),
    outline: flag('outline'),
    showTitle: flag('showTitle'),
    showTotal: flag('showTotal'),
    opacity: range('opacity'),
    corners: range('corners'),
    borderWidth: range('borderWidth'),
    barHeight: range('barHeight'),
  };
}

export const designFonts = (d: SubathonDesign): string[] => [
  d.fonts.display || DEFAULT_FONTS.display,
  d.fonts.mono || DEFAULT_FONTS.mono,
];

const OUTLINE_STEPS = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => [x, y])).filter(([x, y]) => x || y);

/** The card's own box and type, as inline styles. */
export function cardStyle(d: SubathonDesign): Record<string, string | undefined> {
  const { colors } = d;
  return {
    '--ov-font-display': fontStack(d.fonts.display || DEFAULT_FONTS.display, 'display'),
    '--ov-font-mono': fontStack(d.fonts.mono || DEFAULT_FONTS.mono, 'mono'),
    background: `rgba(${hexToRgb(colors.background).join(', ')}, ${d.opacity / 100})`,
    color: colors.text,
    border: `${d.borderWidth}px solid ${colors.border}`,
    borderRadius: `${d.corners}px`,
    // With nothing behind the text, the shadow would outline an empty box.
    boxShadow: d.shadow && d.opacity > 0 ? `4px 4px 0 ${colors.border}` : undefined,
    textShadow: d.outline
      ? OUTLINE_STEPS.map(([x, y]) => `${x * 1.5}px ${y * 1.5}px 0 ${colors.background}`).join(', ')
      : undefined,
  };
}

export const GOAL_IMAGE_PX = 64;

/** Widens the card so every goal has room for its label. */
export const cardMaxWidth = (goals: number) => Math.max(480, goals * 120);

/** The size to give the OBS source, with a little room to spare. */
export function overlaySize(
  d: SubathonDesign,
  goals: { image?: string }[],
  /** Per-channel lines shown. */
  lines: number,
): { width: number; height: number } {
  let height = 140 + 2 * (d.borderWidth - DESIGN_RANGES.borderWidth.start);
  if (!d.showTitle) height -= 21;
  if (!d.showTotal) height -= 64;
  if (lines > 0) height += 10 + lines * 26;
  // The bar, then a total and up to three lines of label.
  if (goals.length > 0) height += 78 + d.barHeight;
  if (goals.some((g) => g.image)) height += GOAL_IMAGE_PX + 6;
  return { width: cardMaxWidth(goals.length) + 20, height };
}
