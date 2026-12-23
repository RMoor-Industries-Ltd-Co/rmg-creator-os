#!/usr/bin/env node
// ORR-BRAND-IMPL-001 C2 — emit the synthetic ORR build-sheet fixtures (no network, no media).
// Usage: pnpm --filter @rmg-creator-os/wordart build && node packages/wordart/scripts/emit-synthetic-build-sheets.mjs <outDir>
// Every sheet is `synthetic: true`, `publish: false` and carries its release blockers.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileOperatorBuildSheet } from '../dist/wordArt.buildSheet.js';
import { CAPCUT_CAPABILITY_MANIFEST, NULL_CAPABILITY_MANIFEST } from '../dist/wordArt.capabilities.js';
import { ORR_BRAND_STYLE_PROFILE_V2 as ORR } from '../dist/profiles/orr.js';

const out = process.argv[2];
if (!out) throw new Error('usage: emit-synthetic-build-sheets.mjs <outDir>');
mkdirSync(out, { recursive: true });

// Neutral, made-up copy; no real names, places or private footage.
const CASES = [
  { presetId: 'RK-01', lines: [{ text: 'Stay', size: 'small' }, { text: 'Royal', size: 'large' }], kind: 'emphasis' },
  { presetId: 'RK-02', lines: [{ text: 'Day', size: 'small' }, { text: 'Zero', size: 'large' }], kind: 'day' },
  { presetId: 'RK-03', lines: [{ text: 'Harbour', size: 'large' }], kind: 'place', durationMs: 5000 },
  { presetId: 'RK-04', lines: [{ text: 'Grand', size: 'small' }, { text: 'Arrival', size: 'large' }], kind: 'emphasis' },
  { presetId: 'RK-05', lines: [{ text: 'Slow', size: 'small' }, { text: 'Morning', size: 'large' }], kind: 'emphasis', durationMs: 4200 },
  { presetId: 'RK-06', lines: [{ text: 'Island', size: 'large' }], kind: 'place' }
];

const summary = [];
for (const aspectRatio of ['9:16', '16:9']) {
  for (const variant of ['A', 'B']) {
    for (const c of CASES) {
      const durationMs = c.durationMs ?? 3600;
      const event = {
        contractVersion: '1.0.0', id: `wae_synth_${c.presetId}`, planId: 'wap_synth', sourceAssetId: 'synthetic:neutral-gradient-01',
        sourceTranscriptRef: 'synthetic:none', seq: 0, startMs: 0, durationMs, phrase: c.lines.map((l) => l.text).join(' '), tokens: [],
        emphasisTokenIndexes: [], rhetoricalRole: 'title', heroScore: 1, importance: 'cinematic', confidence: 1,
        reasonCode: 'USER_ENABLED_SPECIAL_TEXT', primitive: 'ARCHITECT', motionProfile: c.presetId, brandProfile: ORR.ref,
        typography: { profileRef: 'orr/display' }, composition: { anchor: 'center' }, animationIntensity: { motion: 0.6 },
        rendererReqs: [], state: 'PROPOSED', provenance: {}
      };
      const immersion = c.presetId === 'RK-06';
      const sheet = compileOperatorBuildSheet({
        event, profile: ORR, presetId: c.presetId, lines: c.lines, aspectRatio, anchor: 'center', variant,
        provider: immersion ? 'null' : 'capcut', executionKind: immersion ? 'headless' : 'operator', mode: 'preview',
        manifest: immersion ? NULL_CAPABILITY_MANIFEST : CAPCUT_CAPABILITY_MANIFEST, flags: { royalKinetics: { orr: true } },
        specialText: { kind: c.kind, userEnabled: true }, gate1: null, synthetic: true, footage: { backgroundLuma: 0.3 },
        source: { episode: 'synthetic-e00', segment: c.presetId }
      });
      const file = `${sheet.id}.json`;
      writeFileSync(join(out, file), JSON.stringify(sheet, null, 2) + '\n');
      summary.push({ file, presetId: c.presetId, applied: sheet.preset.applied, aspectRatio, variant, provider: sheet.delivery.provider, layers: sheet.layers.length, fingerprint: sheet.fingerprint, releaseReady: sheet.release.ready, blockers: sheet.release.blockers });
    }
  }
}
writeFileSync(join(out, 'summary.json'), JSON.stringify({ profile: ORR.ref, brandCommit: ORR.source.commit, count: summary.length, sheets: summary }, null, 2) + '\n');
console.log(`wrote ${summary.length} synthetic build sheets to ${out}`);
