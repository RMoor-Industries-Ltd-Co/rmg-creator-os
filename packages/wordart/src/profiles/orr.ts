// ORR (Our Royal Reservations) Royal Kinetics brand style profile — PROPOSED, `orr@2`.
//
// ORR-BRAND-IMPL-001 work package C2. Every value is transcribed from the ORR repository at the
// founder-approved PR #123 baseline and is pinned to that revision (see `source`). Nothing here is
// read from Notion or the website at runtime.
//
// Supersedes the earlier proposal `orr@1` (website tokens #09291F/#061C15/#D0A341/#F5EDDC with Lora,
// MA-RK-001 draft), which the ORR implementation directive replaced with the founder-selected
// Royal Kinetics palette below. `orr@1` was never registered in code, so it is not listed here.
//
// Status of the values (ORR status vocabulary):
//   DECIDED     — palette (#051913, #E8BC5E, #C99330), reciprocal evergreen/gold fill and outline,
//                 transparent overlay default, six preset names, selective special-text scope.
//   PROPOSED    — Montserrat Black 900 as the exact face (licence, file and specimen comparison
//                 pending joint approval), solid-gold fallback, stroke widths, contrast floors,
//                 motion ceiling, layout metric.
// A build sheet compiled from this profile is never release-ready while the face is unapproved.
//
// MA-SO-002 reconciliation (2026-12-22): ORR PR #126 ratifies the written Brand Identity & Creative
// Standards v1.0. It keeps the Royal Kinetics palette above unchanged, keeps Montserrat Black 900
// pending exact-face verification, and ratifies its `royal_kinetics.proposed_build` values (stroke
// 2–4% of cap height, primary 80–128 px at 1080 width, secondary 45–70%, line height 0.88–1.05,
// easing cubic-bezier(0.22,1,0.36,1), per-preset timings, 10% landscape title-safe) as initial
// build targets that still need render QA. This profile predates those targets: its stroke, size,
// timing and safe-area numbers are PROVISIONAL and some sit outside the ratified ranges (see
// docs/architecture/01-word-art.md, "Variance from ORR v1.0"). Once #126 merges, the follow-up is a
// new `orr@3` pinned to that merge commit and manifest, carrying the ratified targets; `orr@2`
// then becomes superseded. Nothing here may claim the ratified targets until that is done.

import type { BrandStyleProfile } from '../wordArt.brand.js';

export const ORR_SOURCE_COMMIT = 'b008ceb3d2cd3f31cec1f94a5ac6a0096a80eb28';

const PROFILE: BrandStyleProfile = {
  contractVersion: '0.1.0-proposed',
  ref: 'orr@2',
  brandKey: 'orr',
  version: 2,
  status: 'proposed',
  source: {
    repo: 'RMoor-Industries-Ltd-Co/our-royal-reservations-com',
    commit: ORR_SOURCE_COMMIT,
    manifestPath: 'docs/brand/ORR-BRAND-ARTIFACT-MANIFEST.json',
    manifestSha256: 'dcc58050d310139f1dacab2eac617a8920bdfb1bb71559ad1306bc1961d7cd35',
    documents: [
      { path: 'docs/brand/motion/ORR-ROYAL-KINETICS-BRAND-PROFILE.md', sha256: 'd05956446bbca0eb224193c6ed8f5ee21595b7e3c69a5a41627dd823c4498b1d' },
      { path: 'docs/brand/ORR-BRAND-IDENTITY-CREATIVE-STANDARDS-MANUAL.md', sha256: '24aafd3856a9fbc411f40e8ec38a788303a1dcb8e0d16d50e602201aa77a5758' },
      { path: 'docs/brand/ORR-BRAND-IDENTITY.md', sha256: '151dd6b502040d725ad62a0cd3fc23e9721f96fefea118f6ceaa6722b529106f' }
    ]
  },
  namedColors: {
    evergreen: '#051913',
    royalGoldHighlight: '#E8BC5E',
    royalGoldShadow: '#C99330'
  },
  palette: { permitted: ['evergreen', 'royalGoldHighlight', 'royalGoldShadow'], accent: ['royalGoldHighlight'] },
  gradients: [
    // Endpoints DECIDED; whether a renderer draws the gradient, and the solid fallback, are PROPOSED.
    { name: 'royalGold', stops: ['royalGoldHighlight', 'royalGoldShadow'], solidFallback: 'royalGoldHighlight', approval: 'proposed' }
  ],
  display: {
    family: 'Montserrat',
    weight: 900,
    approval: 'proposed',
    fontFile: null, // exact file + hash + licence evidence pending (P02 / joint approval)
    avgCapAdvanceEm: 0.751 // measured on Montserrat[wght] at wght=900, A–Z mean; estimate only
  },
  stroke: { allowed: true, minWidthPx: 4, maxWidthPx: 14 },
  reciprocalPairs: [
    ['evergreen', 'royalGoldHighlight'], // variant A: evergreen fill, gold outline
    ['royalGoldHighlight', 'evergreen'] // variant B: gold fill, evergreen outline
  ],
  transparentBackgroundDefault: true,
  minFillStrokeContrast: 4.5,
  minFootageContrast: 3,
  motionIntensityCeiling: 0.85,
  royalKinetics: {
    enabled: true, // ORR may opt in; a per-brand runtime flag is still required (closed by default)
    allowedPresets: ['RK-01', 'RK-02', 'RK-03', 'RK-04', 'RK-05', 'RK-06'],
    specialTextScope: ['name', 'place', 'day', 'emphasis']
  },
  prohibited: ['auto-recolor', 'embedded-background-in-overlay', 'unapproved-intermediate-gold']
};

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    Object.values(o as Record<string, unknown>).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
}

/** Immutable at runtime: a caller cannot edit the governed profile in place. */
export const ORR_BRAND_STYLE_PROFILE_V2: Readonly<BrandStyleProfile> = deepFreeze(PROFILE);
