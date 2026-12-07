'use client';

// Hype train rules on the control panel. The streamer writes their own rules
// here; mods with the grant write mod rules. The API leaves mod rules out of
// the streamer's copy entirely, so the streamer's view gets only a summary of
// them, with a pause switch and a delete-all.

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { queryKeys } from '@/lib/query-keys';
import {
  MAX_RULE_LEVEL,
  describeCommand,
  describeTrigger,
  type ControlCommand,
  type ControlRule,
  type ControlSnapshot,
  type RulesView,
} from '@/lib/stream-control-shared';

const ERRORS: Record<string, string> = {
  'relay-offline': "The streamer's relay isn't running, so a test can't reach Streamlabs.",
  'streamlabs-disconnected': "The relay is open but can't reach Streamlabs right now.",
  'unknown-scene': 'That scene no longer exists.',
  'unknown-source': 'That source is no longer in that scene.',
  'too-many-rules': 'This channel has as many rules as it can hold. Delete one first.',
  'rate-limited': 'Slow down a little. Try again in a few seconds.',
  'invalid rule': 'Something in that rule is missing.',
  forbidden: "You don't have permission for that.",
};

async function call(url: string, method: string, body?: unknown): Promise<unknown> {
  const r = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(ERRORS[json.error] || json.error || `Request failed (${r.status})`);
  return json;
}

async function fetchRules(): Promise<RulesView> {
  const r = await fetch('/api/stream-control/rules', { cache: 'no-store' });
  if (!r.ok) throw new Error(`Couldn't load rules (${r.status})`);
  return r.json();
}

/** Level rules lowest first, then end rules: the order a train plays them. */
const ruleOrder = (a: ControlRule, b: ControlRule) => (a.level ?? Infinity) - (b.level ?? Infinity);

type Action = 'switch' | 'show' | 'hide';

export function HypeRules({ snapshot }: { snapshot: ControlSnapshot | null }) {
  const queryClient = useQueryClient();
  const key = queryKeys.streamControlRules();
  const { data, error: loadError } = useQuery({ queryKey: key, queryFn: fetchRules });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: ({ url, method, body }: { url: string; method: string; body?: unknown }) => call(url, method, body),
    onMutate: () => {
      setError(null);
      setNotice(null);
    },
    onError: (e: Error) => setError(e.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const run = (url: string, method: string, body?: unknown, done?: string) =>
    mutation.mutate({ url, method, body }, { onSuccess: () => done && setNotice(done) });

  if (loadError) return <p className="text-sm text-rust">{(loadError as Error).message}</p>;
  if (!data) return <p className="text-sm text-ink/50">Loading…</p>;

  const isStreamer = data.role === 'streamer';
  const rules = [...data.rules].sort(ruleOrder);
  const busy = mutation.isPending;

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink/70 leading-relaxed max-w-prose">
        {isStreamer
          ? 'Switch a scene or show or hide a source when a hype train reaches a level or ends. Each rule plays once per train, and only while your relay is running.'
          : "Set up surprises for the streamer. They can't see what mod rules do, only how many there are and who wrote them. Each rule plays once per train, and only while the relay is running."}
      </p>

      {data.hypeStatus === 'needs_reconnect' && (
        <p className="border-2 border-ochre p-3 text-sm" role="status">
          {isStreamer
            ? "Twitch hasn't given Broadside access to your hype trains yet. Sign out and sign in with Twitch again to allow it."
            : "Twitch hasn't given Broadside access to this channel's hype trains yet. The streamer needs to sign in with Twitch again."}
        </p>
      )}
      {(data.hypeStatus === 'stopped' || data.hypeStatus === 'off') && (
        <p className="border-2 border-ochre p-3 text-sm" role="status">
          Broadside isn&apos;t receiving hype trains for this channel right now, so no rule will play.
        </p>
      )}
      {data.paused && !isStreamer && (
        <p className="border-2 border-rust text-rust p-3 text-sm" role="status">
          The streamer has paused mod rules. None of them will play until they turn them back on.
        </p>
      )}

      {isStreamer && data.hidden && (
        <div className="border-2 border-ink/20 p-3 space-y-2">
          <p className="text-sm">
            {data.hidden.count === 0 ? (
              'Your mods haven’t set up any surprises.'
            ) : (
              <>
                <strong>
                  {data.hidden.enabledCount} of {data.hidden.count}
                </strong>{' '}
                mod {data.hidden.count === 1 ? 'surprise is' : 'surprises are'} armed, by{' '}
                {data.hidden.authors.join(', ')}. What they do is hidden from you.
              </>
            )}
          </p>
          {data.hidden.count > 0 && (
            <div className="flex gap-2 flex-wrap items-center">
              <Button
                size="xs"
                variant={data.paused ? 'default' : 'outline'}
                disabled={busy}
                onClick={() => run('/api/stream-control/rules', 'PATCH', { paused: !data.paused })}
              >
                {data.paused ? 'Resume mod surprises' : 'Pause mod surprises'}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (confirm(`Delete all ${data.hidden!.count} mod surprises without seeing them? This can't be undone.`)) {
                    run('/api/stream-control/rules', 'DELETE', undefined, 'Mod surprises deleted.');
                  }
                }}
              >
                Delete all mod surprises
              </Button>
              {data.paused && <span className="font-mono text-[10px] uppercase tracking-widest text-rust">paused</span>}
            </div>
          )}
        </div>
      )}

      {error && (
        <p className="border-2 border-rust text-rust p-3 text-sm" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="text-sm text-moss">{notice}</p>}

      {rules.length === 0 ? (
        <p className="text-sm text-ink/50">No rules yet.</p>
      ) : (
        <ul className="divide-y divide-ink/10 border-y border-ink/10">
          {rules.map((rule) => {
            const mine = rule.authorRole === data.role;
            return (
              <li key={rule.id} className="py-2 flex items-center gap-3 flex-wrap">
                <span className="font-mono text-xs uppercase tracking-widest w-36 shrink-0">
                  {describeTrigger(rule)}
                </span>
                <span className={'flex-1 min-w-40 ' + (rule.enabled ? '' : 'text-ink/40 line-through')}>
                  {describeCommand({ ...rule.command, targetName: rule.targetName }, snapshot)}
                  {rule.note && <span className="text-ink/50"> · {rule.note}</span>}
                  <span className="block font-mono text-[10px] uppercase tracking-widest text-ink/50">
                    {rule.authorRole === 'streamer' ? "streamer's rule" : `by ${rule.createdBy}`}
                  </span>
                </span>
                {mine && (
                  <span className="flex gap-1">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => run(`/api/stream-control/rules/${rule.id}`, 'PATCH', { enabled: !rule.enabled })}
                      aria-label={`${rule.enabled ? 'Turn off' : 'Turn on'} rule: ${describeTrigger(rule)}`}
                    >
                      {rule.enabled ? 'Turn off' : 'Turn on'}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => run(`/api/stream-control/rules/${rule.id}/test`, 'POST', undefined, 'Sent to the relay.')}
                    >
                      Test now
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => run(`/api/stream-control/rules/${rule.id}`, 'DELETE')}
                    >
                      Delete
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <NewRuleForm snapshot={snapshot} busy={busy} onSubmit={(body) => run('/api/stream-control/rules', 'POST', body, 'Rule saved.')} />
    </div>
  );
}

function NewRuleForm({
  snapshot,
  busy,
  onSubmit,
}: {
  snapshot: ControlSnapshot | null;
  busy: boolean;
  onSubmit: (body: unknown) => void;
}) {
  const [trigger, setTrigger] = useState<'level' | 'end'>('level');
  const [level, setLevel] = useState('5');
  const [action, setAction] = useState<Action>('show');
  const [sceneId, setSceneId] = useState('');
  const [itemId, setItemId] = useState('');
  const [note, setNote] = useState('');

  const scenes = snapshot?.scenes ?? [];
  const scene = scenes.find((s) => s.id === sceneId);
  const sources = (scene?.items ?? []).filter((i) => i.type === 'item');
  const levelNum = Number(level);
  const levelOk = trigger === 'end' || (Number.isInteger(levelNum) && levelNum >= 1 && levelNum <= MAX_RULE_LEVEL);
  const targetOk = !!scene && (action === 'switch' || sources.some((i) => i.id === itemId));

  if (scenes.length === 0) {
    return <p className="text-sm text-ink/50">Rules can be added once the relay has reported the scenes.</p>;
  }

  const submit = () => {
    if (!levelOk || !targetOk) return;
    const command: ControlCommand =
      action === 'switch'
        ? { kind: 'switch_scene', args: { sceneId } }
        : { kind: 'set_visibility', args: { sceneId, itemId, visible: action === 'show' } };
    onSubmit({
      trigger,
      ...(trigger === 'level' ? { level: levelNum } : {}),
      command,
      note: note.trim() || null,
    });
    setNote('');
  };

  const select = 'border-2 border-ink/30 bg-paper px-2 py-1 text-sm';
  return (
    <fieldset className="border-2 border-ink/20 p-3 space-y-3">
      <legend className="font-mono text-xs uppercase tracking-widest text-ink/60 px-1">New rule</legend>
      <div className="flex gap-2 flex-wrap items-center text-sm">
        <select aria-label="When" className={select} value={trigger} onChange={(e) => setTrigger(e.target.value as 'level' | 'end')}>
          <option value="level">When the train reaches level</option>
          <option value="end">When the train ends</option>
        </select>
        {trigger === 'level' && (
          <Input
            aria-label="Level"
            type="number"
            min={1}
            max={MAX_RULE_LEVEL}
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            className="w-20"
          />
        )}
      </div>
      <div className="flex gap-2 flex-wrap items-center text-sm">
        <select aria-label="Do" className={select} value={action} onChange={(e) => setAction(e.target.value as Action)}>
          <option value="show">Show a source</option>
          <option value="hide">Hide a source</option>
          <option value="switch">Switch to a scene</option>
        </select>
        <select
          aria-label="Scene"
          className={select}
          value={sceneId}
          onChange={(e) => {
            setSceneId(e.target.value);
            setItemId('');
          }}
        >
          <option value="">{action === 'switch' ? 'Pick a scene' : 'In scene…'}</option>
          {scenes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name || 'Untitled scene'}
            </option>
          ))}
        </select>
        {action !== 'switch' && scene && (
          <select aria-label="Source" className={select} value={itemId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">Pick a source</option>
            {sources.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name || 'Untitled source'}
              </option>
            ))}
          </select>
        )}
      </div>
      <Input
        aria-label="Note"
        placeholder="Note for whoever reads this later (optional)"
        maxLength={200}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <Button size="sm" disabled={busy || !levelOk || !targetOk} onClick={submit}>
        Save rule
      </Button>
    </fieldset>
  );
}
