'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  cleanGoals,
  goalImageSrc,
  GOAL_IMAGE_SAVED_PX,
  MAX_GOAL,
  MAX_GOAL_IMAGE_BASE64,
  MAX_GOAL_LABEL_CHARS,
  MAX_GOALS,
  newImageData,
  type SubathonEvent,
  type SubathonGoal,
} from '@/lib/subathon-shared';
import { heading, type Run } from './shared-ui';
import * as api from './events-api';

export type GoalRow = { key: number; label: string; total: string; image?: string };

let goalKey = 0;
const goalRow = (g?: SubathonGoal): GoalRow => ({
  key: goalKey++,
  label: g?.label ?? '',
  total: g ? String(g.total) : '',
  image: g?.image,
});

/** The typed goals, skipping blank rows, or null after saying what's wrong. */
export function readGoals(rows: GoalRow[]): SubathonGoal[] | null {
  const goals = cleanGoals(rows.filter((r) => r.label.trim() || r.total || r.image));
  if (!goals) toast.error(api.BAD_GOALS);
  return goals;
}

/** Shrinks a chosen picture to the size we keep: whole, centred, and still
 *  see-through where it was. An animated one keeps its first frame. */
async function shrink(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const size = GOAL_IMAGE_SAVED_PX;
    const scale = size / Math.max(img.naturalWidth, img.naturalHeight);
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx || !(w > 0 && h > 0)) throw new Error('unusable picture');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    const png = canvas.toDataURL('image/png');
    if ((newImageData(png)?.length ?? Infinity) > MAX_GOAL_IMAGE_BASE64) throw new Error('too big');
    return png;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function PicturePicker({
  name,
  image,
  onChange,
}: {
  name: string;
  image: string | undefined;
  onChange: (image: string | undefined) => void;
}) {
  const pick = async (file: File | undefined) => {
    if (!file) return;
    try {
      onChange(await shrink(file));
    } catch {
      toast.error('That file couldn’t be read as a picture.');
    }
  };
  return (
    <div className="w-16 shrink-0 text-center">
      <label className="flex items-center justify-center w-16 h-16 border border-ink/30 cursor-pointer hover:border-ink focus-within:border-ink font-mono text-[10px] text-ink/60">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element -- a data URL or our own small PNG
          <img src={goalImageSrc(image)} alt="" className="w-full h-full object-contain" />
        ) : (
          'Picture'
        )}
        <input
          type="file"
          accept="image/*"
          aria-label={`${name} picture`}
          className="sr-only"
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            // So choosing the same file again still counts as a change.
            e.target.value = '';
          }}
        />
      </label>
      {image && (
        <button
          type="button"
          onClick={() => onChange(undefined)}
          aria-label={`Clear ${name} picture`}
          className="font-mono text-[10px] underline text-ink/60 hover:text-ink"
        >
          Clear
        </button>
      )}
    </div>
  );
}

export function GoalFields({ rows, onChange }: { rows: GoalRow[]; onChange: (rows: GoalRow[]) => void }) {
  const edit = (key: number, patch: Partial<GoalRow>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={r.key} className="flex flex-wrap gap-2 items-center">
          <PicturePicker name={`Goal ${i + 1}`} image={r.image} onChange={(image) => edit(r.key, { image })} />
          <Input
            value={r.label}
            onChange={(e) => edit(r.key, { label: e.target.value })}
            maxLength={MAX_GOAL_LABEL_CHARS}
            placeholder="Label"
            aria-label={`Goal ${i + 1} label`}
            className="flex-1 min-w-[8rem]"
          />
          <Input
            type="number"
            min={1}
            max={MAX_GOAL}
            value={r.total}
            onChange={(e) => edit(r.key, { total: e.target.value })}
            placeholder="Subs"
            aria-label={`Goal ${i + 1} subs`}
            className="w-28"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
            aria-label={`Remove goal ${i + 1}`}
          >
            Remove
          </Button>
        </div>
      ))}
      {rows.length < MAX_GOALS && (
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, goalRow()])}>
          Add goal
        </Button>
      )}
    </div>
  );
}

export function Goals({ event, busy, run }: { event: SubathonEvent; busy: boolean; run: Run }) {
  const saved = useMemo(() => event.goals.map(goalRow), [event.goals]);
  // Null while there's nothing unsaved: the rows are then the saved goals.
  const [draft, setDraft] = useState<GoalRow[] | null>(null);
  const rows = draft ?? saved;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const goals = readGoals(rows);
    if (goals && (await run(() => api.updateEvent(event.id, { goals })))) setDraft(null);
  };
  return (
    <section>
      <h2 className={heading}>Goals</h2>
      <p className="text-sm text-ink/70 leading-relaxed mb-3">
        Each goal is a stop along the overlay’s bar, in order of subs. Totals count from the start of the
        event. Pictures show at 64×64.
      </p>
      <form onSubmit={save} className="space-y-3">
        <GoalFields rows={rows} onChange={setDraft} />
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={busy}>
            Save goals
          </Button>
          {draft && <span className="text-sm text-rust">Not saved yet</span>}
        </div>
      </form>
    </section>
  );
}
