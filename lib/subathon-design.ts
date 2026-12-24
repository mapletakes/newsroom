// How an event's overlay looks. Separate from the main overlay's theme: it
// starts out matching that one, until the streamer saves a design here.

import { isImageRef } from './subathon-shared';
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

export const DESIGN_COLORS = ['background', 'text', 'title', 'border', 'barFill', 'barAccent', 'barEmpty'] as const;
export type DesignColor = (typeof DESIGN_COLORS)[number];

export const BAR_STYLES = ['plain', 'glow', 'flames', 'water', 'ice'] as const;
export type BarStyle = (typeof BAR_STYLES)[number];

export const LOGO_SIDES = ['left', 'right'] as const;
export type LogoSide = (typeof LOGO_SIDES)[number];

/** Sliders: the lowest, highest and starting value of each. */
export const DESIGN_RANGES = {
  /** Background, percent. */
  opacity: { min: 0, max: 100, start: 100 },
  corners: { min: 0, max: 32, start: 0 },
  borderWidth: { min: 0, max: 8, start: 2 },
  barHeight: { min: 6, max: 40, start: 12 },
  /** The animated bars' strength and speed, percent. */
  barIntensity: { min: 10, max: 100, start: 60 },
  barSpeed: { min: 20, max: 200, start: 100 },
} as const;
export type DesignRange = keyof typeof DESIGN_RANGES;

export type SubathonDesign = {
  colors: Record<DesignColor, string>;
  fonts: Partial<Record<'display' | 'mono', string>>;
  barStyle: BarStyle;
  shadow: boolean;
  /** Outlines the text in the background colour, for see-through cards. */
  outline: boolean;
  showTitle: boolean;
  showTotal: boolean;
  /** Beside everything else. A saved picture's id or, on its way to the
   *  server, a PNG data URL. */
  logo?: string;
  logoSide: LogoSide;
} & Record<DesignRange, number>;

const fromOverlayColors = (c: OverlayColors): SubathonDesign['colors'] => ({
  background: c.cardBg,
  text: c.cardText,
  title: c.accent,
  border: c.border,
  barFill: c.accent,
  barAccent: blend(c.accent, '#ffffff', 0.5),
  barEmpty: blend(c.cardBg, c.cardText, 0.08),
});

/** What an event gets before a design is saved for it: its main overlay's look. */
export function defaultDesign(theme: OverlayTheme): SubathonDesign {
  return {
    colors: fromOverlayColors(resolveOverlayColors(theme)),
    fonts: theme.fonts,
    barStyle: 'plain',
    shadow: !theme.flat,
    outline: false,
    showTitle: true,
    showTotal: true,
    logoSide: 'left',
    opacity: DESIGN_RANGES.opacity.start,
    corners: DESIGN_RANGES.corners.start,
    borderWidth: DESIGN_RANGES.borderWidth.start,
    barHeight: DESIGN_RANGES.barHeight.start,
    barIntensity: DESIGN_RANGES.barIntensity.start,
    barSpeed: DESIGN_RANGES.barSpeed.start,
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
  const logo = typeof o.logo === 'string' && isImageRef(o.logo) ? o.logo : undefined;
  return {
    colors: Object.fromEntries(
      DESIGN_COLORS.map((k) => [k, normalizeHex(colors[k]) ?? fallback.colors[k]]),
    ) as SubathonDesign['colors'],
    // A font missing from a saved set means the usual one, not the fallback's.
    fonts: o.fonts ? { ...(display ? { display } : {}), ...(mono ? { mono } : {}) } : fallback.fonts,
    barStyle: BAR_STYLES.find((s) => s === o.barStyle) ?? fallback.barStyle,
    shadow: flag('shadow'),
    outline: flag('outline'),
    showTitle: flag('showTitle'),
    showTotal: flag('showTotal'),
    ...(logo ? { logo } : {}),
    logoSide: LOGO_SIDES.find((s) => s === o.logoSide) ?? fallback.logoSide,
    opacity: range('opacity'),
    corners: range('corners'),
    borderWidth: range('borderWidth'),
    barHeight: range('barHeight'),
    barIntensity: range('barIntensity'),
    barSpeed: range('barSpeed'),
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

/** Colors that make each of these look like what it is. */
const STYLE_COLORS: Partial<Record<BarStyle, { barFill: string; barAccent: string }>> = {
  flames: { barFill: '#e8431a', barAccent: '#ffd34d' },
  water: { barFill: '#1f7fd6', barAccent: '#c4edff' },
  ice: { barFill: '#74c0ea', barAccent: '#f4fcff' },
};
/** Thinner than this, the moving detail doesn't show. */
const STYLE_MIN_HEIGHT = 22;

/** Switches bar style, with starting colors and thickness that suit it. Going
 *  back to a plain or glowing bar also goes back to `normal`'s bar colors. */
export function withBarStyle(d: SubathonDesign, barStyle: BarStyle, normal: SubathonDesign): SubathonDesign {
  if (barStyle === d.barStyle) return d;
  const own = STYLE_COLORS[barStyle];
  const { barFill, barAccent } = own ?? (STYLE_COLORS[d.barStyle] ? normal : d).colors;
  return {
    ...d,
    barStyle,
    barHeight: own ? Math.max(d.barHeight, STYLE_MIN_HEIGHT) : d.barHeight,
    colors: { ...d.colors, barFill, barAccent },
  };
}

/** Switches every color to a preset's, except that fire, water and ice keep
 *  their own. */
export function withPreset(d: SubathonDesign, preset: string): SubathonDesign {
  const colors = fromOverlayColors(paletteToOverlayColors(PALETTES[preset]));
  const { barFill, barAccent } = STYLE_COLORS[d.barStyle] ? d.colors : colors;
  return { ...d, colors: { ...colors, barFill, barAccent } };
}

/** Room kept above the bar for flames. */
export const barRise = (d: SubathonDesign) => (d.barStyle === 'flames' ? 16 + Math.round(d.barIntensity * 0.24) : 0);

export const GOAL_IMAGE_PX = 64;
export const LOGO_PX = 128;
/** Between the logo and the rest. */
export const LOGO_GAP = 16;

/** Widens the card so every goal has room for its label, and for the logo. */
export const cardMaxWidth = (d: SubathonDesign, goals: number) =>
  Math.max(480, goals * 120) + (d.logo ? LOGO_PX + LOGO_GAP : 0);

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
  if (goals.length > 0) height += 78 + d.barHeight + barRise(d);
  if (goals.some((g) => g.image)) height += GOAL_IMAGE_PX + 6;
  if (d.logo) height = Math.max(height, LOGO_PX + 52 + 2 * d.borderWidth);
  return { width: cardMaxWidth(d, goals.length) + 20, height };
}
