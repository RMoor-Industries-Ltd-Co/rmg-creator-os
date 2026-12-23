// Word Art — operator build-sheet adapter (ORR-BRAND-IMPL-001, work packages C2 + C3).
//
// PROPOSED. Compiles one Gate-2-validated `WordArtEvent` + a versioned `BrandStyleProfile` + a
// Royal Kinetics preset into a deterministic, machine-readable and operator-readable build sheet
// (rmg-piaar-system `contracts/word-art/renderer-capcut.md`, Amendment B shape `buildsheet-0.3`, which adds MAP lineage).
//
// What this does NOT do: it never opens, writes or automates a CapCut project, never writes
// CapCut draft files, never uploads anything and never calls a paid service. CapCut has no
// headless path; a person (operator) or an interactive official plugin session (plugin-assisted)
// builds from the sheet. Renderer identifiers (project link, app version) exist only in the
// `delivery` section, filled in afterwards by the operator — never in the domain request.
//
// Gates (Contract 29 numbering, unchanged): this is Gate 2 work plus compile. It does not grant
// Gate 1 (creative approval), Gate 3 (preview approval) or Gate 4 (technical QA); it reads the
// Gate 1 decision and refuses to make an unapproved event executable. Not exported from the main
// barrel (node:crypto), same as `wordArt.compile.ts`.

import { createHash } from 'node:crypto';
import type { ApprovalDecision, VisualAnalysis, WordArtEvent, WordArtRenderMode, WordArtRenderExecutionKind } from './wordArt.js';
import {
  contrastAgainstLuma,
  contrastRatio,
  fontReleaseStatus,
  isRoyalKineticsEnabled,
  resolveColor,
  roundRatio,
  validateBrandStyleProfile,
  type BrandStyleProfile,
  type RoyalKineticsPresetId,
  type SpecialTextKind
} from './wordArt.brand.js';
import { atLeast, checkPresetCapability, type CapabilityCheck, type ProviderCapabilityManifest } from './wordArt.capabilities.js';
import {
  FOREGROUND_TITLE_FALLBACK,
  PRESET_FIT_FRACTION,
  ROYAL_KINETICS_PRESETS,
  RoyalKineticsError,
  canvasFor,
  narrowForAnchor,
  compileRoyalKinetics,
  findSafeZoneViolations,
  layoutStack,
  safeRect,
  strokeWidthFor,
  type AnchorName,
  type AspectRatio,
  type AssemblyLevel,
  type Depth,
  type Keyframe,
  type StackLine
} from './wordArt.kinetics.js';

export const BUILD_SHEET_CONTRACT_VERSION = 'buildsheet-0.3.0-proposed';

/**
 * Media Asset Packaging (MAP, rmg-piaar-system `contracts/asset-lifecycle/media-asset-packaging.md`)
 * lineage. A title event belongs to a multi-source production record; its sources are registered
 * MAP assets at an immutable source revision, with timecodes relative to that revision. Refs are
 * opaque record ids only: never a storage link, folder path, address or vendor id, and never
 * transcript text.
 */
export interface MapLineageInput {
  productionRef: string | null;
  sourceAssets: { assetRef: string; sourceRevision: string; inMs: number; outMs: number }[];
}

const OPAQUE_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Vendor project artifacts that must never appear in domain payloads (render-request lint),
 * extended for CapCut (Amendment A): draft files and editor/project URLs. */
const DOMAIN_VENDOR_PATTERN = /(\.(mogrt|aep|prproj|fcpxml|capcut)\b|\bdraft_[a-z_]+\.json|capcut\.(com|cn)|capcutapi)/i;

export function assertNoVendorArtifactsInDomain(value: unknown, path = 'domain'): void {
  if (typeof value === 'string') {
    if (DOMAIN_VENDOR_PATTERN.test(value)) {
      throw new RoyalKineticsError('VENDOR_ARTIFACT_IN_DOMAIN', `vendor-specific identifier at ${path}: "${value}"`);
    }
    return;
  }
  if (Array.isArray(value)) return value.forEach((v, i) => assertNoVendorArtifactsInDomain(v, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertNoVendorArtifactsInDomain(k, `${path}{key}`);
      assertNoVendorArtifactsInDomain(v, `${path}.${k}`);
    }
  }
}

export type Variant = 'A' | 'B'; // index into the profile's reciprocal pairs: A = pair 0, B = pair 1
export type Fallback = 'foreground-title' | 'omit';

export interface BuildSheetInput {
  event: WordArtEvent;
  profile: BrandStyleProfile;
  presetId: RoyalKineticsPresetId;
  lines: StackLine[];
  aspectRatio: AspectRatio;
  anchor: AnchorName;
  variant: Variant;
  provider: 'capcut' | 'null';
  executionKind: WordArtRenderExecutionKind;
  /** Preview vs production intent (Gate 3 vs Gate 4 path) — separate from `executionKind`. */
  mode: WordArtRenderMode;
  manifest: ProviderCapabilityManifest;
  /** Runtime feature flags; Royal Kinetics stays closed unless `royalKinetics[brandKey] === true`. */
  flags?: { royalKinetics?: Record<string, boolean> };
  /** Special editorial text is user-enabled only in this phase. */
  specialText: { kind: SpecialTextKind; userEnabled: boolean };
  gate1?: Pick<ApprovalDecision, 'gate' | 'targetId' | 'decision' | 'decidedBy'> | null;
  assemblyLevel?: AssemblyLevel;
  depth?: Depth;
  tracking?: 'none' | 'subject' | 'camera';
  /** An explicitly approved simpler alternative when the preset cannot be built as specified. */
  approvedFallback?: Fallback | null;
  synthetic: boolean;
  /** Required for any non-synthetic source; vendor segmentation only matters for Immersion. */
  consent?: { sourceCleared: boolean; vendorSegmentation: boolean } | null;
  /** Mean footage luminance behind the title, from `VisualAnalysis.backgroundLuma`. */
  footage?: Pick<VisualAnalysis, 'backgroundLuma'> | null;
  source: { episode: string; segment: string };
  /** MAP production and source-asset lineage; required before a non-synthetic sheet can be released. */
  lineage?: MapLineageInput | null;
  /** Intensity key read from `event.animationIntensity` (default "motion"). */
  intensityKey?: string;
  fps?: number;
}

export interface BuildSheetLayer {
  id: string;
  kind: 'text';
  text: string;
  line: number;
  font: { family: string; weight: number; sizePx: number; fileSha256: string | null; approval: string };
  fill: string;
  stroke: string;
  strokeWidthPx: number;
  trackingEm: number;
  zOrder: number;
  behindSubject: boolean;
  keyframes: Keyframe[];
}

export interface BuildSheet {
  contractVersion: string;
  id: string;
  eventId: string;
  synthetic: boolean;
  source: {
    brandRepo: string;
    brandCommit: string;
    manifestSha256: string;
    profileRef: string;
    documents: { path: string; sha256: string }[];
    episode: string;
    segment: string;
    startMs: number;
    durationMs: number;
  };
  lineage: MapLineageInput;
  display: { content: string; role: string; specialText: SpecialTextKind; variant: Variant };
  preset: {
    requested: RoyalKineticsPresetId;
    applied: RoyalKineticsPresetId | typeof FOREGROUND_TITLE_FALLBACK.id | null;
    name: string;
    version: string;
    standardVersion: string;
    assemblyLevel: AssemblyLevel;
    depth: Depth;
    tracking: 'none' | 'subject' | 'camera';
    fallback: Fallback | null;
  };
  layout: { canvas: { width: number; height: number; fps: number; aspectRatio: AspectRatio }; anchor: AnchorName; safeRect: ReturnType<typeof safeRect>; transparentBackground: boolean };
  layers: BuildSheetLayer[];
  layerOrder: string[];
  masks: { kind: 'subjectCutout'; shotSpecific: true; aboveLayers: string[]; tracking: 'none' | 'subject' | 'camera' }[];
  assets: { id: string; sha256: string }[];
  accessibilityCaptions: { track: 'independent'; decorativeLayersAreNotCaptions: true };
  contrast: { fillStroke: number; footage: number | null };
  approvalState: 'gate1_approved' | 'awaiting_gate1';
  /** The Gate 1 decision this sheet was compiled under (part of the fingerprint). */
  approval: { decision: string; decidedBy: string } | null;
  consent: { sourceCleared: boolean; vendorSegmentation: boolean } | null;
  /** Contract 29 job lifecycle mapping (C3): never a substitute for an approval decision. */
  lifecycle: 'proposed' | 'awaiting_operator';
  executable: boolean;
  release: { ready: boolean; blockers: string[] };
  publish: false;
  provenance: { configVersion: string; intensity: number; intensityClampedFrom: number | null; clamps: { layerId: string; field: string; from: number; to: number }[] };
  /** Adapter/delivery metadata. Filled in by the operator after a build; never in the domain. */
  delivery: {
    provider: string;
    capability: CapabilityCheck & { executionKind: WordArtRenderExecutionKind };
    projectRef: null;
    appVersion: null;
    operatorSteps: string[];
  };
  fingerprint: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function fingerprintOf(sheet: Omit<BuildSheet, 'fingerprint'>): string {
  return 'sha256:' + createHash('sha256').update(canonical(sheet)).digest('hex');
}

const fail = (code: string, message: string): never => {
  throw new RoyalKineticsError(code, message);
};

const norm = (s: string) => s.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function compileOperatorBuildSheet(input: BuildSheetInput): BuildSheet {
  const { event, presetId, provider, executionKind, mode, manifest } = input;

  // --- configuration and gate checks (fail closed) ---------------------------------------
  const checked = validateBrandStyleProfile(input.profile);
  if (!checked.valid || !checked.data) fail('INVALID_BRAND_PROFILE', checked.errors.join('; '));
  const profile = checked.data as BrandStyleProfile;
  if (profile.status === 'superseded') fail('PROFILE_SUPERSEDED', `${profile.ref} is superseded`);
  assertNoVendorArtifactsInDomain(event, 'event');
  if (event.state.toUpperCase() === 'REJECTED') fail('EVENT_REJECTED', `event "${event.id}" is in state REJECTED`);
  // Bind the build to the event that was (or will be) approved: same words, preset and anchor.
  if (norm(input.lines.map((l) => l.text).join(' ')) !== norm(event.phrase)) {
    fail('INPUT_DOES_NOT_MATCH_EVENT', 'stacked lines must spell the event phrase');
  }
  const presetDefForEvent = ROYAL_KINETICS_PRESETS[presetId];
  if (!presetDefForEvent) fail('UNKNOWN_PRESET', `"${presetId}" is not a Royal Kinetics preset`);
  if (event.motionProfile !== presetId && event.motionProfile !== presetDefForEvent.motionProfile) {
    fail('INPUT_DOES_NOT_MATCH_EVENT', `preset ${presetId} differs from the event's motion profile "${event.motionProfile}"`);
  }
  if (event.composition.anchor !== input.anchor) {
    fail('INPUT_DOES_NOT_MATCH_EVENT', `anchor "${input.anchor}" differs from the event's anchor "${event.composition.anchor}"`);
  }
  if (event.brandProfile !== profile.ref) fail('BRAND_PROFILE_MISMATCH', `event uses "${event.brandProfile}", profile is "${profile.ref}"`);
  if (!isRoyalKineticsEnabled(profile, input.flags)) fail('FEATURE_GATE_CLOSED', `Royal Kinetics is not enabled for brand "${profile.brandKey}"`);
  if (manifest.provider !== provider) fail('MANIFEST_PROVIDER_MISMATCH', `manifest is for "${manifest.provider}", target is "${provider}"`);
  if (provider === 'capcut' && executionKind === 'headless') fail('NO_HEADLESS_PATH', 'CapCut has no headless renderer; use operator or plugin-assisted');
  if (provider === 'null' && executionKind !== 'headless') fail('NULL_IS_HEADLESS', 'the null renderer only runs headless');
  if (!input.specialText.userEnabled) fail('SPECIAL_TEXT_NOT_USER_ENABLED', 'special lettering is opt-in per event in this phase');
  if (!profile.royalKinetics.specialTextScope.includes(input.specialText.kind)) {
    fail('SPECIAL_TEXT_OUT_OF_SCOPE', `"${input.specialText.kind}" is outside ${profile.ref}'s special-text scope`);
  }
  if (input.gate1 && input.gate1.decision === 'rejected') fail('EVENT_REJECTED', `event "${event.id}" was rejected at Gate 1`);
  if (input.gate1 && (input.gate1.gate !== 'gate1_creative' || input.gate1.targetId !== event.id)) {
    fail('APPROVAL_MISMATCH', 'the Gate 1 decision does not belong to this event');
  }
  if (!input.synthetic) {
    if (!input.consent?.sourceCleared) fail('CONSENT_RECORD_REQUIRED', 'non-synthetic source needs a recorded consent decision');
  }
  const lineage: MapLineageInput = {
    productionRef: input.lineage?.productionRef ?? null,
    sourceAssets: (input.lineage?.sourceAssets ?? []).map((a) => ({ assetRef: a.assetRef, sourceRevision: a.sourceRevision, inMs: a.inMs, outMs: a.outMs }))
  };
  for (const ref of [lineage.productionRef, ...lineage.sourceAssets.flatMap((a) => [a.assetRef, a.sourceRevision])]) {
    if (ref !== null && !OPAQUE_REF.test(ref)) fail('LINEAGE_REF_NOT_OPAQUE', 'MAP lineage takes opaque record ids only (no links, paths or addresses)');
  }
  for (const a of lineage.sourceAssets) {
    if (!Number.isInteger(a.inMs) || !Number.isInteger(a.outMs) || a.inMs < 0 || a.outMs <= a.inMs) {
      fail('LINEAGE_TIMECODE_INVALID', `source ${a.assetRef} needs whole-millisecond in < out, relative to its source revision`);
    }
  }

  const depth: Depth = input.depth ?? (presetId === 'RK-06' ? 'behind_subject' : 'front');
  const tracking = input.tracking ?? 'none';
  const assemblyLevel: AssemblyLevel = input.assemblyLevel ?? 'word';
  if (assemblyLevel === 'character' && presetId !== 'RK-04') fail('ASSEMBLY_LEVEL_INVALID', 'character level applies to RK-04 only');
  if (tracking !== 'none' && presetId !== 'RK-06') fail('TRACKING_REQUIRES_IMMERSION', 'tracking applies to RK-06 only');
  if (presetId === 'RK-06' && depth === 'behind_subject' && !input.synthetic && !input.consent?.vendorSegmentation) {
    fail('CONSENT_VENDOR_SEGMENTATION', 'Immersion on real footage needs the consent decision that covers vendor-side segmentation');
  }

  // --- capability (fail closed; partial/unsupported only through an approved alternative) -------
  const capability = checkPresetCapability(manifest, presetId, {
    characterLevel: assemblyLevel === 'character',
    behindSubject: depth === 'behind_subject',
    tracked: tracking !== 'none'
  });
  let applied: BuildSheet['preset']['applied'] = presetId;
  let fallback: Fallback | null = null;
  if (!atLeast(capability.class, 'provisionally supported')) {
    const alt = input.approvedFallback ?? null;
    if (!alt) {
      fail(
        capability.class === 'partially supported' ? 'CAPABILITY_PARTIAL_REQUIRES_APPROVED_ALTERNATIVE' : 'CAPABILITY_UNAVAILABLE',
        `${presetId} on ${provider} is "${capability.class}"${capability.missing.length ? ` (missing: ${capability.missing.join(', ')})` : ''}`
      );
    }
    if (alt === 'foreground-title' && presetId !== 'RK-06') fail('FALLBACK_INVALID', 'foreground-title is only the Immersion fallback');
    fallback = alt;
    applied = alt === 'omit' ? null : FOREGROUND_TITLE_FALLBACK.id;
  }

  // --- layout and motion ------------------------------------------------------------
  // Half anchors narrow the safe area to that half, so fit, travel and frame checks all hold there.
  const { canvas, anchor: layoutAnchor } = narrowForAnchor(canvasFor(input.aspectRatio, input.fps ?? 30, profile.safeZones?.[input.aspectRatio]), input.anchor);
  const pair = profile.reciprocalPairs[input.variant === 'A' ? 0 : 1] ?? fail('VARIANT_UNAVAILABLE', `${profile.ref} has no reciprocal pair for variant ${input.variant}`);
  const fill = resolveColor(profile, pair[0]);
  const stroke = resolveColor(profile, pair[1]);
  if (!profile.stroke.allowed) fail('STROKE_NOT_ALLOWED', `${profile.ref} does not allow stroked lettering`);
  const fillStroke = contrastRatio(fill, stroke);
  if (fillStroke < profile.minFillStrokeContrast) fail('LOW_FILL_STROKE_CONTRAST', `${fill}/${stroke} is ${roundRatio(fillStroke)}:1, below ${profile.minFillStrokeContrast}:1`);

  const intensityKey = input.intensityKey ?? 'motion';
  const intensity = event.animationIntensity[intensityKey];
  if (typeof intensity !== 'number') fail('MISSING_INTENSITY', `event has no animationIntensity.${intensityKey}`);

  const halfAnchor = input.anchor === 'left-half' || input.anchor === 'right-half';
  // In a half, the title must stay clear of the other half on every visible frame, fades included,
  // so it is fitted with room for the entry scale (Descent grows up to 10%).
  const layout = layoutStack(input.lines, profile, canvas, layoutAnchor, assemblyLevel, PRESET_FIT_FRACTION[presetId] * (halfAnchor ? 0.9 : 1));
  const effectivePreset: RoyalKineticsPresetId = applied === presetId ? presetId : 'RK-06';
  const motion =
    applied === null
      ? null
      : compileRoyalKinetics({
          presetId: effectivePreset,
          intensity: intensity as number,
          durationMs: event.durationMs,
          layers: layout,
          canvas,
          profile,
          depth: applied === presetId ? depth : 'front'
        });
  if (motion) {
    const violations = findSafeZoneViolations(motion, layout, canvas, event.durationMs, halfAnchor);
    if (violations.length) {
      const v = violations[0];
      fail('SAFE_ZONE_VIOLATION', `${v.layerId} leaves the safe area (${v.edge}) at ${v.tMs}ms`);
    }
  }
  const behind = applied === presetId && depth === 'behind_subject';

  const layers: BuildSheetLayer[] = motion
    ? layout.map((l, z) => ({
        id: l.id,
        kind: 'text',
        text: l.text,
        line: l.line,
        font: { family: profile.display.family, weight: profile.display.weight, sizePx: l.sizePx, fileSha256: profile.display.fontFile?.sha256 ?? null, approval: profile.display.approval },
        fill,
        stroke,
        strokeWidthPx: strokeWidthFor(profile, l.sizePx),
        trackingEm: 0.02,
        zOrder: z + 1,
        behindSubject: behind,
        keyframes: motion.layers.find((m) => m.layerId === l.id)!.keyframes
      }))
    : [];

  // --- release status (drafts may proceed; nothing is release-ready without evidence) -----------
  const blockers: string[] = [];
  const font = fontReleaseStatus(profile);
  if (font !== 'release-ready') blockers.push(font === 'blocked:font-unapproved' ? 'FONT_UNAPPROVED' : 'FONT_FILE_UNVERIFIED');
  if (profile.status !== 'approved') blockers.push('BRAND_PROFILE_NOT_APPROVED');
  if (provider !== 'null' && capability.class !== 'supported') blockers.push('CAPABILITY_NOT_DESKTOP_VERIFIED');
  if (input.synthetic) blockers.push('SYNTHETIC_FIXTURE');
  if (!input.gate1 || input.gate1.decision !== 'approved') blockers.push('GATE1_NOT_APPROVED');
  if (fallback) blockers.push('FALLBACK_IN_USE');
  if (provider === 'null') blockers.push('NULL_RENDERER_DESCRIPTOR_ONLY');
  if (!input.synthetic && (lineage.productionRef === null || lineage.sourceAssets.length === 0)) blockers.push('MAP_LINEAGE_MISSING');
  let footageContrast: number | null = null;
  if (input.footage && typeof input.footage.backgroundLuma === 'number') {
    footageContrast = Math.max(contrastAgainstLuma(fill, input.footage.backgroundLuma), contrastAgainstLuma(stroke, input.footage.backgroundLuma));
    if (footageContrast < profile.minFootageContrast) blockers.push('LOW_FOOTAGE_CONTRAST');
  } else {
    blockers.push('FOOTAGE_CONTRAST_UNVERIFIED');
  }
  if (mode === 'production' && blockers.length > 0) {
    fail('NOT_RELEASE_READY', `production build sheets need a clean release status; blockers: ${blockers.join(', ')}`);
  }

  const approved = input.gate1?.decision === 'approved';
  const executable = approved && applied !== null && provider !== 'null';
  const presetDef = applied === FOREGROUND_TITLE_FALLBACK.id ? FOREGROUND_TITLE_FALLBACK : ROYAL_KINETICS_PRESETS[presetId];

  const sheet: Omit<BuildSheet, 'fingerprint'> = {
    contractVersion: BUILD_SHEET_CONTRACT_VERSION,
    id: `bs_${event.id}_${applied ?? 'omitted'}_${input.aspectRatio.replace(':', 'x')}_${input.variant}`,
    eventId: event.id,
    synthetic: input.synthetic,
    source: {
      brandRepo: profile.source.repo,
      brandCommit: profile.source.commit,
      manifestSha256: profile.source.manifestSha256,
      profileRef: profile.ref,
      documents: profile.source.documents,
      episode: input.source.episode,
      segment: input.source.segment,
      startMs: event.startMs,
      durationMs: event.durationMs
    },
    lineage,
    display: { content: input.lines.map((l) => l.text.trim().toUpperCase()).join(' / '), role: event.rhetoricalRole, specialText: input.specialText.kind, variant: input.variant },
    preset: {
      requested: presetId,
      applied,
      name: applied === null ? 'omitted' : presetDef.name,
      version: applied === FOREGROUND_TITLE_FALLBACK.id ? '1.0.0-proposed' : ROYAL_KINETICS_PRESETS[presetId].version,
      standardVersion: motion?.standardVersion ?? 'n/a',
      assemblyLevel,
      depth: behind ? 'behind_subject' : 'front',
      tracking: behind ? tracking : 'none',
      fallback
    },
    layout: { canvas: { width: canvas.width, height: canvas.height, fps: canvas.fps, aspectRatio: canvas.aspectRatio }, anchor: input.anchor, safeRect: safeRect(canvas), transparentBackground: profile.transparentBackgroundDefault },
    layers,
    layerOrder: layers.map((l) => l.id),
    masks: behind ? [{ kind: 'subjectCutout', shotSpecific: true, aboveLayers: layers.map((l) => l.id), tracking }] : [],
    assets: [],
    accessibilityCaptions: { track: 'independent', decorativeLayersAreNotCaptions: true },
    contrast: { fillStroke: roundRatio(fillStroke), footage: footageContrast === null ? null : roundRatio(footageContrast) },
    approvalState: approved ? 'gate1_approved' : 'awaiting_gate1',
    approval: input.gate1 ? { decision: input.gate1.decision, decidedBy: input.gate1.decidedBy } : null,
    consent: input.consent ? { sourceCleared: input.consent.sourceCleared, vendorSegmentation: input.consent.vendorSegmentation } : null,
    lifecycle: executable ? 'awaiting_operator' : 'proposed',
    executable,
    release: { ready: blockers.length === 0, blockers },
    publish: false,
    provenance: {
      configVersion: motion?.configVersion ?? 'n/a',
      intensity: motion?.intensity ?? 0,
      intensityClampedFrom: motion?.intensityClampedFrom ?? null,
      clamps: [...(layout[0] && layout[0].fitScale < 1 ? [{ layerId: '*', field: 'fitScale', from: 1, to: layout[0].fitScale }] : []), ...(motion?.clamps ?? [])]
    },
    delivery: { provider, capability: { ...capability, executionKind }, projectRef: null, appVersion: null, operatorSteps: operatorSteps(layers, behind, tracking, canvas.aspectRatio) }
  };

  // The domain part of the sheet must stay vendor-neutral; only `delivery` may name the renderer.
  const { delivery: _delivery, ...domainPart } = sheet;
  assertNoVendorArtifactsInDomain(domainPart, 'buildSheet');
  return { ...sheet, fingerprint: fingerprintOf(sheet) };
}

/** Operator-readable steps. Semantic operations only — no screen coordinates, no automation. */
function operatorSteps(layers: BuildSheetLayer[], behind: boolean, tracking: string, aspect: AspectRatio): string[] {
  if (layers.length === 0) return ['Omit this title event (approved alternative).'];
  const steps = [
    `Use a ${aspect} project. Keep the title layers on a transparent background over the footage; do not add a solid card.`,
    ...layers.map(
      (l) =>
        `Add text layer ${l.id} "${l.text}" in ${l.font.family} ${l.font.weight}, ${l.font.sizePx}px, fill ${l.fill}, stroke ${l.stroke} at ${l.strokeWidthPx}px, ` +
        `letter spacing ${l.trackingEm}em; set ${l.keyframes.length} keyframes: ` +
        l.keyframes.map((k) => `${k.tMs}ms x${k.x} y${k.y} s${k.scale} o${k.opacity} r${k.rotationDeg} (${k.easing})`).join('; ')
    )
  ];
  if (behind) {
    steps.push('Duplicate the shot above the title layers and remove its background on this shot only (no reusable pre-cut overlay).');
    if (tracking !== 'none') steps.push(`Link the title layers to ${tracking} tracking on this shot.`);
  }
  steps.push('Record the app version, the editable project location and a preview export checksum in the delivery section; do not publish.');
  return steps;
}
