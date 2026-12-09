# Master Atelier — Ed + Mathematical Brand Evaluator Architecture

**Status:** Founder-directed architecture, 2026-12-08. Design only; no schema/runtime migration in this document.

**Governing authority:** RPS Contract 33 (Production Recipe architecture) and Contract 36
(approval authority). This document is the Creator OS execution design for that authority.

## 1. Decision

**Ed is a reusable Master Atelier Assistant Editor role. ORR is Ed's first calibration
assignment, not an ORR-specific implementation.**

Ed's professional competencies are reusable across ORR, HVN, Connection Circle, Master Rahm,
The Rahm Council, and future production brands. Brand-specific taste lives in versioned
configuration and evaluation profiles, not in Ed's global role.

ALLIE may manage Ed's workload, blockers, sequencing, and escalation. ALLEN may coordinate the
broader operation. Creator OS remains the durable system of record for Ed's production work.

## 2. Separation of concerns

```text
RPS
  governance / authority / invariants
        |
        v
Creator OS / Master Atelier
  assignments / durable state / evaluations / decisions
        |
        +--> rmg-ai
        |      reasoning provider(s), model-independent
        |
        +--> rmg-piaar-mcps
               authenticated tools / transport / audit
                    |
                    +--> Drive
                    +--> CapCut
```

Drive holds source media. CapCut is an editing execution surface. Neither is the source of truth
for editorial governance.

## 3. Evaluation object

Prefer evaluating a **timecoded media segment/select**, not only a whole media file.

```text
media asset
   -> media segment [in, out]
      -> brand evaluation
         -> format/production evaluation
            -> disposition
```

Whole-asset evaluation is permitted when the asset is atomic (e.g. a still image) or before
segments are known.

## 4. Mathematical brand score

Each active brand evaluation profile defines normalized dimensions `d_i` on a 0–100 scale and
weights `w_i` such that:

```text
sum(w_i) = 1.0
BrandScore = sum(w_i * d_i)
```

The profile is versioned. Every persisted score must name the exact profile revision.

### ORR calibration profile — initial hypothesis, not yet canonized

The first ORR pilot may calibrate against this candidate profile:

| Dimension | Candidate weight |
|---|---:|
| ORR culture / composure | 0.18 |
| Emotional truth | 0.14 |
| Story utility | 0.14 |
| Sensory immersion | 0.12 |
| Earned-luxury meaning | 0.12 |
| Relationship rhythm | 0.10 |
| Visual quality | 0.10 |
| Voiceover-bed value | 0.05 |
| Platform adaptability | 0.05 |

These weights are calibration inputs, not immutable brand doctrine. Founder-reviewed evidence
determines later revisions.

## 5. Hard eligibility gates

Weighted scores never override failed hard gates.

A profile may define gates such as:

- privacy / social clearance;
- source and provenance known;
- consent / release condition where applicable;
- prohibited brand condition;
- minimum technical usability;
- rights / legal clearance where applicable.

A failed or unresolved hard gate yields `HOLD` (or the profile's equivalent) regardless of
BrandScore.

## 6. Format and production fit

Brand fit and production usefulness are distinct.

A first calibration formula may use:

```text
ProductionScore =
  0.65 * BrandScore
+ 0.25 * FormatFit
+ 0.10 * TechnicalUtility
```

The coefficients are profile/version data, not hard-coded constants.

**Invariant:** FormatFit or TechnicalUtility may rank brand-eligible selects, but may never
rescue an item that fails a hard gate or the active brand crossover threshold.

## 7. Crossover and disposition

Each brand profile defines its own thresholds. A provisional calibration band is:

```text
90-100  HERO / CORE SELECT
82-89   PRIMARY SELECT
72-81   SUPPORTING SELECT
60-71   CONDITIONAL
<60     LOW PRIORITY / ARCHIVE
```

The ORR automatic crossover candidate is initially **82**, explicitly subject to Founder
calibration. Other brands may use different thresholds.

## 8. Independent evaluator

Ed does not grade his own work as the sole authority.

For a scored subject:

```text
EdScore
EvaluatorScore
delta = abs(EdScore - EvaluatorScore)
```

Candidate review policy:

- delta <= 5: normal;
- delta 6-10: caution;
- delta > 10: human review;
- different disposition bands: human review regardless of delta;
- any hard-gate conflict: human review / HOLD.

The exact thresholds are versioned policy.

The independent evaluator may use the same or a different model provider, but it must produce a
separately attributable record and must not be given Ed's final score as an anchoring input when
independent judgment is intended.

## 9. Founder calibration loop

Founder decisions are calibration evidence, not mutable annotations on the model score.

Example:

```text
Ed:        88 / PRIMARY
Evaluator: 84 / PRIMARY
Founder:   REJECT
Reason:    "Technically beautiful, but it feels staged."
```

The system may aggregate such evidence and propose a profile revision (weights, thresholds,
dimension definitions, editing preset), but may never silently change the active profile.

A proposed revision must include:

- current version;
- proposed version;
- exact diff;
- supporting Founder-reviewed examples;
- expected behavioral effect;
- approval/effective-state evidence under RPS governance.

## 10. Brand switching

Current editorial behavior resolves from:

```text
Ed professional craft
+ active brand evaluation profile
+ Brand x Recipe Configuration
+ content format
+ project context
+ platform/channel
= assignment behavior
```

An ORR rule remains ORR-scoped unless explicitly promoted through governance. Example: an ORR
preference for longer reflective holds must not silently alter Master Rahm pacing.

## 11. Durable state direction

Final table names remain an implementation decision, but Creator OS needs durable equivalents of:

### `brand_evaluation_profiles`

- id
- brand_ref
- version
- dimension definitions
- weights
- hard gates
- crossover threshold
- disposition bands
- optional production-score coefficients
- calibration-set references
- status / effective_at
- supersedes_profile_id
- digest / provenance

### `editorial_evaluations`

- id
- asset_id
- segment_id or timecode in/out
- brand_profile_version
- recipe / format / platform context
- evaluator identity and evaluator type
- per-dimension scores
- BrandScore
- FormatFit
- TechnicalUtility
- ProductionScore
- confidence
- hard-gate results
- disposition
- evidence / notes
- created_at

### `editorial_calibration_evidence`

- evaluated subject/revision
- Founder/human principal evidence
- accept / reject / modify
- reason
- linked evaluation ids
- timestamp
- source system

### Other Ed state

- media classifications
- selects
- voiceover mappings
- content opportunities
- paper edits / EDLs
- editorial suggestions
- profile/preset change candidates
- review/revision history

Reuse existing assets/videos/productions/governance primitives where they already represent the
concept; do not duplicate them solely to match these conceptual names.

## 12. Ed authority

Ed MAY:

- inspect and classify source media;
- identify timecoded selects;
- score eligible media against an active profile;
- propose story roles and content opportunities;
- map approved narration;
- prepare paper edits / edit decision lists;
- propose Drive organization;
- prepare CapCut jobs;
- propose reusable brand-rule/profile changes.
- register and classify media/music assets into the reusable editorial corpus;
- propose canonical catalog names while preserving original filenames/source ids;
- identify multi-use content roles for a single asset;
- assemble still-first sequence plans with intentional motion/transitions;
- classify music by editorial character and recommend music-to-story or story-to-music matches;
- create media-first story opportunities and voiceover briefs;
- retrieve reusable visuals/music for future voice-first story assembly.

Ed MAY NOT:

- delete original media merely because it scores poorly;
- treat an unresolved privacy/rights gate as passed;
- canonize a brand rule;
- activate a new evaluation-profile revision without required authority;
- approve his own final creative;
- publish autonomously.

## 13. Editorial corpus, music, and bidirectional story construction

Ed also acts as a Master Atelier content manager/editor for the reusable corpus.

### Asset register

Every encountered asset receives at least REGISTER and CLASSIFY treatment. Deeper work is
adaptive:

```text
REGISTER -> CLASSIFY -> EVALUATE -> DISSECT -> PRODUCTION ANALYZE
```

Catalog records should preserve source identity and may additionally carry a stable catalog id,
canonical catalog name, current/proposed path, trip/day/event, technical facts, people/privacy,
scene/subject, emotional tone, editorial roles, brand/evaluator state, timecoded selects,
reuse roles, and production history.

A source file is not physically renamed merely to improve catalog readability unless a
controlled migration separately authorizes that mutation.

### Music as an editorial asset

Music joins images/video/audio/scripts as a cataloged editorial asset class.

For tracks where evidence exists, retain fields such as:

- provider/source (including Epidemic Music where applicable);
- track title / artist;
- genre and subgenre/style;
- BPM/tempo;
- energy and mood;
- instrumental/vocal;
- duration;
- useful intro/loop/outro windows;
- brand fit;
- scene/content-format fit;
- source/license reference;
- acquisition/download context;
- rights state;
- productions where used.

Initial ORR-relevant genre families include hip-hop, jazz, neo-soul, and smooth R&B.

**Epidemic Music is an approved catalog source for discovery and production planning, not an
automatic rights PASS.** The Founder having an Epidemic account is useful context, but every
outward-use decision must retain the applicable rights/subscription/channel provenance needed
for the production. No direct Epidemic integration is assumed by this design.

### Still-first MVP

A coherent group of stills may become a production candidate before voiceover is available:

```text
stills -> sequence -> holds/motion -> transitions -> music -> copy requirements -> Story/Reel/Short
```

Brand configuration governs transition/motion language. ORR should favor intentional,
restrained treatment rather than effects for their own sake.

### Media-first

```text
media -> discovered story -> selects -> working sequence -> optional VOICEOVER_NEEDED brief
```

Missing voiceover must not block visual story discovery or corpus organization.

### Voice-first

```text
voice -> transcript -> semantic/emotional beats -> corpus retrieval -> visual/music assembly -> edit
```

This is the intended future state for Founder voice-driven production: a supplied thought or
recording can retrieve reusable cataloged imagery and music that support the story.

### Multi-use rule

One asset may support multiple works (Short, Reel, long-form chapter, IG Story, carousel,
voiceover bed, atmosphere transition, comparison library, retrospective, etc.). Record reuse
relationships; do not duplicate source media merely to represent multiple editorial roles.

## 14. Aqua operating phase — organization and production together

Norwegian Aqua is the first controlled ORR corpus unit.

Ed does **not** wait for every Aqua asset to be perfectly normalized before producing from
well-understood material. Conversely, active production must not stop corpus registration,
classification, or controlled migration planning.

### First still-first MVP: A Quiet First Dinner

Use the registered Sukhothai still pool to prove the still-first path:

```text
registered stills
  -> lightweight visual contact sheet
  -> classify every still
  -> select 6-8 distinct frames
  -> sequence
  -> crop/reframe notes
  -> 2.5-3s holds
  -> restrained motion / transition plan
  -> music brief
  -> IG Story / Reel / Short adaptations
  -> Founder review
```

No voiceover is required for this MVP. Do not use unverified music.

The music brief should specify genre family, target BPM/tempo range, energy curve,
instrumentation/texture, instrumental/vocal preference, intro behavior, loop requirements,
outro behavior, and emotional purpose. Candidate tracks sourced later from Epidemic Music or
another approved library enter the music register with explicit rights/subscription provenance.

### Aqua Day 1 boundary

Complete metadata registration and high-confidence classification of the remaining Day 1
contents before broad Day 2/Day 3 deep review.

Day 2/Day 3 may still receive folder-level registration and targeted inspection when needed for
a specific production question, but they are not the next broad audit surface.

### Controlled Migration Batch 1

Once Day 1 registration is sufficiently complete, freeze a conservative migration manifest.
Favor obvious folder-level lifecycle destinations first. Ambiguous editorial/status folders
remain review items.

No `READY_FOR_MOVE`, `high confidence`, or equivalent state authorizes a Drive mutation.
Founder authorization is separate.

### Production opportunity queue

Ed maintains content opportunities with durable lifecycle states. Initial vocabulary:

```text
DISCOVERED
  -> PAPER_READY
  -> MUSIC_NEEDED / VO_NEEDED / PRIVACY_HOLD
  -> PRODUCTION_READY
  -> IN_EDIT
  -> FOUNDER_REVIEW
```

Existing downstream approval/final/publish governance remains unchanged.

The queue begins with:

1. *The Quiet Exhale* — retained CapCut picture-first candidate, awaiting preview verification.
2. *A Quiet First Dinner* — still-first MVP.
3. Other Aqua opportunities ordered by readiness, not merely discovery date.

### Long-form continuity

Every meaningful select/opportunity should carry its applicable Aqua long-form chapter
relationship where one exists. Shorts, Stories, Reels, carousels, and still sequences are
micro-content views over the same editorial memory, not isolated one-off productions.

### Expansion rule

After Aqua establishes a stable register, organization pattern, production queue, and controlled
migration process, repeat the same operating model on the next ORR trip. Do not redesign Ed per
trip.

## 15. ORR pilot acceptance test

Norwegian Aqua is the first evaluator calibration set and first controlled corpus unit.

The pilot succeeds when Master Atelier can:

1. score timecoded ORR selects with an explicit profile revision;
2. preserve hard-gate outcomes independently from the weighted score;
3. record Ed and independent-evaluator judgments separately;
4. route disagreement to review;
5. capture Founder accept/reject/modify feedback as calibration evidence;
6. produce at least one approved profile-change proposal from accumulated evidence without
   auto-activating it;
7. register and classify the Aqua corpus with stable source/catalog identity and multi-use roles;
8. take *A Quiet First Dinner* from registered stills to a Founder-reviewable still-first paper
   production with visual sequence, motion/transition plan, and music brief;
9. freeze a controlled Day 1 migration manifest without executing unauthorized source mutations;
10. maintain both micro-content opportunity states and long-form chapter relationships;
11. switch Ed to a second brand profile without changing Ed's core implementation; and
12. apply the same corpus-processing/production model to a second ORR trip without redefining
    Ed's role.

## 16. Current production proof

The first ORR short, *The Quiet Exhale*, remains the immediate production proof. Its CapCut
round trip and the evaluator architecture are parallel tracks: the evaluator must not delay the
first editable rough cut, and the rough cut must not bypass evaluator/governance design for
future autonomous selection.
