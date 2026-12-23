// Word Art — generic, versioned brand *style* profile (ORR-BRAND-IMPL-001, work package C2).
//
// PROPOSED (draft PR). Mirrors the `word-art/brand-profile.md` Amendment B proposal in
// rmg-piaar-system. This module is brand-independent: it defines the schema, validation and a
// strict versioned lookup. Brand values live in per-brand config under `./profiles/` and are
// never hard-coded into preset or compiler code. A profile is bound to the exact source revision
// it was transcribed from (repo + commit + manifest hash), so runtime never reads unversioned
// Notion or website data.
//
// Name note: `WordArtBrandProfile` in `./wordArt.js` is the Sprint 2 types-only transcription of
// the contract and stays untouched; this is the runtime-validated style profile the Royal Kinetics
// compiler consumes. Contract 12's `BrandKey` remains the only brand registry — a style profile
// references a BrandKey, it does not create one.

import { z } from 'zod';

const HEX = /^#[0-9A-F]{6}$/; // upper-case #RRGGBB only — no shorthand, no alpha, no case drift
const SHA256 = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{40}$/;
const PROFILE_REF = /^[a-z0-9][a-z0-9-]*@[1-9][0-9]*$/; // e.g. "orr@2" — always versioned

export type ApprovalStatus = 'approved' | 'proposed' | 'unapproved';
export type SpecialTextKind = 'name' | 'place' | 'day' | 'emphasis';

export const RK_PRESET_IDS = ['RK-01', 'RK-02', 'RK-03', 'RK-04', 'RK-05', 'RK-06'] as const;
export type RoyalKineticsPresetId = (typeof RK_PRESET_IDS)[number];

export const BrandStyleProfileSchema = z
  .object({
    contractVersion: z.string().min(1),
    ref: z.string().regex(PROFILE_REF, 'ref must be "<brandKey>@<version>"'),
    brandKey: z.string().min(1),
    version: z.number().int().positive(),
    status: z.enum(['proposed', 'approved', 'superseded']),
    /** Where every value below was transcribed from. Runtime never fetches it. */
    source: z
      .object({
        repo: z.string().min(1),
        commit: z.string().regex(GIT_SHA, 'commit must be a full 40-hex git sha'),
        manifestPath: z.string().min(1),
        manifestSha256: z.string().regex(SHA256),
        documents: z.array(z.object({ path: z.string().min(1), sha256: z.string().regex(SHA256) })).min(1)
      })
      .strict(),
    namedColors: z.record(z.string().min(1), z.string().regex(HEX, 'colors must be upper-case #RRGGBB')),
    palette: z.object({ permitted: z.array(z.string()).min(1), accent: z.array(z.string()) }).strict(),
    /** Gradients are recorded as their approved endpoints only. `solidFallback` must itself be an
     * approved named color — never a silently computed intermediate. */
    gradients: z
      .array(
        z
          .object({
            name: z.string().min(1),
            stops: z.array(z.string()).min(2),
            solidFallback: z.string().min(1),
            approval: z.enum(['approved', 'proposed', 'unapproved'])
          })
          .strict()
      )
      .default([]),
    display: z
      .object({
        family: z.string().min(1),
        weight: z.number().int().min(100).max(900),
        approval: z.enum(['approved', 'proposed', 'unapproved']),
        /** Exact font file evidence. Required before `approval` may be `approved`. */
        fontFile: z
          .object({ fileName: z.string().min(1), sha256: z.string().regex(SHA256), license: z.string().min(1) })
          .strict()
          .nullable(),
        /** Average advance width of an upper-case glyph in em, used only for deterministic layout
         * estimates in build sheets. PROVISIONAL — the operator verifies in-app. */
        avgCapAdvanceEm: z.number().positive().max(1.5)
      })
      .strict(),
    stroke: z
      .object({ allowed: z.boolean(), minWidthPx: z.number().min(0), maxWidthPx: z.number().positive() })
      .strict(),
    /** Ordered [fill, stroke] pairs, by color name. */
    reciprocalPairs: z.array(z.tuple([z.string(), z.string()])).default([]),
    transparentBackgroundDefault: z.boolean(),
    /** Minimum WCAG contrast ratio between a layer's fill and its stroke. PROVISIONAL. */
    minFillStrokeContrast: z.number().min(1).max(21),
    /** Minimum estimated contrast of the stroke against the footage behind it. PROVISIONAL. */
    minFootageContrast: z.number().min(1).max(21),
    motionIntensityCeiling: z.number().min(0).max(1),
    /** Optional per-aspect safe margins (fractions of the frame) from the brand's own standard;
     * aspects left out use the shared defaults. */
    safeZones: z
      .object({
        '9:16': z.object({ top: z.number().min(0).max(0.45), bottom: z.number().min(0).max(0.45), left: z.number().min(0).max(0.45), right: z.number().min(0).max(0.45) }).strict(),
        '16:9': z.object({ top: z.number().min(0).max(0.45), bottom: z.number().min(0).max(0.45), left: z.number().min(0).max(0.45), right: z.number().min(0).max(0.45) }).strict()
      })
      .partial()
      .strict()
      .optional(),
    royalKinetics: z
      .object({
        /** Feature gate. Defaults closed; a caller must also pass an explicit runtime flag. */
        enabled: z.boolean().default(false),
        allowedPresets: z.array(z.enum(RK_PRESET_IDS)),
        specialTextScope: z.array(z.enum(['name', 'place', 'day', 'emphasis'])).min(1)
      })
      .strict(),
    prohibited: z.array(z.string()).default([])
  })
  .strict()
  .superRefine((p, ctx) => {
    const known = new Set(Object.keys(p.namedColors));
    const need = (name: string, path: (string | number)[]) => {
      if (!known.has(name)) ctx.addIssue({ code: 'custom', path, message: `unknown color name "${name}"` });
    };
    p.palette.permitted.forEach((n, i) => need(n, ['palette', 'permitted', i]));
    p.palette.accent.forEach((n, i) => need(n, ['palette', 'accent', i]));
    p.gradients.forEach((g, i) => {
      g.stops.forEach((n, j) => need(n, ['gradients', i, 'stops', j]));
      need(g.solidFallback, ['gradients', i, 'solidFallback']);
    });
    p.reciprocalPairs.forEach(([fill, stroke], i) => {
      need(fill, ['reciprocalPairs', i, 0]);
      need(stroke, ['reciprocalPairs', i, 1]);
      if (fill === stroke) ctx.addIssue({ code: 'custom', path: ['reciprocalPairs', i], message: 'fill and stroke must differ' });
    });
    if (!p.ref.startsWith(`${p.brandKey}@`) || p.ref !== `${p.brandKey}@${p.version}`) {
      ctx.addIssue({ code: 'custom', path: ['ref'], message: `ref must equal "${p.brandKey}@${p.version}"` });
    }
    if (p.display.approval === 'approved' && !p.display.fontFile) {
      ctx.addIssue({ code: 'custom', path: ['display', 'fontFile'], message: 'an approved display face needs exact font file evidence' });
    }
    if (p.stroke.minWidthPx > p.stroke.maxWidthPx) {
      ctx.addIssue({ code: 'custom', path: ['stroke'], message: 'minWidthPx exceeds maxWidthPx' });
    }
  });

export type BrandStyleProfile = z.infer<typeof BrandStyleProfileSchema>;

export interface BrandProfileValidation {
  valid: boolean;
  data?: BrandStyleProfile;
  errors: string[];
}

export function validateBrandStyleProfile(candidate: unknown): BrandProfileValidation {
  const parsed = BrandStyleProfileSchema.safeParse(candidate);
  if (parsed.success) return { valid: true, data: parsed.data, errors: [] };
  return { valid: false, errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
}

/** Strict, versioned lookup. An unversioned key ("orr") or an unknown version is an error, not a
 * silent fallback to "latest". Profiles are validated once at registration. */
export class BrandStyleRegistry {
  private readonly byRef = new Map<string, BrandStyleProfile>();

  constructor(profiles: readonly unknown[]) {
    for (const candidate of profiles) {
      const result = validateBrandStyleProfile(candidate);
      if (!result.valid || !result.data) {
        throw new Error(`BrandStyleRegistry: invalid profile — ${result.errors.join('; ')}`);
      }
      if (this.byRef.has(result.data.ref)) throw new Error(`BrandStyleRegistry: duplicate profile "${result.data.ref}"`);
      this.byRef.set(result.data.ref, result.data);
    }
  }

  get(ref: string): BrandStyleProfile {
    if (!PROFILE_REF.test(ref)) throw new Error(`BrandStyleRegistry: "${ref}" is not a versioned profile ref`);
    const profile = this.byRef.get(ref);
    if (!profile) throw new Error(`BrandStyleRegistry: unknown profile "${ref}"`);
    if (profile.status === 'superseded') throw new Error(`BrandStyleRegistry: profile "${ref}" is superseded`);
    return profile;
  }

  refs(): string[] {
    return [...this.byRef.keys()].sort();
  }
}

export function resolveColor(profile: BrandStyleProfile, name: string): string {
  const hex = profile.namedColors[name];
  if (!hex) throw new Error(`resolveColor: profile "${profile.ref}" has no color "${name}"`);
  return hex;
}

/** WCAG 2.x relative luminance of an `#RRGGBB` color. */
export function relativeLuminance(hex: string): number {
  if (!HEX.test(hex.toUpperCase())) throw new Error(`relativeLuminance: "${hex}" is not #RRGGBB`);
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** Unrounded ratio — compare floors against this; round only for display. */
function ratio(la: number, lb: number): number {
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export const roundRatio = (r: number) => Math.round(r * 100) / 100;

export function contrastRatio(hexA: string, hexB: string): number {
  return ratio(relativeLuminance(hexA), relativeLuminance(hexB));
}

/** Contrast of a color against footage, given the footage's mean relative luminance (0..1) from a
 * `VisualAnalysis.backgroundLuma` reading. An estimate — Gate 3/4 still review real frames. */
export function contrastAgainstLuma(hex: string, backgroundLuma: number): number {
  if (backgroundLuma < 0 || backgroundLuma > 1) throw new Error('contrastAgainstLuma: luma must be in [0,1]');
  return ratio(relativeLuminance(hex), backgroundLuma);
}

export type FontReleaseStatus = 'release-ready' | 'blocked:font-unapproved' | 'blocked:font-file-missing';

/** A build sheet may be drafted with a proposed face, but nothing is release-ready until the exact
 * file is evidenced and the face is approved. */
export function fontReleaseStatus(profile: BrandStyleProfile): FontReleaseStatus {
  if (!profile.display.fontFile) return 'blocked:font-file-missing';
  if (profile.display.approval !== 'approved') return 'blocked:font-unapproved';
  return 'release-ready';
}

/** Feature gate: closed unless the profile enables Royal Kinetics *and* the caller passes an
 * explicit per-brand runtime flag. Either one alone keeps it closed. */
export function isRoyalKineticsEnabled(
  profile: BrandStyleProfile,
  flags: { royalKinetics?: Record<string, boolean> } | undefined
): boolean {
  return profile.royalKinetics.enabled === true && flags?.royalKinetics?.[profile.brandKey] === true;
}
