// The animated bars, as WebGL2 fragment shaders for Paper Shaders'
// ShaderMount. Each draws the filled part of the whole bar, all goals at once.
//
// p is in CSS pixels from the bar's bottom left corner. fillX is where the
// fill ends. Color A is the bar's own color and B its highlight.

import type { BarStyle } from '@/lib/subathon-design';

export type ShaderBarStyle = Exclude<BarStyle, 'plain' | 'glow'>;

const HEAD = `#version 300 es
precision highp float;

uniform float u_time;
// These two are shared with the library's vertex shader and must match its precision.
uniform mediump vec2 u_resolution;
uniform mediump float u_pixelRatio;
uniform vec4 u_bar;
uniform float u_fill;
uniform float u_corner;
uniform float u_intensity;
uniform vec3 u_colorA;
uniform vec3 u_colorB;
out vec4 fragColor;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0., a = .5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.; a *= .5; }
  return v / .9375;
}
/** 1 inside the bar's rounded box, 0 outside. */
float inBar(vec2 p) {
  vec2 h = u_bar.zw * .5;
  vec2 q = abs(p - h) - h + u_corner;
  float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - u_corner;
  return clamp(.5 - d * u_pixelRatio, 0., 1.);
}
`;

const MAIN = `
void main() {
  if (u_fill <= 0.) { fragColor = vec4(0.); return; }
  vec2 p = gl_FragCoord.xy / u_pixelRatio - u_bar.xy;
  // A full bar's moving edge is pushed out of sight.
  vec4 c = effect(p, u_fill > .999 ? u_bar.z + 20. : u_bar.z * u_fill);
  fragColor = vec4(clamp(c.rgb, 0., 1.) * c.a, c.a);
}`;

const FLAMES = `
vec4 effect(vec2 p, float fillX) {
  float H = u_bar.w;
  float rise = u_resolution.y / u_pixelRatio - u_bar.y - H;
  float s = 7. + rise * .2;
  vec2 q = vec2(p.x / s, p.y / (s * 2.4) - u_time * 1.7);
  q.x += (noise(q * .8 + 9.) - .5) * 1.1;
  float n = smoothstep(.2, .78, fbm(q));
  float above = max(p.y - H, 0.) / rise;
  float ends = smoothstep(-4., 3., p.x + (n - .5) * 6. * step(H, p.y))
             * smoothstep(3., -3., p.x - fillX + (n - .5) * 10. + above * 8.);
  float tongue = smoothstep(0., .14, n * (.88 + u_intensity * .24) + .1 - above * 1.2);
  tongue *= smoothstep(1., .5, above + (1. - n) * .2);
  float a = p.y < H ? inBar(p) : tongue;
  float heat = n * .8 + .62 - p.y / (H + rise) * 1.05;
  vec3 col = mix(u_colorA * .6, u_colorA, smoothstep(.1, .45, heat));
  col = mix(col, u_colorB, smoothstep(.55, .95, heat));
  col += smoothstep(.98, 1.35, heat) * .5;
  return vec4(col, a * ends);
}`;

const WATER = `
vec4 effect(vec2 p, float fillX) {
  float H = u_bar.w;
  float t = u_time;
  float swell = H * (.03 + .09 * u_intensity);
  float top = H * .86 + swell * (.6 * sin(p.x * .055 + t * 1.7) + .4 * sin(p.x * .11 - t * 2.3));
  float edge = fillX + 2.5 * sin(p.y * .28 + t * 2.6) - 2.5;
  float a = inBar(p) * smoothstep(.8, -.8, p.y - top) * smoothstep(1., -1., p.x - edge);

  vec2 q = vec2(p.x / 26. - t * .35, p.y / 15.);
  q += .7 * vec2(noise(q * 1.6 + t * .5), noise(q * 1.6 - t * .45 + 7.));
  float light = pow(1. - abs(2. * noise(q * 1.8) - 1.), 5.);
  vec3 col = mix(u_colorA * .62, u_colorA * 1.08, p.y / H);
  col = mix(col, u_colorB, light * (.2 + .5 * u_intensity));
  col = mix(col, u_colorB, .75 * smoothstep(2.6, .4, abs(p.y - top + 1.)));
  col = mix(col, u_colorB, .5 * smoothstep(4., 0., abs(p.x - edge + 1.5)));

  // One bubble per column, rising at its own pace.
  float w = 17.;
  float id = floor(p.x / w);
  float h1 = hash(vec2(id, 3.)), h2 = hash(vec2(id, 8.));
  float life = t * (.25 + .35 * h1) + h2;
  float show = step(hash(vec2(id, floor(life))), .25 + .65 * u_intensity);
  float r = 1.2 + h2 * min(2.6, H * .09);
  vec2 b = vec2((id + .3 + .4 * h1) * w + sin(t * 2. + id) * 1.5, fract(life) * (top + r) - r);
  float d = length(p - b);
  col = mix(col, u_colorB, show * (.9 * smoothstep(1., .2, abs(d - r)) + .25 * step(d, r)));
  return vec4(col, a);
}`;

const ICE = `
vec4 effect(vec2 p, float fillX) {
  float H = u_bar.w;
  // Nearest two shard centres: which shard this is, and how near its crack.
  vec2 g = p / max(11., H * .62);
  vec2 cell = floor(g);
  float d1 = 9., d2 = 9.;
  vec2 shard = vec2(0.);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 c = cell + vec2(x, y);
    float d = length(c + vec2(hash(c), hash(c + 41.)) - g);
    if (d < d1) { d2 = d1; d1 = d; shard = c; } else if (d < d2) d2 = d;
  }
  float tint = hash(shard + 5.);
  float crack = smoothstep(.09, .01, d2 - d1);
  float frost = fbm(p * .16) * .6 + fbm(p * .55 + 30.) * .4;

  vec3 col = u_colorA * (.78 + .3 * tint);
  col = mix(col, u_colorB, smoothstep(.35, .8, frost) * (.25 + .6 * u_intensity));
  col = mix(col, u_colorB, crack * (.35 + .5 * u_intensity));
  col = mix(col, u_colorB, .55 * smoothstep(H * .35, 0., H - p.y + (frost - .5) * 8.));

  // A gleam crossing the bar, and shards that catch the light in turn.
  float sweep = p.x - p.y * .7 - (fract(u_time * .16) * (u_bar.z + 240.) - 120.);
  col += (u_colorB * .5 + .2) * exp(-sweep * sweep / 320.) * (.35 + .5 * tint);
  float glint = pow(max(0., sin(u_time * 1.1 + tint * 60.)), 18.);
  col = mix(col, u_colorB, glint * .6 * u_intensity);

  float edge = fillX + (tint - .5) * 7. - 2.;
  return vec4(col, inBar(p) * smoothstep(.8, -.8, p.x - edge));
}`;

export const BAR_SHADERS: Record<ShaderBarStyle, string> = {
  flames: HEAD + FLAMES + MAIN,
  water: HEAD + WATER + MAIN,
  ice: HEAD + ICE + MAIN,
};
