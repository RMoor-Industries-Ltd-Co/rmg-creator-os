// ORR-BRAND-IMPL-001 C2 acceptance suite — deterministic, credential-free, synthetic only.
// Mirrors the "Contract and compiler" checklist in ORR-BRAND-IMPLEMENTATION-DIRECTIVE.md §7.
import { describe, it, expect } from 'vitest';
import type { WordArtEvent } from '../src/wordArt.js';
import {
  BrandStyleRegistry,
  contrastRatio,
  fontReleaseStatus,
  isRoyalKineticsEnabled,
  RK_PRESET_IDS,
  validateBrandStyleProfile,
  type BrandStyleProfile,
  type RoyalKineticsPresetId
} from '../src/wordArt.brand.js';
import { CAPCUT_CAPABILITY_MANIFEST, NULL_CAPABILITY_MANIFEST, checkPresetCapability } from '../src/wordArt.capabilities.js';
import {
  canvasFor,
  compileRoyalKinetics,
  findSafeZoneViolations,
  layoutStack,
  safeRect,
  sampleKeyframes,
  RoyalKineticsError
} from '../src/wordArt.kinetics.js';
import { compileOperatorBuildSheet, type BuildSheetInput } from '../src/wordArt.buildSheet.js';
import { ORR_BRAND_STYLE_PROFILE_V2, ORR_BRAND_STYLE_PROFILE_V3, ORR_V1_SOURCE_COMMIT } from '../src/profiles/orr.js';

const ORR = ORR_BRAND_STYLE_PROFILE_V2;
const OPEN = { royalKinetics: { orr: true } };

/** A neutral, made-up brand: proves the framework needs nothing from ORR. */
const NEUTRAL: BrandStyleProfile = {
  ...ORR,
  ref: 'testbrand@1',
  brandKey: 'testbrand',
  version: 1,
  source: { ...ORR.source, repo: 'example/testbrand', commit: '0'.repeat(40), documents: [{ path: 'brand.md', sha256: '1'.repeat(64) }] },
  namedColors: { ink: '#111111', paper: '#FAFAFA' },
  palette: { permitted: ['ink', 'paper'], accent: [] },
  gradients: [],
  display: { family: 'Inter', weight: 800, approval: 'approved', fontFile: { fileName: 'Inter.ttf', sha256: '2'.repeat(64), license: 'OFL-1.1' }, avgCapAdvanceEm: 0.7 },
  reciprocalPairs: [['ink', 'paper'], ['paper', 'ink']],
  royalKinetics: { enabled: true, allowedPresets: ['RK-01', 'RK-03'], specialTextScope: ['emphasis'] }
};

function event(overrides: Partial<WordArtEvent> = {}): WordArtEvent {
  return {
    contractVersion: '1.0.0',
    id: 'wae_synth_1',
    planId: 'wap_synth',
    sourceAssetId: 'synthetic:neutral-gradient-01',
    sourceTranscriptRef: 'synthetic:seg-1',
    seq: 0,
    startMs: 4000,
    durationMs: 3200,
    phrase: 'Day One Miami',
    tokens: [],
    emphasisTokenIndexes: [0],
    rhetoricalRole: 'day-card',
    heroScore: 0.9,
    importance: 'cinematic',
    confidence: 1,
    reasonCode: 'USER_ENABLED_SPECIAL_TEXT',
    primitive: 'ARCHITECT',
    motionProfile: 'RISE',
    brandProfile: 'orr@2',
    typography: { profileRef: 'orr/display' },
    composition: { anchor: 'center' },
    animationIntensity: { motion: 0.6 },
    rendererReqs: [],
    state: 'PROPOSED',
    provenance: {},
    ...overrides
  };
}

const APPROVED = { gate: 'gate1_creative' as const, targetId: 'wae_synth_1', decision: 'approved' as const, decidedBy: 'fixture:synthetic' };

function input(overrides: Partial<BuildSheetInput> = {}): BuildSheetInput {
  return {
    event: event({ motionProfile: overrides.presetId ?? 'RK-01' }),
    profile: ORR,
    presetId: 'RK-01',
    lines: [
      { text: 'Day One', size: 'small' },
      { text: 'Miami', size: 'large' }
    ],
    aspectRatio: '9:16',
    anchor: 'center',
    variant: 'A',
    provider: 'capcut',
    executionKind: 'operator',
    mode: 'preview',
    manifest: CAPCUT_CAPABILITY_MANIFEST,
    flags: OPEN,
    specialText: { kind: 'day', userEnabled: true },
    gate1: APPROVED,
    synthetic: true,
    footage: { backgroundLuma: 0.35 },
    source: { episode: 'synthetic-e00', segment: 's01' },
    ...overrides
  };
}

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof RoyalKineticsError ? e.code : `non-rk:${(e as Error).message}`;
  }
  return 'no-error';
};

describe('brand style profile', () => {
  it('ORR orr@2 validates and is pinned to the PR #123 baseline', () => {
    const r = validateBrandStyleProfile(ORR);
    expect(r.errors).toEqual([]);
    expect(ORR.source.commit).toBe('b008ceb3d2cd3f31cec1f94a5ac6a0096a80eb28');
    expect(ORR.namedColors).toEqual({ evergreen: '#051913', royalGoldHighlight: '#E8BC5E', royalGoldShadow: '#C99330' });
  });

  it('versioned lookup only: unversioned, unknown and superseded refs are rejected', () => {
    const reg = new BrandStyleRegistry([ORR, NEUTRAL, { ...ORR, ref: 'orr@1', version: 1, status: 'superseded' }]);
    expect(reg.get('orr@2').namedColors.evergreen).toBe('#051913');
    expect(() => reg.get('orr')).toThrow(/not a versioned profile ref/);
    expect(() => reg.get('orr@9')).toThrow(/unknown profile/);
    expect(() => reg.get('orr@1')).toThrow(/superseded/);
    expect(reg.refs()).toEqual(['orr@1', 'orr@2', 'testbrand@1']);
  });

  it('rejects malformed colors, unknown color names, self-pairs and unevidenced approved fonts', () => {
    expect(validateBrandStyleProfile({ ...ORR, namedColors: { ...ORR.namedColors, evergreen: '#51913' } }).valid).toBe(false);
    expect(validateBrandStyleProfile({ ...ORR, namedColors: { ...ORR.namedColors, evergreen: '#05191a' } }).valid).toBe(false); // case drift
    expect(validateBrandStyleProfile({ ...ORR, reciprocalPairs: [['evergreen', 'ivory']] }).errors.join()).toMatch(/unknown color name "ivory"/);
    expect(validateBrandStyleProfile({ ...ORR, reciprocalPairs: [['evergreen', 'evergreen']] }).valid).toBe(false);
    expect(validateBrandStyleProfile({ ...ORR, display: { ...ORR.display, approval: 'approved' } }).errors.join()).toMatch(/exact font file evidence/);
    expect(validateBrandStyleProfile({ ...ORR, ref: 'orr@3' }).valid).toBe(false);
    expect(validateBrandStyleProfile({ ...ORR, gradients: [{ name: 'g', stops: ['evergreen', 'royalGoldShadow'], solidFallback: 'midGold', approval: 'proposed' }] }).valid).toBe(false);
  });

  it('reciprocal pairs meet the fill/stroke contrast floor', () => {
    expect(contrastRatio('#051913', '#E8BC5E')).toBeGreaterThanOrEqual(ORR.minFillStrokeContrast);
    expect(contrastRatio('#051913', '#C99330')).toBeGreaterThanOrEqual(ORR.minFillStrokeContrast);
  });

  it('font release is blocked while Montserrat Black 900 is only proposed', () => {
    expect(fontReleaseStatus(ORR)).toBe('blocked:font-file-missing');
    expect(fontReleaseStatus(NEUTRAL)).toBe('release-ready');
  });

  it('feature gate is closed unless profile and runtime flag both open it', () => {
    expect(isRoyalKineticsEnabled(ORR, undefined)).toBe(false);
    expect(isRoyalKineticsEnabled(ORR, { royalKinetics: { testbrand: true } })).toBe(false);
    expect(isRoyalKineticsEnabled({ ...ORR, royalKinetics: { ...ORR.royalKinetics, enabled: false } }, OPEN)).toBe(false);
    expect(isRoyalKineticsEnabled(ORR, OPEN)).toBe(true);
  });
});

describe('six Royal Kinetics presets', () => {
  for (const aspect of ['9:16', '16:9'] as const) {
    for (const id of RK_PRESET_IDS) {
      it(`${id} compiles on ${aspect}: ordered, bounded, clean exit, inside safe area`, () => {
        const canvas = canvasFor(aspect);
        const layout = layoutStack(
          [
            { text: 'Stay', size: 'small' },
            { text: 'Royal', size: 'large' }
          ],
          ORR,
          canvas,
          'center',
          id === 'RK-04' ? 'character' : 'word'
        );
        const r = compileRoyalKinetics({ presetId: id, intensity: 0.7, durationMs: 3600, layers: layout, canvas, profile: ORR, depth: id === 'RK-06' ? 'behind_subject' : 'front' });
        expect(r.layers).toHaveLength(layout.length);
        for (const l of r.layers) {
          expect(l.keyframes[0].opacity).toBe(0);
          expect(l.keyframes.at(-1)).toMatchObject({ tMs: 3600, opacity: 0 });
          for (let i = 1; i < l.keyframes.length; i++) expect(l.keyframes[i].tMs).toBeGreaterThanOrEqual(l.keyframes[i - 1].tMs);
          expect(Math.max(...l.keyframes.map((k) => k.opacity))).toBe(1);
        }
        expect(findSafeZoneViolations(r, layout, canvas, 3600)).toEqual([]);
      });
    }
  }

  it('the same intensity always yields identical keyframes; more intensity travels further', () => {
    const canvas = canvasFor('9:16');
    const layout = layoutStack([{ text: 'Royal', size: 'large' }], ORR, canvas, 'center');
    const at = (i: number) => compileRoyalKinetics({ presetId: 'RK-01', intensity: i, durationMs: 3000, layers: layout, canvas, profile: ORR });
    expect(at(0.5)).toEqual(at(0.5));
    const travel = (i: number) => at(i).layers[0].keyframes[0].y - layout[0].y;
    expect(travel(0.2)).toBeLessThan(travel(0.6));
  });

  it('caps intensity at the brand ceiling and records the clamp', () => {
    const canvas = canvasFor('9:16');
    const layout = layoutStack([{ text: 'Royal', size: 'large' }], ORR, canvas, 'center');
    const r = compileRoyalKinetics({ presetId: 'RK-05', intensity: 1, durationMs: 4000, layers: layout, canvas, profile: ORR });
    expect(r.intensity).toBe(0.85);
    expect(r.intensityClampedFrom).toBe(1);
  });

  it('Royal Drift is fully gone before its leading edge reaches the far safe margin', () => {
    const canvas = canvasFor('16:9');
    const layout = layoutStack([{ text: 'Antigua Bay', size: 'large' }], ORR, canvas, 'center');
    const r = compileRoyalKinetics({ presetId: 'RK-03', intensity: 0.85, durationMs: 8000, layers: layout, canvas, profile: ORR });
    const safe = safeRect(canvas);
    for (let t = 0; t <= 8000; t += 1000 / 30) {
      const s = sampleKeyframes(r.layers[0].keyframes, t);
      if (s.opacity > 0.01) expect(s.x + (layout[0].widthPx * s.scale) / 2).toBeLessThanOrEqual(safe.right + 0.5);
    }
    expect(r.clamps.length).toBe(1); // the requested travel was clamped deterministically
  });

  it('Royal Assembly never lets a fading, scattered unit be clipped by the frame', () => {
    const canvas = canvasFor('9:16');
    const layout = layoutStack([{ text: 'Grand', size: 'small' }, { text: 'Arrival', size: 'large' }], ORR, canvas, 'center');
    const r = compileRoyalKinetics({ presetId: 'RK-04', intensity: 0.6, durationMs: 3600, layers: layout, canvas, profile: ORR });
    expect(findSafeZoneViolations(r, layout, canvas, 3600)).toEqual([]);
    expect(r.clamps.some((c) => c.field === 'scatterPx')).toBe(true);
  });

  it('rotated Assembly units at the top of a landscape frame are never clipped', () => {
    const canvas = canvasFor('16:9');
    const layout = layoutStack([{ text: 'Grand', size: 'small' }, { text: 'Arrival', size: 'large' }], ORR, canvas, 'upper-third');
    const r = compileRoyalKinetics({ presetId: 'RK-04', intensity: 0.85, durationMs: 3600, layers: layout, canvas, profile: ORR });
    expect(findSafeZoneViolations(r, layout, canvas, 3600)).toEqual([]);
  });

  it('refuses stacks that cannot fit: too tall or too wide to stay readable', () => {
    const canvas = canvasFor('16:9');
    const six = Array.from({ length: 8 }, () => ({ text: 'Royal', size: 'large' as const }));
    expect(code(() => layoutStack(six, ORR, canvas, 'center'))).toBe('LAYOUT_TOO_TALL');
    expect(code(() => layoutStack([{ text: 'X'.repeat(80), size: 'large' }], ORR, canvas, 'center'))).toBe('LAYOUT_UNFITTABLE');
  });

  it('character-level Assembly is centred on the anchor', () => {
    const canvas = canvasFor('9:16');
    const chars = layoutStack([{ text: 'Royal', size: 'large' }], ORR, canvas, 'center', 'character');
    expect((chars[0].x + chars[chars.length - 1].x) / 2).toBeCloseTo(canvas.width / 2, 0);
  });

  it('Drift refuses a title wider than the safe area', () => {
    const canvas = canvasFor('9:16');
    const fitted = layoutStack([{ text: 'Harbour', size: 'large' }], ORR, canvas, 'center');
    const tooWide = fitted.map((l) => ({ ...l, widthPx: canvas.width })); // hand-built box, bypassing the fit
    expect(code(() => compileRoyalKinetics({ presetId: 'RK-03', intensity: 0.5, durationMs: 4000, layers: tooWide, canvas, profile: ORR }))).toBe('DRIFT_EXIT_UNSATISFIABLE');
    expect(code(() => layoutStack([{ text: 'Celebrity Ascent Fort Lauderdale', size: 'large' }], ORR, canvas, 'center'))).toBe('LAYOUT_UNFITTABLE');
  });

  it('rejects malformed motion input with diagnostics', () => {
    const canvas = canvasFor('9:16');
    const layout = layoutStack([{ text: 'Royal', size: 'large' }], ORR, canvas, 'center');
    const base = { durationMs: 3000, layers: layout, canvas, profile: ORR };
    expect(code(() => compileRoyalKinetics({ ...base, presetId: 'RK-09' as RoyalKineticsPresetId, intensity: 0.5 }))).toBe('UNKNOWN_PRESET');
    expect(code(() => compileRoyalKinetics({ ...base, presetId: 'RK-01', intensity: 1.2 }))).toBe('INVALID_INTENSITY');
    expect(code(() => compileRoyalKinetics({ ...base, presetId: 'RK-01', intensity: 0.5, durationMs: 900 }))).toBe('DURATION_TOO_SHORT');
    expect(code(() => compileRoyalKinetics({ ...base, presetId: 'RK-01', intensity: 0.5, depth: 'behind_subject' }))).toBe('DEPTH_REQUIRES_IMMERSION');
    expect(code(() => compileRoyalKinetics({ ...base, profile: NEUTRAL, presetId: 'RK-04', intensity: 0.5 }))).toBe('PRESET_NOT_ALLOWED_FOR_BRAND');
    expect(code(() => layoutStack([{ text: '  ', size: 'large' }], ORR, canvas, 'center'))).toBe('EMPTY_LINE');
  });
});

describe('capability manifest', () => {
  it('no CapCut preset is better than provisionally supported without desktop evidence', () => {
    for (const id of RK_PRESET_IDS) {
      expect(['provisionally supported', 'partially supported']).toContain(checkPresetCapability(CAPCUT_CAPABILITY_MANIFEST, id).class);
    }
    expect(checkPresetCapability(CAPCUT_CAPABILITY_MANIFEST, 'RK-06', { behindSubject: true }).class).toBe('partially supported');
    expect(checkPresetCapability(CAPCUT_CAPABILITY_MANIFEST, 'RK-06', { behindSubject: true, tracked: true }).class).toBe('unverified');
    expect(checkPresetCapability(CAPCUT_CAPABILITY_MANIFEST, 'RK-04', { characterLevel: true }).class).toBe('partially supported');
    expect(checkPresetCapability(NULL_CAPABILITY_MANIFEST, 'RK-06', { behindSubject: true }).class).toBe('supported');
  });
});

describe('operator build sheet', () => {
  it('compiles all six presets for both aspect ratios and both reciprocal variants (with Immersion fallback)', () => {
    for (const aspectRatio of ['9:16', '16:9'] as const) {
      for (const variant of ['A', 'B'] as const) {
        for (const presetId of RK_PRESET_IDS) {
          const s = compileOperatorBuildSheet(input({ presetId, aspectRatio, variant, approvedFallback: presetId === 'RK-06' ? 'foreground-title' : null }));
          expect(s.layers.length).toBeGreaterThan(0);
          expect(s.layers[0].fill).toBe(variant === 'A' ? '#051913' : '#E8BC5E');
          expect(s.layers[0].stroke).toBe(variant === 'A' ? '#E8BC5E' : '#051913');
          expect(s.publish).toBe(false);
          expect(s.accessibilityCaptions.track).toBe('independent');
        }
      }
    }
  });

  it('is deterministic: identical input gives an identical fingerprint; any change alters it', () => {
    const a = compileOperatorBuildSheet(input());
    const b = compileOperatorBuildSheet(input());
    expect(a).toEqual(b);
    expect(a.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(compileOperatorBuildSheet(input({ variant: 'B' })).fingerprint).not.toBe(a.fingerprint);
  });

  it('pins the brand source revision and keeps renderer identity out of the domain part', () => {
    const s = compileOperatorBuildSheet(input());
    expect(s.source).toMatchObject({ brandCommit: 'b008ceb3d2cd3f31cec1f94a5ac6a0096a80eb28', profileRef: 'orr@2' });
    expect(s.delivery).toMatchObject({ provider: 'capcut', projectRef: null, appVersion: null });
    expect(JSON.stringify({ ...s, delivery: null })).not.toMatch(/capcut\.com|draft_content/i);
    expect(code(() => compileOperatorBuildSheet(input({ event: event({ sourceAssetId: 'https://www.capcut.com/editor/123' }) })))).toBe('VENDOR_ARTIFACT_IN_DOMAIN');
    expect(code(() => compileOperatorBuildSheet(input({ event: event({ sourceTranscriptRef: 'draft_content.json' }) })))).toBe('VENDOR_ARTIFACT_IN_DOMAIN');
  });

  it('is never release-ready today and lists exactly why', () => {
    const s = compileOperatorBuildSheet(input());
    expect(s.release.ready).toBe(false);
    expect(s.release.blockers).toEqual(['FONT_FILE_UNVERIFIED', 'BRAND_PROFILE_NOT_APPROVED', 'CAPABILITY_NOT_DESKTOP_VERIFIED', 'SYNTHETIC_FIXTURE']);
    expect(code(() => compileOperatorBuildSheet(input({ mode: 'production' })))).toBe('NOT_RELEASE_READY');
  });

  it('flags missing or low footage contrast as release blockers', () => {
    expect(compileOperatorBuildSheet(input({ footage: null })).release.blockers).toContain('FOOTAGE_CONTRAST_UNVERIFIED');
    const dark = compileOperatorBuildSheet(input({ variant: 'A', footage: { backgroundLuma: 0.02 } }));
    expect(dark.contrast.footage).toBeGreaterThanOrEqual(3); // gold outline reads on dark footage
  });

  it('keeps every existing gate: closed feature gate, Gate 1 approval, rejection and mismatches', () => {
    expect(code(() => compileOperatorBuildSheet(input({ flags: undefined })))).toBe('FEATURE_GATE_CLOSED');
    const pending = compileOperatorBuildSheet(input({ gate1: null }));
    expect(pending).toMatchObject({ approvalState: 'awaiting_gate1', executable: false, lifecycle: 'proposed' });
    expect(pending.release.blockers).toContain('GATE1_NOT_APPROVED');
    expect(compileOperatorBuildSheet(input())).toMatchObject({ approvalState: 'gate1_approved', executable: true, lifecycle: 'awaiting_operator' });
    expect(code(() => compileOperatorBuildSheet(input({ gate1: { ...APPROVED, decision: 'rejected' } })))).toBe('EVENT_REJECTED');
    expect(code(() => compileOperatorBuildSheet(input({ gate1: { ...APPROVED, targetId: 'other' } })))).toBe('APPROVAL_MISMATCH');
    expect(code(() => compileOperatorBuildSheet(input({ event: event({ brandProfile: 'orr@1' }) })))).toBe('BRAND_PROFILE_MISMATCH');
  });

  it('special lettering is opt-in and scoped to names, places, days and emphasis', () => {
    expect(code(() => compileOperatorBuildSheet(input({ specialText: { kind: 'day', userEnabled: false } })))).toBe('SPECIAL_TEXT_NOT_USER_ENABLED');
    expect(code(() => compileOperatorBuildSheet(input({ profile: NEUTRAL, event: event({ brandProfile: 'testbrand@1' }), flags: { royalKinetics: { testbrand: true } } })))).toBe('SPECIAL_TEXT_OUT_OF_SCOPE');
  });

  it('fails closed on partial or unsupported capability unless an approved alternative is given', () => {
    expect(code(() => compileOperatorBuildSheet(input({ presetId: 'RK-06' })))).toBe('CAPABILITY_PARTIAL_REQUIRES_APPROVED_ALTERNATIVE');
    expect(code(() => compileOperatorBuildSheet(input({ presetId: 'RK-04', assemblyLevel: 'character' })))).toBe('CAPABILITY_PARTIAL_REQUIRES_APPROVED_ALTERNATIVE');
    const fb = compileOperatorBuildSheet(input({ presetId: 'RK-06', approvedFallback: 'foreground-title' }));
    expect(JSON.stringify({ ...fb, delivery: null })).not.toMatch(/Royal Immersion/);
    expect(fb.preset).toMatchObject({ requested: 'RK-06', applied: 'FG-TITLE', fallback: 'foreground-title', depth: 'front' });
    expect(fb.preset.name).not.toMatch(/Immersion/);
    expect(fb.id).toContain('FG-TITLE');
    expect(fb.masks).toEqual([]);
    expect(fb.release.blockers).toContain('FALLBACK_IN_USE');
    const omitted = compileOperatorBuildSheet(input({ presetId: 'RK-06', approvedFallback: 'omit' }));
    expect(omitted).toMatchObject({ layers: [], executable: false });
    expect(code(() => compileOperatorBuildSheet(input({ presetId: 'RK-01', approvedFallback: 'foreground-title', manifest: { ...CAPCUT_CAPABILITY_MANIFEST, presets: { ...CAPCUT_CAPABILITY_MANIFEST.presets, 'RK-01': { class: 'unverified', requires: [] } } } })))).toBe('FALLBACK_INVALID');
  });

  it('null adapter: descriptor only, no executable step, no external effect', () => {
    const s = compileOperatorBuildSheet(input({ provider: 'null', executionKind: 'headless', manifest: NULL_CAPABILITY_MANIFEST, presetId: 'RK-06' }));
    expect(s).toMatchObject({ executable: false, preset: { applied: 'RK-06', depth: 'behind_subject' } });
    expect(s.masks[0]).toMatchObject({ kind: 'subjectCutout', shotSpecific: true });
    expect(s.release.blockers).toContain('NULL_RENDERER_DESCRIPTOR_ONLY');
    expect(code(() => compileOperatorBuildSheet(input({ executionKind: 'headless' })))).toBe('NO_HEADLESS_PATH');
    expect(code(() => compileOperatorBuildSheet(input({ provider: 'null', executionKind: 'operator', manifest: NULL_CAPABILITY_MANIFEST })))).toBe('NULL_IS_HEADLESS');
  });

  it('private media stays out: non-synthetic sources need consent, Immersion needs the segmentation consent', () => {
    expect(code(() => compileOperatorBuildSheet(input({ synthetic: false })))).toBe('CONSENT_RECORD_REQUIRED');
    expect(
      code(() =>
        compileOperatorBuildSheet(
          input({ synthetic: false, consent: { sourceCleared: true, vendorSegmentation: false }, presetId: 'RK-06', provider: 'null', executionKind: 'headless', manifest: NULL_CAPABILITY_MANIFEST })
        )
      )
    ).toBe('CONSENT_VENDOR_SEGMENTATION');
  });

  it('MAP lineage: opaque refs only, valid timecodes, and real footage cannot release without it', () => {
    const consent = { sourceCleared: true, vendorSegmentation: false };
    const synthetic = compileOperatorBuildSheet(input());
    expect(synthetic.lineage).toEqual({ productionRef: null, sourceAssets: [] });
    expect(synthetic.release.blockers).not.toContain('MAP_LINEAGE_MISSING');
    const missing = compileOperatorBuildSheet(input({ synthetic: false, consent }));
    expect(missing.release.blockers).toContain('MAP_LINEAGE_MISSING');
    const lineage = { productionRef: 'prd_0001', sourceAssets: [{ assetRef: 'ast_0042', sourceRevision: 'rev_3', inMs: 1200, outMs: 4400 }] };
    const linked = compileOperatorBuildSheet(input({ synthetic: false, consent, lineage }));
    expect(linked.lineage).toEqual(lineage);
    expect(linked.release.blockers).not.toContain('MAP_LINEAGE_MISSING');
    expect(linked.fingerprint).not.toBe(compileOperatorBuildSheet(input({ synthetic: false, consent, lineage: { ...lineage, productionRef: 'prd_0002' } })).fingerprint);
    for (const bad of ['https://drive.example/file/abc', 'folder/asset.mov', 'person@example.com', ''])
      expect(code(() => compileOperatorBuildSheet(input({ synthetic: false, consent, lineage: { ...lineage, sourceAssets: [{ ...lineage.sourceAssets[0], assetRef: bad }] } })))).toBe('LINEAGE_REF_NOT_OPAQUE');
    expect(code(() => compileOperatorBuildSheet(input({ synthetic: false, consent, lineage: { ...lineage, sourceAssets: [{ ...lineage.sourceAssets[0], outMs: 1200 }] } })))).toBe('LINEAGE_TIMECODE_INVALID');
  });

  it('binds the build to the event: same words, preset and anchor; rejected state refuses', () => {
    expect(code(() => compileOperatorBuildSheet(input({ lines: [{ text: 'Totally different copy', size: 'large' }] })))).toBe('INPUT_DOES_NOT_MATCH_EVENT');
    expect(code(() => compileOperatorBuildSheet(input({ event: event({ motionProfile: 'RISE' }), presetId: 'RK-05' })))).toBe('INPUT_DOES_NOT_MATCH_EVENT');
    expect(code(() => compileOperatorBuildSheet(input({ anchor: 'upper-third' })))).toBe('INPUT_DOES_NOT_MATCH_EVENT');
    expect(code(() => compileOperatorBuildSheet(input({ event: event({ state: 'REJECTED' }) })))).toBe('EVENT_REJECTED');
    expect(compileOperatorBuildSheet(input({ event: event({ motionProfile: 'RISE' }) })).preset.applied).toBe('RK-01'); // code form accepted
  });

  it('validates the profile it is given; superseded or malformed profiles refuse to compile', () => {
    expect(code(() => compileOperatorBuildSheet(input({ profile: { ...ORR, stroke: { allowed: true, minWidthPx: 30, maxWidthPx: 2 } } })))).toBe('INVALID_BRAND_PROFILE');
    expect(code(() => compileOperatorBuildSheet(input({ profile: { ...ORR, status: 'superseded' } })))).toBe('PROFILE_SUPERSEDED');
    expect(() => {
      (ORR.namedColors as Record<string, string>).evergreen = '#000000';
    }).toThrow();
  });

  it('an edited manifest cannot promote itself to supported without desktop or plugin evidence', () => {
    const forged = {
      ...CAPCUT_CAPABILITY_MANIFEST,
      capabilities: Object.fromEntries(Object.keys(CAPCUT_CAPABILITY_MANIFEST.capabilities).map((k) => [k, { class: 'supported' as const, evidence: {} }])),
      presets: Object.fromEntries(Object.entries(CAPCUT_CAPABILITY_MANIFEST.presets).map(([k, v]) => [k, { ...v, class: 'supported' as const }])) as typeof CAPCUT_CAPABILITY_MANIFEST.presets
    };
    const s = compileOperatorBuildSheet(input({ manifest: forged }));
    expect(s.delivery.capability.class).toBe('provisionally supported');
    expect(s.release.blockers).toContain('CAPABILITY_NOT_DESKTOP_VERIFIED');
    const evidenced = { ...forged, capabilities: Object.fromEntries(Object.keys(forged.capabilities).map((k) => [k, { class: 'supported' as const, evidence: { desktop: 'runbook-2026-12-xx' } }])) };
    expect(checkPresetCapability(evidenced, 'RK-01').class).toBe('supported');
  });

  it('fingerprint covers the approval, consent and source documents', () => {
    const a = compileOperatorBuildSheet(input());
    expect(compileOperatorBuildSheet(input({ gate1: { ...APPROVED, decidedBy: 'user:someone-else' } })).fingerprint).not.toBe(a.fingerprint);
    expect(compileOperatorBuildSheet(input({ consent: { sourceCleared: true, vendorSegmentation: false } })).fingerprint).not.toBe(a.fingerprint);
    expect(a.source.documents.length).toBe(3);
  });

  it('lint also catches capcut.cn links and vendor names used as keys', () => {
    expect(code(() => compileOperatorBuildSheet(input({ event: event({ sourceAssetId: 'https://capcut.cn/x' }) })))).toBe('VENDOR_ARTIFACT_IN_DOMAIN');
    expect(code(() => compileOperatorBuildSheet(input({ event: event({ provenance: { 'draft_virtual_store.json': 1 } }) })))).toBe('VENDOR_ARTIFACT_IN_DOMAIN');
  });

  it('works for a different brand without inheriting anything from ORR', () => {
    const s = compileOperatorBuildSheet(
      input({ profile: NEUTRAL, event: event({ brandProfile: 'testbrand@1' }), flags: { royalKinetics: { testbrand: true } }, specialText: { kind: 'emphasis', userEnabled: true } })
    );
    expect(s.layers[0]).toMatchObject({ fill: '#111111', stroke: '#FAFAFA', font: { family: 'Inter', weight: 800 } });
    expect(JSON.stringify(s)).not.toMatch(/051913|E8BC5E|Montserrat/);
    expect(s.release.blockers).not.toContain('FONT_FILE_UNVERIFIED');
  });
});

describe('orr@3 — ratified v1.0 safe areas, in-phase Float, half anchors (MA-SO-003 Batch 001 findings)', () => {
  const V3 = ORR_BRAND_STYLE_PROFILE_V3;
  const v3Input = (o: Partial<BuildSheetInput> = {}): BuildSheetInput => {
    const presetId = o.presetId ?? 'RK-01';
    const anchor = o.anchor ?? 'center';
    return input({ profile: V3, presetId, event: event({ motionProfile: presetId, brandProfile: 'orr@3', composition: { anchor } }), ...o, anchor });
  };

  it('validates and is pinned to ORR main 7e6158d (v1.0) with the v1.0 safe areas', () => {
    expect(validateBrandStyleProfile(V3).valid).toBe(true);
    expect(V3.ref).toBe('orr@3');
    expect(V3.source.commit).toBe(ORR_V1_SOURCE_COMMIT);
    expect(V3.source.commit).toBe('7e6158d5a3fe4aaf5f51bb40c5f26f4bc00deabc');
    const v = safeRect(canvasFor('9:16', 30, V3.safeZones?.['9:16']));
    expect([Math.round(v.left), Math.round(v.right), Math.round(v.top), Math.round(v.bottom)]).toEqual([108, 900, 250, 1500]);
    const h = safeRect(canvasFor('16:9', 30, V3.safeZones?.['16:9']));
    expect([Math.round(h.left), Math.round(h.right), Math.round(h.top), Math.round(h.bottom)]).toEqual([192, 1728, 108, 972]);
    // orr@2 and other brands keep the shared defaults.
    expect(ORR.safeZones).toBeUndefined();
    expect(Math.round(safeRect(canvasFor('9:16')).right)).toBe(1015);
  });

  it('vertical titles stay inside x 108–900, y 250–1500 on every fully visible frame, for every preset', () => {
    const wide = [
      { text: 'Welcome to', size: 'small' as const },
      { text: 'Barbados', size: 'large' as const }
    ];
    for (const presetId of ['RK-01', 'RK-02', 'RK-03', 'RK-04', 'RK-05'] as const) {
      const sheet = compileOperatorBuildSheet(v3Input({ presetId, lines: wide, event: event({ motionProfile: presetId, brandProfile: 'orr@3', phrase: 'Welcome to Barbados' }) }));
      expect(Math.round(sheet.layout.safeRect.right)).toBe(900);
      for (const l of sheet.layers) {
        for (let t = 0; t <= 3200; t += 1000 / 30) {
          const k = sampleKeyframes(l.keyframes, t);
          if (k.opacity < 0.99) continue;
          // The compiler's own frame check refuses violations; this re-checks each layer's box against the v1.0 numbers.
          const w = l.text.length * (V3.display.avgCapAdvanceEm + l.trackingEm) * l.font.sizePx * 1.1 + 2 * l.strokeWidthPx;
          expect(k.x + (w * k.scale) / 2).toBeLessThanOrEqual(901);
          expect(k.x - (w * k.scale) / 2).toBeGreaterThanOrEqual(107);
        }
      }
    }
  });

  it('Royal Float moves the stack as one unit, so the space between lines never shrinks', () => {
    const lines = [
      { text: 'Love.', size: 'small' as const },
      { text: 'Luxury.', size: 'large' as const },
      { text: 'Life.', size: 'small' as const }
    ];
    const sheet = compileOperatorBuildSheet(
      v3Input({ presetId: 'RK-05', aspectRatio: '16:9', lines, specialText: { kind: 'emphasis', userEnabled: true }, event: event({ motionProfile: 'RK-05', brandProfile: 'orr@3', phrase: 'Love. Luxury. Life.' }) })
    );
    const [a, b, c] = sheet.layers;
    const gap0 = b.keyframes[0].y - a.keyframes[0].y;
    for (let t = 0; t <= 3200; t += 50) {
      const ka = sampleKeyframes(a.keyframes, t), kb = sampleKeyframes(b.keyframes, t), kc = sampleKeyframes(c.keyframes, t);
      expect(Math.abs(kb.y - ka.y - gap0)).toBeLessThan(0.01);
      expect(Math.abs(kc.y - kb.y - (c.keyframes[0].y - b.keyframes[0].y))).toBeLessThan(0.01);
    }
    // Static spacing stays within the v1.0 line-height range (baseline to baseline over the larger size).
    const boxes = layoutStack(lines, V3, canvasFor('16:9', 30, V3.safeZones?.['16:9']), 'center');
    for (let i = 0; i + 1 < boxes.length; i++) {
      // Mixed sizes: the outlined glyph boxes never meet (v1.0: "tight but nonoverlapping").
      const top = boxes[i], bottom = boxes[i + 1];
      expect(bottom.y - bottom.heightPx / 2 - (top.y + top.heightPx / 2)).toBeGreaterThan(0);
    }
    const same = layoutStack([{ text: 'Have', size: 'large' }, { text: 'Peace', size: 'large' }], V3, canvasFor('16:9', 30, V3.safeZones?.['16:9']), 'center');
    const samePitch = (same[1].y - same[0].y) / same[0].sizePx;
    expect(samePitch).toBeGreaterThanOrEqual(0.88);
    expect(samePitch).toBeLessThanOrEqual(1.05);
  });

  it('Royal Assembly keeps a scattered wide line inside the vertical safe area while it settles', () => {
    const lines = [
      { text: 'Longer Small Line', size: 'small' as const },
      { text: 'Biggest Word', size: 'large' as const }
    ];
    const sheet = compileOperatorBuildSheet(
      v3Input({ presetId: 'RK-04', lines, specialText: { kind: 'emphasis', userEnabled: true }, provider: 'null', executionKind: 'headless', manifest: NULL_CAPABILITY_MANIFEST, event: event({ motionProfile: 'RK-04', brandProfile: 'orr@3', phrase: 'Longer Small Line Biggest Word' }) })
    );
    expect(sheet.preset.applied).toBe('RK-04');
    expect(sheet.layers.length).toBeGreaterThan(0);
    expect(Math.round(sheet.layout.safeRect.left)).toBe(108);
    // The scatter was shortened to stay inside the safe area, and the clamp is on record.
    expect(sheet.provenance.clamps.some((c) => c.field === 'scatterPx')).toBe(true);
  });

  it('left-half and right-half anchors keep the title in one half of the safe width', () => {
    const lines = [
      { text: 'Have', size: 'small' as const },
      { text: 'Peace.', size: 'large' as const }
    ];
    const canvas = canvasFor('16:9', 30, V3.safeZones?.['16:9']);
    const safe = safeRect(canvas);
    const mid = (safe.left + safe.right) / 2;
    for (const presetId of ['RK-01', 'RK-02', 'RK-05'] as const) {
      const left = compileOperatorBuildSheet(
        v3Input({ presetId, anchor: 'left-half', aspectRatio: '16:9', lines, specialText: { kind: 'emphasis', userEnabled: true }, event: event({ motionProfile: presetId, brandProfile: 'orr@3', phrase: 'Have Peace.', composition: { anchor: 'left-half' } }) })
      );
      expect(left.layout.safeRect.right).toBeCloseTo(mid, 3);
      for (const l of left.layers) {
        const box = { widthPx: l.text.length * (V3.display.avgCapAdvanceEm + 0.02) * l.font.sizePx * 1.1 + 2 * l.strokeWidthPx };
        for (let t = 0; t <= 3200; t += 1000 / 30) {
          const k = sampleKeyframes(l.keyframes, t);
          if (k.opacity <= 0.01) continue;
          expect(k.x + (box.widthPx * k.scale) / 2).toBeLessThanOrEqual(mid + 1);
          expect(k.x - (box.widthPx * k.scale) / 2).toBeGreaterThanOrEqual(safe.left - 1);
        }
      }
    }
    const right = layoutStack(lines, V3, canvas, 'right-half');
    for (const b of right) expect(b.x - b.widthPx / 2).toBeGreaterThanOrEqual(mid - 1);
    expect(code(() => layoutStack(lines, V3, canvas, 'nowhere' as never))).toBe('UNKNOWN_ANCHOR');
  });
});
