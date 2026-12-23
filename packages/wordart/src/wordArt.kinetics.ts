// Word Art — Royal Kinetics deterministic motion compiler (ORR-BRAND-IMPL-001, work package C2).
//
// PROPOSED. Six reusable, brand-independent presets. A preset maps a normalized intensity [0,1]
// to concrete keyframes (time, position, scale, opacity, rotation, easing) through versioned
// PROVISIONAL curves. Brand values (colors, face, stroke, ceilings) arrive from a validated
// `BrandStyleProfile`; nothing brand-specific lives in this file.
//
// AI proposes; this code computes. Every function here is pure and deterministic: no randomness,
// no wall clock, fixed rounding. Keyframes describe *intent* in canvas pixels; the operator build
// sheet (`wordArt.buildSheet.ts`) turns them into renderer steps.

import type { BrandStyleProfile, RoyalKineticsPresetId } from './wordArt.brand.js';

export const ROYAL_KINETICS_STANDARD_VERSION = 'rk-1.1.0-proposed';
export const ROYAL_KINETICS_CONFIG_VERSION = 'rk-curves-2026.12.23-c3';

export type Easing = 'linear' | 'ease_in' | 'ease_out' | 'ease_in_out';
export type AspectRatio = '9:16' | '16:9';
export type AnchorName = 'center' | 'upper-third' | 'lower-third' | 'left-half' | 'right-half';
export type AssemblyLevel = 'word' | 'character';
export type Depth = 'front' | 'behind_subject';

export class RoyalKineticsError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(`${code}: ${message}`);
    this.name = 'RoyalKineticsError';
  }
}

export interface Keyframe {
  tMs: number;
  x: number; // layer centre, canvas px
  y: number;
  scale: number;
  opacity: number;
  rotationDeg: number;
  /** Interpolation from this keyframe to the next one. */
  easing: Easing;
}

export interface PresetDefinition {
  id: RoyalKineticsPresetId;
  name: string;
  motionProfile: string; // Contract 29 open code
  version: string;
  behavior: string; // the acceptance behaviour from ORR-BRAND-IMPL-001 §3.3
}

export const ROYAL_KINETICS_PRESETS: Record<RoyalKineticsPresetId, PresetDefinition> = {
  'RK-01': { id: 'RK-01', name: 'Royal Rise', motionProfile: 'RISE', version: '1.1.0-proposed', behavior: 'Stacked words rise from below into frame, settle and fade without obscuring the exit.' },
  'RK-02': { id: 'RK-02', name: 'Royal Descent', motionProfile: 'DESCENT', version: '1.1.0-proposed', behavior: 'Words slide from above into a balanced composition and resolve/fade; no clipping at the hold.' },
  'RK-03': { id: 'RK-03', name: 'Royal Drift', motionProfile: 'DRIFT', version: '1.1.0-proposed', behavior: 'Mid-ground words drift across frame and are gone before the far safe edge.' },
  'RK-04': { id: 'RK-04', name: 'Royal Assembly', motionProfile: 'ASSEMBLE', version: '1.1.0-proposed', behavior: 'Words (foundational) or letters (advanced) assemble into a readable stacked composition and hold.' },
  'RK-05': { id: 'RK-05', name: 'Royal Float', motionProfile: 'FLOAT', version: '1.1.0-proposed', behavior: 'Words hover with bounded drift and scale variation, soft enter and exit.' },
  'RK-06': { id: 'RK-06', name: 'Royal Immersion', motionProfile: 'IMMERSE', version: '1.1.0-proposed', behavior: 'Lettering sits in the mid-ground behind the subject on a shot-specific cutout.' }
};

/** The only fallback for an Immersion that cannot be built. It is never labelled Immersion. */
export const FOREGROUND_TITLE_FALLBACK = { id: 'FG-TITLE', name: 'Foreground title', motionProfile: 'FADE', fallbackOf: 'RK-06' } as const;

// --- PROVISIONAL curves (lerp over intensity); px values are for a 1920 px long side ----------

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const r1 = (n: number) => Math.round(n * 10) / 10;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

export const CURVES = {
  RISE: { travelPx: [60, 180], scaleFrom: [0.98, 0.9], enterMs: [600, 1100] },
  DESCENT: { travelPx: [60, 180], scaleFrom: [1.02, 1.1], enterMs: [600, 1100] },
  DRIFT: { pxPerSec: [10, 45], scaleTo: [1.01, 1.05], fadeInMs: [500, 400] },
  ASSEMBLE: { scatterPx: [120, 420], rotDeg: [4, 24], enterMs: [700, 1400], staggerMs: [40, 120] },
  FLOAT: { ampPx: [4, 18], periodMs: [2600, 1600], scaleAmp: [0.004, 0.012], fadeInMs: [600, 500] },
  IMMERSE: { fadeInMs: [700, 500] },
  exitMs: 450,
  minHoldMs: 400
} as const;

// --- canvas, safe zones and layout --------------------------------------------------------

export interface SafeZone {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface Canvas {
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  fps: number;
  /** A brand profile's own safe margins for this aspect, when it sets them; else SAFE_ZONES. */
  safeZone?: SafeZone;
}

export function canvasFor(aspectRatio: AspectRatio, fps = 30, safeZone?: SafeZone): Canvas {
  const base = aspectRatio === '9:16' ? { aspectRatio, width: 1080, height: 1920, fps } : { aspectRatio, width: 1920, height: 1080, fps };
  return safeZone ? { ...base, safeZone: { ...safeZone } } : base;
}

/** PROVISIONAL safe margins as fractions of the frame. Portrait keeps the bottom clear of platform
 * UI (captions, buttons); landscape uses a uniform title-safe margin. */
export const SAFE_ZONES: Record<AspectRatio, SafeZone> = {
  '9:16': { top: 0.1, bottom: 0.22, left: 0.06, right: 0.06 },
  '16:9': { top: 0.07, bottom: 0.1, left: 0.06, right: 0.06 }
};

export function safeRect(canvas: Canvas) {
  const z = canvas.safeZone ?? SAFE_ZONES[canvas.aspectRatio];
  return {
    left: canvas.width * z.left,
    right: canvas.width * (1 - z.right),
    top: canvas.height * z.top,
    bottom: canvas.height * (1 - z.bottom)
  };
}

/** x and span are fractions of the safe rectangle's width (so asymmetric safe margins keep titles
 * inside them); y is a fraction of the frame height. The half anchors keep a title in one half of
 * the safe width, e.g. to leave the other half clear for end-screen elements. */
const ANCHORS: Record<AnchorName, { x: number; y: number; span: number }> = {
  center: { x: 0.5, y: 0.46, span: 1 },
  'upper-third': { x: 0.5, y: 0.3, span: 1 },
  'lower-third': { x: 0.5, y: 0.64, span: 1 },
  'left-half': { x: 0.25, y: 0.46, span: 0.5 },
  'right-half': { x: 0.75, y: 0.46, span: 0.5 }
};

/** For the half anchors, the title's whole safe area becomes that half of the safe rectangle, so
 * every later check (fit, Drift travel, frame-by-frame safe zone) keeps it there. Other anchors are
 * returned unchanged. */
export function narrowForAnchor(canvas: Canvas, anchor: AnchorName): { canvas: Canvas; anchor: AnchorName } {
  if (anchor !== 'left-half' && anchor !== 'right-half') return { canvas, anchor };
  const z = canvas.safeZone ?? SAFE_ZONES[canvas.aspectRatio];
  const safe = safeRect(canvas);
  const midFrac = (safe.left + safe.right) / 2 / canvas.width;
  const safeZone = anchor === 'left-half' ? { ...z, right: 1 - midFrac } : { ...z, left: midFrac };
  return { canvas: { ...canvas, safeZone }, anchor: 'center' };
}

export interface StackLine {
  text: string;
  size: 'large' | 'small';
}

export interface LayoutLayer {
  id: string;
  text: string;
  line: number;
  sizePx: number;
  /** Estimated box from the profile's average advance width; the operator verifies in-app. */
  widthPx: number;
  heightPx: number;
  x: number; // centre
  y: number;
  /** 1 when the stack fits the safe width as designed; < 1 when it was shrunk to fit. */
  fitScale: number;
}

/** PROVISIONAL typographic ratios for stacked mixed-size compositions. */
export const TYPOGRAPHY = {
  largeOfShortSide: 0.15,
  smallOfLarge: 0.45,
  capHeightEm: 0.7,
  lineGapOfLarge: 0.16,
  trackingEm: 0.02,
  strokeOfSize: 0.045,
  /** Safety factor on the average-advance width estimate. The synthetic glyph-accurate renderer
   * measured the estimate up to ~8 % low on Montserrat Black words (e.g. "MORNING"); 1.1 covers it
   * until exact metrics from an approved font file replace the estimate. PROVISIONAL. */
  widthEstimateMargin: 1.1
};

/** Outline width for a given type size, inside the brand's stroke limits. */
export function strokeWidthFor(profile: BrandStyleProfile, sizePx: number): number {
  return Math.min(profile.stroke.maxWidthPx, Math.max(profile.stroke.minWidthPx, Math.round(sizePx * TYPOGRAPHY.strokeOfSize)));
}

export function layoutStack(
  lines: StackLine[],
  profile: BrandStyleProfile,
  canvas: Canvas,
  anchor: AnchorName,
  level: AssemblyLevel = 'word',
  /** Fraction of the safe width the widest line may use (presets that grow or travel need room). */
  fitFraction = 1
): LayoutLayer[] {
  if (lines.length === 0) throw new RoyalKineticsError('EMPTY_COMPOSITION', 'at least one line is required');
  const shortSide = Math.min(canvas.width, canvas.height);
  const advance = profile.display.avgCapAdvanceEm + TYPOGRAPHY.trackingEm;
  const measure = (fit: number) => {
    const large = Math.round(shortSide * TYPOGRAPHY.largeOfShortSide * fit);
    const small = Math.round(large * TYPOGRAPHY.smallOfLarge);
    return lines.map((l) => {
      const text = l.text.trim().toUpperCase();
      if (!text) throw new RoyalKineticsError('EMPTY_LINE', 'stack lines must contain text');
      const sizePx = l.size === 'large' ? large : small;
      const stroke = 2 * strokeWidthFor(profile, sizePx); // the outline sits outside the glyphs
      return {
        text,
        sizePx,
        large,
        widthPx: text.length * advance * sizePx * TYPOGRAPHY.widthEstimateMargin + stroke,
        heightPx: sizePx * TYPOGRAPHY.capHeightEm + stroke
      };
    });
  };
  // Adaptive fit: shrink the whole stack (keeping its large/small ratio) until the widest line fits
  // the safe width. Deterministic; the factor is reported on every layer. Royal Drift needs room to
  // travel, so it is fitted separately by its own exit rule.
  const safe = safeRect(canvas);
  const a = ANCHORS[anchor];
  if (!a) throw new RoyalKineticsError('UNKNOWN_ANCHOR', `"${anchor}" is not a layout anchor`);
  let fitScale = 1;
  let measured = measure(1);
  const widest = Math.max(...measured.map((m) => m.widthPx));
  const safeWidth = (safe.right - safe.left) * a.span * fitFraction;
  if (widest > safeWidth) {
    // Start from the proportional estimate, then step down: size and stroke rounding are not linear.
    fitScale = Math.floor((safeWidth / widest) * 1000) / 1000;
    measured = measure(fitScale);
    while (Math.max(...measured.map((m) => m.widthPx)) > safeWidth && fitScale > 0.3) {
      fitScale = Math.round((fitScale - 0.005) * 1000) / 1000;
      measured = measure(fitScale);
    }
    if (Math.max(...measured.map((m) => m.widthPx)) > safeWidth) {
      throw new RoyalKineticsError('LAYOUT_UNFITTABLE', 'the widest line cannot fit the safe width at a readable size');
    }
  }
  const large = measured[0].large;
  const gap = large * TYPOGRAPHY.lineGapOfLarge;
  const totalH = measured.reduce((s, m) => s + m.heightPx, 0) + gap * (measured.length - 1);
  if (totalH > safe.bottom - safe.top) {
    throw new RoyalKineticsError('LAYOUT_TOO_TALL', `${measured.length} stacked lines (${Math.round(totalH)}px) exceed the safe height`);
  }
  let cursor = canvas.height * a.y - totalH / 2;
  const cx = safe.left + (safe.right - safe.left) * a.x;

  const layers: LayoutLayer[] = [];
  measured.forEach((m, line) => {
    const y = cursor + m.heightPx / 2;
    cursor += m.heightPx + gap;
    if (level === 'word') {
      layers.push({ id: `L${line + 1}`, text: m.text, line, sizePx: m.sizePx, widthPx: r1(m.widthPx), heightPx: r1(m.heightPx), x: r1(cx), y: r1(y), fitScale });
      return;
    }
    const stroke = 2 * strokeWidthFor(profile, m.sizePx);
    const pitch = advance * m.sizePx * TYPOGRAPHY.widthEstimateMargin;
    const charW = pitch + stroke; // each character box carries its own outline
    const startX = cx - (pitch * m.text.length) / 2 + pitch / 2;
    [...m.text].forEach((ch, i) => {
      if (ch === ' ') return;
      layers.push({ id: `L${line + 1}C${i + 1}`, text: ch, line, sizePx: m.sizePx, widthPx: r1(charW), heightPx: r1(m.heightPx), x: r1(startX + i * pitch), y: r1(y), fitScale });
    });
  });
  return layers;
}

/** Room each preset needs inside the safe width: Drift travels and grows, Float breathes. */
export const PRESET_FIT_FRACTION: Record<RoyalKineticsPresetId, number> = {
  'RK-01': 1,
  'RK-02': 1,
  'RK-03': 0.8,
  'RK-04': 1,
  'RK-05': 0.985,
  'RK-06': 1
};

// --- keyframe sampling ----------------------------------------------------------------

function ease(e: Easing, t: number): number {
  switch (e) {
    case 'linear':
      return t;
    case 'ease_in':
      return t * t;
    case 'ease_out':
      return 1 - (1 - t) * (1 - t);
    case 'ease_in_out':
      return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
  }
}

export function sampleKeyframes(kfs: Keyframe[], tMs: number): Omit<Keyframe, 'easing' | 'tMs'> {
  if (kfs.length === 0) throw new RoyalKineticsError('NO_KEYFRAMES', 'layer has no keyframes');
  if (tMs <= kfs[0].tMs) return { x: kfs[0].x, y: kfs[0].y, scale: kfs[0].scale, opacity: kfs[0].opacity, rotationDeg: kfs[0].rotationDeg };
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (tMs <= b.tMs) {
      const t = b.tMs === a.tMs ? 1 : ease(a.easing, (tMs - a.tMs) / (b.tMs - a.tMs));
      return {
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        scale: lerp(a.scale, b.scale, t),
        opacity: lerp(a.opacity, b.opacity, t),
        rotationDeg: lerp(a.rotationDeg, b.rotationDeg, t)
      };
    }
  }
  const z = kfs[kfs.length - 1];
  return { x: z.x, y: z.y, scale: z.scale, opacity: z.opacity, rotationDeg: z.rotationDeg };
}

// --- preset compilation ------------------------------------------------------------

export interface KineticsInput {
  presetId: RoyalKineticsPresetId;
  /** Normalized motion intensity [0,1] (from the event's `animationIntensity`). */
  intensity: number;
  durationMs: number;
  layers: LayoutLayer[];
  canvas: Canvas;
  profile: BrandStyleProfile;
  depth?: Depth;
}

export interface CompiledLayer {
  layerId: string;
  keyframes: Keyframe[];
}

export interface KineticsResult {
  presetId: RoyalKineticsPresetId;
  standardVersion: string;
  configVersion: string;
  intensity: number;
  intensityClampedFrom: number | null;
  layers: CompiledLayer[];
  clamps: { layerId: string; field: string; from: number; to: number }[];
}

const kf = (tMs: number, x: number, y: number, scale: number, opacity: number, rotationDeg: number, easing: Easing): Keyframe => ({
  tMs: Math.round(tMs),
  x: r1(x),
  y: r1(y),
  scale: r4(scale),
  opacity: r3(opacity),
  rotationDeg: r1(rotationDeg),
  easing
});

/** Axis-aligned half extents of a w×h box rotated by `deg`. */
export function rotatedHalfExtents(w: number, h: number, deg: number): { hw: number; hh: number } {
  const a = (Math.abs(deg) * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  return { hw: (w * c + h * s) / 2, hh: (w * s + h * c) / 2 };
}

/** Deterministic scatter direction for assembly unit `i`: golden-angle spiral, no randomness. */
function scatterVector(i: number): { dx: number; dy: number } {
  const angle = ((i * 137.508 + 90) * Math.PI) / 180;
  return { dx: Math.cos(angle), dy: Math.sin(angle) };
}

export function compileRoyalKinetics(input: KineticsInput): KineticsResult {
  const { presetId, durationMs, layers, canvas, profile } = input;
  if (!ROYAL_KINETICS_PRESETS[presetId]) throw new RoyalKineticsError('UNKNOWN_PRESET', `"${presetId}" is not a Royal Kinetics preset`);
  if (!profile.royalKinetics.allowedPresets.includes(presetId)) {
    throw new RoyalKineticsError('PRESET_NOT_ALLOWED_FOR_BRAND', `${presetId} is not allowed by ${profile.ref}`);
  }
  if (!Number.isInteger(durationMs) || durationMs <= 0) throw new RoyalKineticsError('INVALID_DURATION', `durationMs must be a positive integer, got ${durationMs}`);
  if (!(input.intensity >= 0 && input.intensity <= 1)) throw new RoyalKineticsError('INVALID_INTENSITY', `intensity must be in [0,1], got ${input.intensity}`);
  const depth = input.depth ?? 'front';
  if (depth === 'behind_subject' && presetId !== 'RK-06') {
    throw new RoyalKineticsError('DEPTH_REQUIRES_IMMERSION', 'behind_subject depth is only valid for RK-06 Royal Immersion');
  }

  const ceiling = profile.motionIntensityCeiling;
  const i = Math.min(input.intensity, ceiling);
  const intensityClampedFrom = input.intensity > ceiling ? input.intensity : null;
  const pxScale = Math.max(canvas.width, canvas.height) / 1920;
  const exitMs = CURVES.exitMs;
  const clamps: KineticsResult['clamps'] = [];

  const needs = (enterMs: number) => {
    if (enterMs + CURVES.minHoldMs + exitMs > durationMs) {
      throw new RoyalKineticsError(
        'DURATION_TOO_SHORT',
        `${presetId} needs ${Math.round(enterMs + CURVES.minHoldMs + exitMs)}ms (enter + hold + exit), event is ${durationMs}ms`
      );
    }
  };
  const end = durationMs;
  const exitStart = end - exitMs;

  let compiled: CompiledLayer[];
  switch (presetId) {
    case 'RK-01':
    case 'RK-02': {
      const c = presetId === 'RK-01' ? CURVES.RISE : CURVES.DESCENT;
      const enterMs = lerp(c.enterMs[0], c.enterMs[1], i);
      needs(enterMs);
      const travel = lerp(c.travelPx[0], c.travelPx[1], i) * pxScale * (presetId === 'RK-01' ? 1 : -1);
      const scaleFrom = lerp(c.scaleFrom[0], c.scaleFrom[1], i);
      compiled = layers.map((l) => ({
        layerId: l.id,
        keyframes: [
          kf(0, l.x, l.y + travel, scaleFrom, 0, 0, 'ease_out'),
          kf(enterMs, l.x, l.y, 1, 1, 0, 'linear'),
          kf(exitStart, l.x, l.y, 1, 1, 0, 'ease_in'),
          kf(end, l.x, l.y, 1, 0, 0, 'linear') // fade in place: the exit never moves over the frame
        ]
      }));
      break;
    }
    case 'RK-03': {
      const c = CURVES.DRIFT;
      const fadeIn = lerp(c.fadeInMs[0], c.fadeInMs[1], i);
      needs(fadeIn);
      const safe = safeRect(canvas);
      const scaleTo = lerp(c.scaleTo[0], c.scaleTo[1], i);
      const requested = lerp(c.pxPerSec[0], c.pxPerSec[1], i) * pxScale * (durationMs / 1000);
      compiled = layers.map((l) => {
        // The drift is centred on the layer's anchor. Both the trailing edge at the first visible
        // frame and the leading edge at the last visible frame must stay inside the safe margins,
        // so the travel is clamped deterministically (never left to the renderer).
        const halfW = (l.widthPx * scaleTo) / 2;
        if (l.widthPx * scaleTo > safe.right - safe.left) {
          throw new RoyalKineticsError('DRIFT_EXIT_UNSATISFIABLE', `layer ${l.id} (${l.widthPx}px) is wider than the safe area`);
        }
        const available = 2 * Math.min(l.x - halfW - safe.left, safe.right - halfW - l.x);
        let travel = requested;
        if (available < requested) {
          travel = Math.max(0, available);
          clamps.push({ layerId: l.id, field: 'travelPx', from: r1(requested), to: r1(travel) });
        }
        const x0 = l.x - travel / 2;
        const xAt = (t: number) => x0 + (travel * t) / durationMs;
        return {
          layerId: l.id,
          keyframes: [
            kf(0, x0, l.y, 1, 0, 0, 'linear'),
            kf(fadeIn, xAt(fadeIn), l.y, lerp(1, scaleTo, fadeIn / durationMs), 1, 0, 'linear'),
            kf(exitStart, xAt(exitStart), l.y, lerp(1, scaleTo, exitStart / durationMs), 1, 0, 'linear'),
            kf(end, x0 + travel, l.y, scaleTo, 0, 0, 'linear')
          ]
        };
      });
      break;
    }
    case 'RK-04': {
      const c = CURVES.ASSEMBLE;
      const unitMs = lerp(c.enterMs[0], c.enterMs[1], i);
      const stagger = lerp(c.staggerMs[0], c.staggerMs[1], i);
      const enterMs = unitMs + stagger * (layers.length - 1);
      needs(enterMs);
      const scatter = lerp(c.scatterPx[0], c.scatterPx[1], i) * pxScale;
      const rot = lerp(c.rotDeg[0], c.rotDeg[1], i);
      compiled = layers.map((l, idx) => {
        const v = scatterVector(idx);
        const t0 = stagger * idx;
        // Scattered units become fully opaque shortly before they settle, so the whole path must stay
        // inside the safe rectangle (which also keeps it off the canvas edge): limit the scatter
        // distance per unit and record the clamp (deterministic, never left to the renderer).
        const { hw, hh } = rotatedHalfExtents(l.widthPx * 0.9, l.heightPx * 0.9, rot); // rotated start box
        const sr = safeRect(canvas);
        const limit = (pos: number, half: number, lo: number, hi: number, d: number) =>
          d > 0 ? (hi - pos - half) / d : d < 0 ? (pos - half - lo) / -d : Infinity;
        const maxScatter = Math.max(0, Math.min(limit(l.x, hw, sr.left, sr.right, v.dx), limit(l.y, hh, sr.top, sr.bottom, v.dy)));
        let scatterUnit = scatter;
        if (maxScatter < scatter) {
          scatterUnit = maxScatter;
          clamps.push({ layerId: l.id, field: 'scatterPx', from: r1(scatter), to: r1(maxScatter) });
        }
        return {
          layerId: l.id,
          keyframes: [
            kf(0, l.x + v.dx * scatterUnit, l.y + v.dy * scatterUnit, 0.9, 0, idx % 2 === 0 ? rot : -rot, 'linear'),
            kf(t0, l.x + v.dx * scatterUnit, l.y + v.dy * scatterUnit, 0.9, 0, idx % 2 === 0 ? rot : -rot, 'ease_out'),
            kf(t0 + unitMs, l.x, l.y, 1, 1, 0, 'linear'),
            kf(exitStart, l.x, l.y, 1, 1, 0, 'ease_in'),
            kf(end, l.x, l.y, 1, 0, 0, 'linear')
          ]
        };
      });
      break;
    }
    case 'RK-05': {
      const c = CURVES.FLOAT;
      const fadeIn = lerp(c.fadeInMs[0], c.fadeInMs[1], i);
      needs(fadeIn);
      const amp = lerp(c.ampPx[0], c.ampPx[1], i) * pxScale;
      const period = lerp(c.periodMs[0], c.periodMs[1], i);
      const sAmp = lerp(c.scaleAmp[0], c.scaleAmp[1], i);
      // The stack floats as one unit around its anchor (ORR v1.0 §10: "±1.5% vertical drift around
      // anchor"). Counter-floating lines closed the gap between neighbours until they touched.
      compiled = layers.map((l) => {
        const phase = 1;
        const frames: Keyframe[] = [kf(0, l.x, l.y, 1, 0, 0, 'ease_out')];
        const quarter = period / 4;
        let q = 1;
        for (let t = fadeIn; t < exitStart; t = fadeIn + quarter * q++) {
          const s = [0, 1, 0, -1][(q - 1) % 4] * phase;
          frames.push(kf(t, l.x, l.y - s * amp, 1 + s * sAmp, 1, 0, 'ease_in_out'));
        }
        frames.push(kf(exitStart, l.x, l.y, 1, 1, 0, 'ease_in'));
        frames.push(kf(end, l.x, l.y, 1, 0, 0, 'linear'));
        return { layerId: l.id, keyframes: frames };
      });
      break;
    }
    case 'RK-06': {
      const fadeIn = lerp(CURVES.IMMERSE.fadeInMs[0], CURVES.IMMERSE.fadeInMs[1], i);
      needs(fadeIn);
      compiled = layers.map((l) => ({
        layerId: l.id,
        keyframes: [
          kf(0, l.x, l.y, 0.98, 0, 0, 'ease_out'),
          kf(fadeIn, l.x, l.y, 1, 1, 0, 'linear'),
          kf(exitStart, l.x, l.y, 1, 1, 0, 'ease_in'),
          kf(end, l.x, l.y, 1, 0, 0, 'linear')
        ]
      }));
      break;
    }
  }

  for (const layer of compiled) assertKeyframeOrder(layer, durationMs);
  return {
    presetId,
    standardVersion: ROYAL_KINETICS_STANDARD_VERSION,
    configVersion: ROYAL_KINETICS_CONFIG_VERSION,
    intensity: r3(i),
    intensityClampedFrom,
    layers: compiled,
    clamps
  };
}

function assertKeyframeOrder(layer: CompiledLayer, durationMs: number): void {
  const k = layer.keyframes;
  for (let j = 0; j < k.length; j++) {
    if (k[j].tMs < 0 || k[j].tMs > durationMs) {
      throw new RoyalKineticsError('KEYFRAME_OUT_OF_BOUNDS', `${layer.layerId} keyframe at ${k[j].tMs}ms outside [0, ${durationMs}]`);
    }
    if (j > 0 && k[j].tMs < k[j - 1].tMs) {
      throw new RoyalKineticsError('KEYFRAME_ORDER', `${layer.layerId} keyframes are not time-ordered`);
    }
    if (k[j].opacity < 0 || k[j].opacity > 1 || k[j].scale <= 0) {
      throw new RoyalKineticsError('KEYFRAME_VALUE', `${layer.layerId} keyframe value out of range`);
    }
  }
  if (k[k.length - 1].tMs !== durationMs || k[k.length - 1].opacity !== 0) {
    throw new RoyalKineticsError('NO_CLEAN_EXIT', `${layer.layerId} must end fully transparent at ${durationMs}ms`);
  }
}

export interface SafeZoneViolation {
  layerId: string;
  tMs: number;
  edge: 'left' | 'right' | 'top' | 'bottom';
}

/** Frame-by-frame check. While a layer is fully visible (opacity >= 0.99) its scaled box must sit
 * inside the safe rectangle; while it is fading (0.01 < opacity < 0.99) it must at least never be
 * clipped by the canvas edge. Royal Drift is stricter: it must be inside the safe rectangle on every
 * visible frame (it must be gone before the far edge). Boxes are rotated with the layer. */
export function findSafeZoneViolations(
  result: KineticsResult,
  layout: LayoutLayer[],
  canvas: Canvas,
  durationMs: number,
  /** Hold every visible frame (fades included) to the safe rectangle, as Drift always is. */
  strictAll = false
): SafeZoneViolation[] {
  const safe = safeRect(canvas);
  const frame = { left: 0, right: canvas.width, top: 0, bottom: canvas.height };
  const strict = strictAll || result.presetId === 'RK-03';
  const byId = new Map(layout.map((l) => [l.id, l]));
  const step = 1000 / canvas.fps;
  const out: SafeZoneViolation[] = [];
  for (const layer of result.layers) {
    const box = byId.get(layer.layerId);
    if (!box) throw new RoyalKineticsError('LAYOUT_MISSING', `no layout box for layer ${layer.layerId}`);
    for (let f = 0; f * step <= durationMs; f++) {
      const t = f * step;
      const s = sampleKeyframes(layer.keyframes, t);
      if (s.opacity <= 0.01) continue;
      const r = strict || s.opacity >= 0.99 ? safe : frame;
      const { hw, hh } = rotatedHalfExtents(box.widthPx * s.scale, box.heightPx * s.scale, s.rotationDeg);
      const eps = 0.5;
      const edge =
        s.x - hw < r.left - eps ? 'left' : s.x + hw > r.right + eps ? 'right' : s.y - hh < r.top - eps ? 'top' : s.y + hh > r.bottom + eps ? 'bottom' : null;
      if (edge) {
        out.push({ layerId: layer.layerId, tMs: Math.round(t), edge });
        break;
      }
    }
  }
  return out;
}
