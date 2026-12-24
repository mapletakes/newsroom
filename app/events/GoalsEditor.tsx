'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  cleanGoals,
  GOAL_IMAGE_SAVED_PX,
  MAX_GOAL,
  MAX_GOAL_LABEL_CHARS,
  MAX_GOALS,
  type SubathonEvent,
  type SubathonGoal,
} from '@/lib/subathon-shared';
import { PicturePicker } from './PicturePicker';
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

export function GoalFields({ rows, onChange }: { rows: GoalRow[]; onChange: (rows: GoalRow[]) => void }) {
  const edit = (key: number, patch: Partial<GoalRow>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={r.key} className="flex flex-wrap gap-2 items-center">
          <PicturePicker
            label={`Goal ${i + 1} picture`}
            image={r.image}
            size={GOAL_IMAGE_SAVED_PX}
            onChange={(image) => edit(r.key, { image })}
          />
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
