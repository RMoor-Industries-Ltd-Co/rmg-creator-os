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

Ed MAY NOT:

- delete original media merely because it scores poorly;
- treat an unresolved privacy/rights gate as passed;
- canonize a brand rule;
- activate a new evaluation-profile revision without required authority;
- approve his own final creative;
- publish autonomously.

## 13. ORR pilot acceptance test

Norwegian Aqua is the first evaluator calibration set.

The pilot succeeds when Master Atelier can:

1. score timecoded ORR selects with an explicit profile revision;
2. preserve hard-gate outcomes independently from the weighted score;
3. record Ed and independent-evaluator judgments separately;
4. route disagreement to review;
5. capture Founder accept/reject/modify feedback as calibration evidence;
6. produce at least one approved profile-change proposal from accumulated evidence without
   auto-activating it;
7. switch Ed to a second brand profile without changing Ed's core implementation.

## 14. Current production proof

The first ORR short, *The Quiet Exhale*, remains the immediate production proof. Its CapCut
round trip and the evaluator architecture are parallel tracks: the evaluator must not delay the
first editable rough cut, and the rough cut must not bypass evaluator/governance design for
future autonomous selection.
