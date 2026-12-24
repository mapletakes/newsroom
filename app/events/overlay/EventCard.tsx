'use client';

import { useState } from 'react';
import {
  barRise,
  cardMaxWidth,
  cardStyle,
  designFonts,
  GOAL_IMAGE_PX,
  LOGO_GAP,
  LOGO_PX,
  type SubathonDesign,
} from '@/lib/subathon-design';
import { imageSrc, goalProgress, nextGoal, type SubathonChannel, type SubathonGoal } from '@/lib/subathon-shared';
import { useGoogleFonts } from '@/lib/use-google-fonts';
import { BarEffect } from './BarEffect';

const count = (n: number) => n.toLocaleString('en-US');

/** The overlay itself, also the design editor's preview. */
export function EventCard({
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
  const animated = design.barStyle !== 'plain';
  // Until the animation draws the fill, or if it can't, the plain one shows.
  const [running, setRunning] = useState(false);
  const plainFill = design.barStyle !== 'glow' && !running;
  const barCorner = Math.min(design.corners, design.barHeight / 2);

  return (
    <div
      style={{ ...(cardStyle(design) as React.CSSProperties), maxWidth: cardMaxWidth(design, goals.length), gap: LOGO_GAP }}
      className={`m-2 px-5 py-3 flex items-center ${design.logoSide === 'right' ? 'flex-row-reverse' : ''}`}
    >
      {design.logo && (
        // eslint-disable-next-line @next/next/no-img-element -- already small, and OBS shows it at one size
        <img
          src={imageSrc(design.logo)}
          alt=""
          width={LOGO_PX}
          height={LOGO_PX}
          className="shrink-0 object-contain"
          style={{ width: LOGO_PX, height: LOGO_PX }}
        />
      )}
      <div className="flex-1 min-w-0">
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
          <div className="relative isolate mt-2">
            {animated && (
              // As tall as what's above the labels, so its bottom is the bar's.
              <div
                className="absolute inset-x-0 top-0 -z-10"
                style={{ height: (pictures ? GOAL_IMAGE_PX + 6 : 0) + barRise(design) + design.barHeight }}
              >
                <BarEffect
                  design={design}
                  // The goals' stretches are equal, so their average is the whole.
                  fill={progress.reduce((sum, p) => sum + p, 0) / goals.length / 100}
                  corner={barCorner}
                  onRunning={setRunning}
                />
              </div>
            )}
            <ol className="flex" aria-label="Goals">
              {goals.map((g, i) => {
                const reached = total >= g.total;
                return (
                  <li key={g.total} className="flex-1 min-w-0">
                    {pictures && (
                      <div className="flex justify-end mb-1.5" style={{ height: GOAL_IMAGE_PX }}>
                        {g.image && (
                          // eslint-disable-next-line @next/next/no-img-element -- already small, and OBS shows it at one size
                          <img
                            src={imageSrc(g.image)}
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
                        background: animated ? undefined : colors.barEmpty,
                        marginTop: barRise(design),
                        borderTopLeftRadius: i === 0 ? barCorner : 0,
                        borderBottomLeftRadius: i === 0 ? barCorner : 0,
                        borderTopRightRadius: i === goals.length - 1 ? barCorner : 0,
                        borderBottomRightRadius: i === goals.length - 1 ? barCorner : 0,
                      }}
                    >
                      {plainFill && (
                        <div
                          className="h-full transition-[width] duration-700"
                          style={{ width: `${progress[i]}%`, background: colors.barFill }}
                        />
                      )}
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
          </div>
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
    </div>
  );
}
