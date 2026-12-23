// Word Art — renderer capability manifests (ORR-BRAND-IMPL-001 C2; Contract 29 Amendment A/B).
//
// PROPOSED. A renderer advertises what it can do, with the *kind* of evidence behind each claim
// kept separate (doc / synthetic / plugin / desktop — never merged). The compiler refuses to
// target a renderer that cannot satisfy an event, and nothing short of desktop (or, for
// plugin-scoped rows, plugin) evidence counts as `supported`.
//
// The CapCut rows below transcribe rmg-piaar-system `docs/directives/MA-RK-001/
// capcut-capability-manifest.json` (v0.2, PR #111). As of 2026-12-20 no row has desktop evidence,
// so the best class available to any Royal Kinetics preset is `provisionally supported`: build
// sheets may be drafted, never released.

import type { RoyalKineticsPresetId } from './wordArt.brand.js';

export type CapabilityClass =
  | 'supported'
  | 'provisionally supported'
  | 'partially supported'
  | 'unverified'
  | 'unsupported';

const RANK: Record<CapabilityClass, number> = {
  supported: 4,
  'provisionally supported': 3,
  'partially supported': 2,
  unverified: 1,
  unsupported: 0
};

export interface CapabilityEvidence {
  doc?: boolean | string | null;
  synthetic?: boolean | string | null;
  plugin?: boolean | string | null;
  desktop?: boolean | string | null;
}

export interface CapabilityRow {
  class: CapabilityClass;
  evidence: CapabilityEvidence;
  detail?: string;
}

export interface PresetRequirement {
  /** Explicit preset-level class from the manifest (captures combinations rows can't express). */
  class: CapabilityClass;
  requires: string[];
  requiresWhenCharacterLevel?: string[];
  requiresWhenBehindSubject?: string[];
  requiresWhenTracked?: string[];
}

export interface ProviderCapabilityManifest {
  provider: string;
  version: string;
  asOf: string;
  headless: boolean;
  capabilities: Record<string, CapabilityRow>;
  presets: Record<RoyalKineticsPresetId, PresetRequirement>;
}

const provisional = (doc = true, synthetic = true): CapabilityRow => ({
  class: 'provisionally supported',
  evidence: { doc, synthetic, plugin: null, desktop: null }
});

export const CAPCUT_CAPABILITY_MANIFEST: ProviderCapabilityManifest = {
  provider: 'capcut',
  version: '0.3.0-proposed',
  asOf: '2026-12-20',
  headless: false,
  capabilities: {
    'keyframes.position': provisional(),
    'keyframes.scale': provisional(),
    'keyframes.rotation': provisional(),
    'keyframes.opacity': provisional(),
    'keyframes.easing': provisional(),
    'text.fill': provisional(),
    'text.stroke': provisional(),
    'text.letterSpacing': provisional(),
    'text.perRangeStroke': { class: 'unverified', evidence: {} },
    'text.perCharacterLayers': { class: 'partially supported', evidence: { doc: true }, detail: 'one clip per character' },
    'text.workspaceFontUpload': { class: 'unverified', evidence: { doc: true } },
    'mask.onText': { class: 'unverified', evidence: {} },
    subjectCutout: provisional(true, false),
    motionTracking: { class: 'provisionally supported', evidence: { doc: true }, detail: 'occlusion and fast motion cause errors (vendor doc)' },
    'subjectCutout+motionTracking': { class: 'unverified', evidence: {} },
    'import.pngAlpha': provisional(true, false),
    'project.saveReopenRevise': { class: 'unverified', evidence: {} },
    'api.unattendedProjectControl': { class: 'unsupported', evidence: { doc: true } }
  },
  presets: {
    'RK-01': { class: 'provisionally supported', requires: ['keyframes.position', 'keyframes.scale', 'keyframes.opacity', 'keyframes.easing', 'text.fill', 'text.stroke'] },
    'RK-02': { class: 'provisionally supported', requires: ['keyframes.position', 'keyframes.scale', 'keyframes.opacity', 'keyframes.easing', 'text.fill', 'text.stroke'] },
    'RK-03': { class: 'provisionally supported', requires: ['keyframes.position', 'keyframes.scale', 'keyframes.opacity', 'text.fill', 'text.stroke'] },
    'RK-04': {
      class: 'provisionally supported',
      requires: ['keyframes.position', 'keyframes.rotation', 'keyframes.scale', 'keyframes.opacity', 'text.fill', 'text.stroke'],
      requiresWhenCharacterLevel: ['text.perCharacterLayers']
    },
    'RK-05': { class: 'provisionally supported', requires: ['keyframes.position', 'keyframes.easing', 'keyframes.opacity', 'text.fill', 'text.stroke'] },
    'RK-06': {
      class: 'partially supported',
      requires: ['keyframes.opacity', 'text.fill', 'text.stroke'],
      requiresWhenBehindSubject: ['subjectCutout'],
      requiresWhenTracked: ['motionTracking', 'subjectCutout+motionTracking']
    }
  }
};

/** The NullRenderer advertises everything: it produces descriptors only, with no external effect. */
export const NULL_CAPABILITY_MANIFEST: ProviderCapabilityManifest = {
  provider: 'null',
  version: '1.0.0',
  asOf: '2026-12-20',
  headless: true,
  capabilities: {},
  presets: Object.fromEntries(
    (['RK-01', 'RK-02', 'RK-03', 'RK-04', 'RK-05', 'RK-06'] as const).map((id) => [id, { class: 'supported', requires: [] }])
  ) as unknown as ProviderCapabilityManifest['presets']
};

export interface CapabilityCheck {
  provider: string;
  manifestVersion: string;
  presetId: RoyalKineticsPresetId;
  /** Weakest class across the preset row and every required capability row. */
  class: CapabilityClass;
  missing: string[];
  rows: { code: string; class: CapabilityClass }[];
}

export function weakestClass(classes: CapabilityClass[]): CapabilityClass {
  return classes.reduce<CapabilityClass>((acc, c) => (RANK[c] < RANK[acc] ? c : acc), 'supported');
}

export function atLeast(actual: CapabilityClass, floor: CapabilityClass): boolean {
  return RANK[actual] >= RANK[floor];
}

export function checkPresetCapability(
  manifest: ProviderCapabilityManifest,
  presetId: RoyalKineticsPresetId,
  opts: { characterLevel?: boolean; behindSubject?: boolean; tracked?: boolean } = {}
): CapabilityCheck {
  const preset = manifest.presets[presetId];
  if (!preset) {
    return { provider: manifest.provider, manifestVersion: manifest.version, presetId, class: 'unsupported', missing: [presetId], rows: [] };
  }
  if (manifest.provider === 'null') {
    return { provider: 'null', manifestVersion: manifest.version, presetId, class: 'supported', missing: [], rows: [] };
  }
  const codes = [
    ...preset.requires,
    ...(opts.characterLevel ? preset.requiresWhenCharacterLevel ?? [] : []),
    ...(opts.behindSubject ? preset.requiresWhenBehindSubject ?? [] : []),
    ...(opts.tracked ? preset.requiresWhenTracked ?? [] : [])
  ];
  // A row only counts as `supported` with desktop (or plugin) evidence behind it; a bare class string
  // is capped at `provisionally supported`, so an edited manifest cannot promote itself.
  const effective = (code: string): CapabilityClass => {
    const row = manifest.capabilities[code];
    if (!row) return 'unsupported';
    if (row.class === 'supported' && !(row.evidence.desktop || row.evidence.plugin)) return 'provisionally supported';
    return row.class;
  };
  const rows = codes.map((code) => ({ code, class: effective(code) }));
  const missing = codes.filter((c) => !manifest.capabilities[c]);
  return {
    provider: manifest.provider,
    manifestVersion: manifest.version,
    presetId,
    class: weakestClass([preset.class, ...rows.map((r) => r.class), ...(rows.length === 0 ? (['provisionally supported'] as CapabilityClass[]) : [])]),
    missing,
    rows
  };
}
