'use client';

import type { ShaderMount } from '@paper-design/shaders';
import { useEffect, useRef, useState } from 'react';
import { barRise, type SubathonDesign } from '@/lib/subathon-design';
import { hexToRgb } from '@/lib/theme';
import { BAR_SHADERS, type ShaderBarStyle } from './bar-shaders';

/** Room around the bar for what spills over it. */
const SPILL_PX = 8;
const FRAME_MS = 1000 / 30;
const MAX_PIXELS = 600_000;
/** Shader time restarts hourly: left to grow for days, it loses precision and
 *  the motion turns jerky. */
const TIME_WRAP_MS = 3_600_000;
const RETRY_MS = 5000;

const rgb = (hex: string) => hexToRgb(hex).map((v) => v / 255);

/** Everything a shader needs that can change while it runs. */
type Settings = { design: SubathonDesign; fill: number; corner: number };

/**
 * An animated bar's empty backdrop and its moving fill, behind the goals'
 * outlines. The caller draws the plain fill until `onRunning(true)`, and again
 * if the animation can't run, so progress always shows.
 */
export function BarEffect({
  design,
  fill,
  corner,
  onRunning,
}: {
  design: SubathonDesign;
  /** 0 to 1, across the whole bar. */
  fill: number;
  corner: number;
  onRunning: (running: boolean) => void;
}) {
  const { barStyle, colors } = design;
  return (
    <div
      aria-hidden
      className="absolute inset-x-0 bottom-0"
      style={{ height: design.barHeight, background: colors.barEmpty, borderRadius: corner }}
    >
      {barStyle === 'glow' && fill > 0 && <Glow design={design} fill={fill} corner={corner} />}
      {barStyle !== 'glow' && barStyle !== 'plain' && (
        <ShaderFill key={barStyle} barStyle={barStyle} settings={{ design, fill, corner }} onRunning={onRunning} />
      )}
    </div>
  );
}

function Glow({ design, fill, corner }: { design: SubathonDesign; fill: number; corner: number }) {
  const { colors, barIntensity, barSpeed } = design;
  const reach = 4 + barIntensity * 0.16;
  const box = { borderRadius: corner, width: `${fill * 100}%` };
  return (
    <>
      <div
        className="absolute inset-y-0 left-0 transition-[width] duration-700"
        style={{
          ...box,
          boxShadow: `0 0 ${reach}px ${reach / 4}px ${colors.barAccent}, 0 0 ${reach * 2}px ${colors.barAccent}`,
          animation: `bar-glow ${(2.4 * 100) / barSpeed}s ease-in-out infinite alternate`,
        }}
      />
      <div
        className="absolute inset-y-0 left-0 transition-[width] duration-700"
        style={{
          ...box,
          background: `linear-gradient(${colors.barAccent}, ${colors.barFill} 35% 65%, ${colors.barAccent} 160%)`,
        }}
      />
    </>
  );
}

function ShaderFill({
  barStyle,
  settings,
  onRunning,
}: {
  barStyle: ShaderBarStyle;
  settings: Settings;
  onRunning: (running: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(settings);
  useEffect(() => {
    latest.current = settings;
  });
  // Raised to start over after the graphics driver drops us.
  const [attempt, setAttempt] = useState(0);
  const rise = barRise(settings.design);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let stopped = false;
    let mount: ShaderMount | null = null;
    let raf = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let shown = latest.current.fill;
    let clock = 0;
    let last = performance.now();

    const uniforms = () => {
      const { design, corner } = latest.current;
      return {
        u_bar: [SPILL_PX, SPILL_PX, el.clientWidth - 2 * SPILL_PX, design.barHeight],
        u_fill: shown,
        u_corner: corner,
        u_intensity: design.barIntensity / 100,
        u_colorA: rgb(design.colors.barFill),
        u_colorB: rgb(design.colors.barAccent),
      };
    };

    // Our own loop rather than the library's, which draws at the screen's full
    // rate: this shares a graphics card with a game and a stream.
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = now - last;
      if (dt < FRAME_MS - 4 || !mount) return;
      last = now;
      const { design, fill } = latest.current;
      shown += (fill - shown) * Math.min(1, dt / 250);
      if (Math.abs(fill - shown) < 0.0005) shown = fill;
      clock = (clock + (Math.min(dt, 100) * design.barSpeed) / 100) % TIME_WRAP_MS;
      mount.setUniforms(uniforms());
      mount.setFrame(clock);
    };

    void import('@paper-design/shaders')
      .then((lib) => {
        if (stopped) return;
        mount = new lib.ShaderMount(el, BAR_SHADERS[barStyle], uniforms(), undefined, 0, 0, 1, MAX_PIXELS);
        mount.canvasElement.addEventListener('webglcontextlost', () => {
          if (stopped) return;
          cancelAnimationFrame(raf);
          onRunning(false);
          retry = setTimeout(() => setAttempt((a) => a + 1), RETRY_MS);
        });
        onRunning(true);
        raf = requestAnimationFrame(tick);
      })
      .catch((err) => {
        // No WebGL here, or the download failed: the plain fill stays.
        console.warn('bar effect unavailable:', err);
        if (!stopped) el.replaceChildren();
      });

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      clearTimeout(retry);
      mount?.dispose();
      onRunning(false);
    };
  }, [barStyle, attempt, onRunning]);

  return (
    <div
      ref={box}
      className="absolute"
      style={{ left: -SPILL_PX, right: -SPILL_PX, bottom: -SPILL_PX, top: -Math.max(rise, SPILL_PX) }}
    />
  );
}
