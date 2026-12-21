'use client';

import {
  cardMaxWidth,
  cardStyle,
  designFonts,
  GOAL_IMAGE_PX,
  type SubathonDesign,
} from '@/lib/subathon-design';
import { goalImageSrc, goalProgress, nextGoal, type SubathonChannel, type SubathonGoal } from '@/lib/subathon-shared';
import { useGoogleFonts } from '@/lib/use-google-fonts';

const count = (n: number) => n.toLocaleString('en-US');

/** The overlay itself, also the design editor's preview. */
export function SubathonCard({
  title,
  goals,
  total,
  channels,
  design,
}: {
  title: string;
  goals: SubathonGoal[];
  total: number;
  /** Listed with their counts when there's more than one. */
  channels: SubathonChannel[];
  design: SubathonDesign;
}) {
  useGoogleFonts(designFonts(design));
  const { colors } = design;
  const next = nextGoal(goals, total);
  const progress = goalProgress(goals, total);
  const pictures = goals.some((g) => g.image);
  const barCorner = Math.min(design.corners, design.barHeight / 2);

  return (
    <div
      style={{ ...(cardStyle(design) as React.CSSProperties), maxWidth: cardMaxWidth(goals.length) }}
      className="m-2 px-5 py-3"
    >
      {design.showTitle && (
        <div
          className="ov-mono text-[14px] uppercase tracking-widest font-bold truncate"
          style={{ color: colors.title }}
        >
          {title}
        </div>
      )}
      {design.showTotal && (
        <div className="flex items-baseline gap-3">
          <span className="ov-display text-[64px] font-black leading-none tabular-nums">{count(total)}</span>
          <span className="ov-mono text-[18px] uppercase tracking-widest opacity-70">
            {next ? `/ ${count(next.total)} subs` : total === 1 ? 'sub' : 'subs'}
          </span>
        </div>
      )}
      {goals.length > 0 && (
        // Equal stretches rather than to scale: close goals keep room for
        // their labels.
        <ol className="flex mt-2" aria-label="Goals">
          {goals.map((g, i) => {
            const reached = total >= g.total;
            return (
              <li key={g.total} className="flex-1 min-w-0">
                {pictures && (
                  <div className="flex justify-end mb-1.5" style={{ height: GOAL_IMAGE_PX }}>
                    {g.image && (
                      // eslint-disable-next-line @next/next/no-img-element -- already small, and OBS shows it at one size
                      <img
                        src={goalImageSrc(g.image)}
                        alt=""
                        width={GOAL_IMAGE_PX}
                        height={GOAL_IMAGE_PX}
                        className="max-w-full object-contain"
                      />
                    )}
                  </div>
                )}
                <div
                  role="progressbar"
                  aria-valuenow={Math.floor(progress[i])}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`Progress to ${g.label}`}
                  className={`border overflow-hidden ${i > 0 ? 'border-l-0' : ''}`}
                  style={{
                    height: design.barHeight,
                    borderColor: colors.border,
                    background: colors.barEmpty,
                    borderTopLeftRadius: i === 0 ? barCorner : 0,
                    borderBottomLeftRadius: i === 0 ? barCorner : 0,
                    borderTopRightRadius: i === goals.length - 1 ? barCorner : 0,
                    borderBottomRightRadius: i === goals.length - 1 ? barCorner : 0,
                  }}
                >
                  <div
                    className="h-full transition-[width] duration-700"
                    style={{ width: `${progress[i]}%`, background: colors.barFill }}
                  />
                </div>
                <div className={`ov-mono pl-2 pt-1 text-right leading-tight ${g === next ? '' : 'opacity-70'}`}>
                  <div className="text-[15px] font-bold tabular-nums">
                    {reached && <span aria-label="Reached">✓ </span>}
                    {count(g.total)}
                  </div>
                  <div className="text-[13px] break-words">{g.label}</div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {channels.length > 1 && (
        <ul className="mt-3 space-y-0.5">
          {channels.map((c) => (
            <li key={c.id} className="ov-mono flex justify-between gap-4 text-[16px]">
              <span className="truncate opacity-80">{c.displayName}</span>
              <span className="font-bold tabular-nums">{count(c.total)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
