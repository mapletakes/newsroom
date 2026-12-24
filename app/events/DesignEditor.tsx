'use client';

import { useState } from 'react';
import { ColorField, FontField } from '@/app/setup/ThemeFields';
import { Button } from '@/components/ui/button';
import {
  BAR_STYLES,
  DESIGN_COLORS,
  DESIGN_RANGES,
  LOGO_SIDES,
  withBarStyle,
  withPreset,
  type BarStyle,
  type DesignColor,
  type DesignRange,
  type SubathonDesign,
} from '@/lib/subathon-design';
import { LOGO_SAVED_PX, type SubathonEvent, type SubathonGoal } from '@/lib/subathon-shared';
import { PALETTE_META } from '@/lib/theme';
import { EventCard } from './overlay/EventCard';
import { PicturePicker } from './PicturePicker';
import { heading, type Run } from './shared-ui';
import * as api from './events-api';

const COLOR_LABELS: Record<DesignColor, string> = {
  background: 'Background',
  text: 'Text',
  title: 'Event name',
  border: 'Border & shadow',
  barFill: 'Bar, filled',
  barAccent: 'Bar, highlight',
  barEmpty: 'Bar, empty',
};

const RANGE_LABELS: Record<DesignRange, [label: string, unit: string]> = {
  opacity: ['Background opacity', '%'],
  corners: ['Rounded corners', 'px'],
  borderWidth: ['Border', 'px'],
  barHeight: ['Bar thickness', 'px'],
  barIntensity: ['Animation strength', '%'],
  barSpeed: ['Animation speed', '%'],
};

const STYLE_LABELS: Record<BarStyle, string> = {
  plain: 'Plain',
  glow: 'Glow',
  flames: 'Flames',
  water: 'Water',
  ice: 'Ice',
};

/** Settings that only do something on an animated bar. */
const ANIMATED_ONLY: string[] = ['barAccent', 'barIntensity', 'barSpeed'] satisfies (DesignColor | DesignRange)[];

const SWITCHES = [
  ['showTitle', 'Event name'],
  ['showTotal', 'Big number'],
  ['shadow', 'Drop shadow'],
  ['outline', 'Outline text (helps when see-through)'],
] as const;

const SAMPLE_GOALS: SubathonGoal[] = [
  { label: 'First goal', total: 50 },
  { label: 'Second goal', total: 100 },
  { label: 'Third goal', total: 250 },
];

/** The logo stays when a design goes back to matching the main overlay. */
const withoutLogo = (d: SubathonDesign) => JSON.stringify({ ...d, logo: undefined, logoSide: undefined });

/** A see-through card shows what's behind it, so the preview sits on both a
 *  light and a dark area. */
const PREVIEW_BACKDROP = 'linear-gradient(100deg, #3a4a5e 0 45%, #b9c3cc 45% 100%)';

export function Design({
  event,
  design,
  defaultDesign,
  busy,
  run,
}: {
  event: SubathonEvent;
  design: SubathonDesign;
  defaultDesign: SubathonDesign;
  busy: boolean;
  run: Run;
}) {
  const [draft, setDraft] = useState<SubathonDesign | null>(null);
  // The font fields keep their own copy of the choice; a new key restarts them.
  const [version, setVersion] = useState(0);
  const discard = () => {
    setDraft(null);
    setVersion((v) => v + 1);
  };
  const d = draft ?? design;
  const shown = (key: string) => d.barStyle !== 'plain' || !ANIMATED_ONLY.includes(key);
  const change = (patch: Partial<SubathonDesign>) => setDraft({ ...d, ...patch });
  const save = async (next: SubathonDesign | null) => {
    if (await run(() => api.saveDesign(event.id, next))) discard();
  };

  const goals = event.goals.length > 0 ? event.goals : SAMPLE_GOALS;
  // Before anything is counted, show the bar part full.
  const total = event.total > 0 ? event.total : Math.ceil(goals[Math.min(1, goals.length - 1)].total * 0.8);

  return (
    <section>
      <h2 className={heading}>Overlay design</h2>
      <p className="text-sm text-ink/70 leading-relaxed mb-3">
        For this event’s overlay links, including the ones you give other streamers. A new event starts with
        your newest event’s design, or your main overlay’s look if that has none.
      </p>

      <div className="border border-ink/20 p-2 mb-4 overflow-x-auto" style={{ background: PREVIEW_BACKDROP }}>
        <EventCard title={event.title} goals={goals} total={total} channels={event.channels} design={d} />
      </div>

      <div className="flex items-start gap-3 mb-4">
        <PicturePicker
          label="Logo"
          image={d.logo}
          size={LOGO_SAVED_PX}
          onChange={(logo) => change({ logo })}
        />
        <div className="min-w-0 space-y-2">
          <p className="text-sm text-ink/70 leading-relaxed">
            Optional logo, shown at 128×128 beside the count. It makes the overlay bigger, so check the size
            under “Overlay links” after saving.
          </p>
          {d.logo && (
            <div className="flex items-center gap-2" role="group" aria-label="Logo side">
              {LOGO_SIDES.map((side) => (
                <Button
                  key={side}
                  variant={d.logoSide === side ? 'default' : 'outline'}
                  size="xs"
                  aria-pressed={d.logoSide === side}
                  onClick={() => change({ logoSide: side })}
                >
                  {side === 'left' ? 'Left' : 'Right'}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-3" role="group" aria-label="Bar style">
        <span className="font-mono text-[11px]">Bar style</span>
        {BAR_STYLES.map((style) => (
          <Button
            key={style}
            variant={d.barStyle === style ? 'default' : 'outline'}
            size="xs"
            aria-pressed={d.barStyle === style}
            onClick={() => setDraft(withBarStyle(d, style, defaultDesign))}
          >
            {STYLE_LABELS[style]}
          </Button>
        ))}
      </div>
      {d.barStyle !== 'plain' && (
        <p className="text-sm text-ink/70 leading-relaxed mb-3">
          Try it in OBS before your event: animated bars use some graphics power. If yours can’t draw one,
          the overlay shows the plain bar.
        </p>
      )}
      <div className="flex flex-wrap gap-2 mb-3" role="group" aria-label="Start from a colour set">
        {Object.entries(PALETTE_META).map(([preset, { label }]) => (
          <Button
            key={preset}
            variant="outline"
            size="xs"
            onClick={() => setDraft(withPreset(d, preset))}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
        {DESIGN_COLORS.filter(shown).map((key) => (
          <ColorField
            key={key}
            label={COLOR_LABELS[key]}
            value={d.colors[key]}
            // The text's contrast with the background; large type needs 3:1.
            against={key === 'text' || key === 'title' ? d.colors.background : undefined}
            threshold={3}
            onChange={(hex) => change({ colors: { ...d.colors, [key]: hex } })}
          />
        ))}
      </div>
      <div className="grid sm:grid-cols-2 gap-3 mb-4">
        {(['display', 'mono'] as const).map((role) => (
          <FontField
            key={`${role}:${version}`}
            role={role}
            label={role === 'display' ? 'Big number font' : 'Text font'}
            value={d.fonts[role]}
            onChange={(family) => change({ fonts: { ...d.fonts, [role]: family } })}
          />
        ))}
      </div>
      <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3 mb-4">
        {(Object.keys(RANGE_LABELS) as DesignRange[]).filter(shown).map((key) => {
          const [label, unit] = RANGE_LABELS[key];
          return (
            <label key={key} className="block font-mono text-[11px]">
              <span className="flex justify-between">
                <span>{label}</span>
                <span className="text-ink/60">
                  {d[key]}
                  {unit}
                </span>
              </span>
              <input
                type="range"
                min={DESIGN_RANGES[key].min}
                max={DESIGN_RANGES[key].max}
                value={d[key]}
                onChange={(e) => change({ [key]: Number(e.target.value) })}
                className="w-full"
              />
            </label>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 mb-4 text-sm">
        {SWITCHES.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={d[key]} onChange={(e) => change({ [key]: e.target.checked })} />
            {label}
          </label>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={busy || !draft} onClick={() => save(d)}>
          Save design
        </Button>
        {draft && (
          <Button size="sm" variant="outline" disabled={busy} onClick={discard}>
            Undo changes
          </Button>
        )}
        {!draft && withoutLogo(design) !== withoutLogo(defaultDesign) && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => save(null)}>
            Match my main overlay
          </Button>
        )}
        {draft && <span className="text-sm text-rust">Not saved yet</span>}
      </div>
    </section>
  );
}
