import { describe, expect, it } from 'vitest';
import { cleanDesign, defaultDesign, overlaySize, withBarStyle, withPreset } from './subathon-design';
import { DEFAULT_OVERLAY_THEME } from './theme';

const base = defaultDesign(DEFAULT_OVERLAY_THEME);

describe('logo', () => {
  const id = '0b5e54a4-0000-4000-8000-000000000001';

  it('keeps a usable one, and follows the fallback for everything else not saved', () => {
    const themed = { ...base, fonts: { display: 'Oswald' }, corners: 5 };
    expect(cleanDesign({ logo: id, logoSide: 'right' }, themed)).toEqual({ ...themed, logo: id, logoSide: 'right' });
    expect(cleanDesign({ logo: 'https://example.com/x.png', logoSide: 'up' }, base)).toEqual(base);
  });

  it('asks for more room in OBS', () => {
    const plain = overlaySize(base, [], 0);
    const small = overlaySize({ ...base, logo: id, showTotal: false }, [], 0);
    expect(small.width).toBeGreaterThan(plain.width + 128);
    expect(small.height).toBeGreaterThanOrEqual(128 + 24 + 16 + 4);
  });
});

describe('bar styles', () => {
  it('leaves designs saved before there were any on the plain bar', () => {
    const { barStyle: _s, barIntensity: _i, barSpeed: _p, ...old } = base; // eslint-disable-line @typescript-eslint/no-unused-vars
    const { barAccent: _a, ...colors } = base.colors; // eslint-disable-line @typescript-eslint/no-unused-vars
    expect(cleanDesign({ ...old, colors, corners: 9 }, base)).toEqual({ ...base, corners: 9 });
    expect(cleanDesign({ barStyle: 'lava', barSpeed: 9999 }, base)).toMatchObject({ barStyle: 'plain', barSpeed: 200 });
    expect(cleanDesign({ barStyle: 'ice' }, base).barStyle).toBe('ice');
  });

  it('gives flames their own colors, keeps them through a preset, and takes them back', () => {
    const flames = withBarStyle(base, 'flames', base);
    expect(flames.colors.barFill).not.toBe(base.colors.barFill);
    expect(flames.barHeight).toBeGreaterThan(base.barHeight);
    const midnight = withPreset(flames, 'midnight');
    expect(midnight.colors).toMatchObject({ barFill: flames.colors.barFill, barAccent: flames.colors.barAccent });
    expect(midnight.colors.background).not.toBe(base.colors.background);
    expect(withBarStyle(flames, 'plain', base).colors).toEqual(base.colors);
  });

  it('keeps a color picked for a glow when switching to plain and back', () => {
    const pink = { ...withBarStyle(base, 'glow', base), colors: { ...base.colors, barAccent: '#ff00aa' } };
    expect(withBarStyle(withBarStyle(pink, 'plain', base), 'glow', base).colors.barAccent).toBe('#ff00aa');
  });

  it('asks for more height in OBS for flames', () => {
    const goals = [{}];
    const tall = { ...base, barHeight: 22 };
    expect(overlaySize({ ...tall, barStyle: 'flames' }, goals, 0).height).toBeGreaterThan(overlaySize(tall, goals, 0).height);
  });
});
