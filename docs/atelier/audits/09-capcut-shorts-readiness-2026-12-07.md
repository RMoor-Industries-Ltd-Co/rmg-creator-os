# Master Atelier Video / CapCut Readiness Audit — 2026-12-07

## Scope and verdict

This audit precedes the Founder-authorized 20-hour CapCut shorts implementation sprint.

**Initial verdict: CONDITIONAL GO.**

The existing Creator OS video lane is substantially reusable. The shorts MVP should **not**
begin by building a local GUI-automation worker. CapCut now exposes an official ChatGPT/Codex
integration that can create an editable draft from uploaded footage and supports conversational
timeline changes. The first implementation proof must evaluate that supported control surface
against the Founder workflow.

The 20-hour implementation clock does **not** start until the CapCut control proof below passes
or the fallback path is explicitly accepted.

Audit baseline for Creator OS: default-branch commit
`6a7665b2fcacd0844bdd4a27aab9321fd0f0f81a` (CI run 291 succeeded).

## A. Current-state Creator OS video architecture

### Implemented and reusable

| Capability | Audit status | Evidence / implication |
|---|---|---|
| `productions`, `assets`, `videos` | LIVE | Existing durable production/media records can remain the v1 parent model for shorts. |
| Postgres `production_jobs` | LIVE / HARDENED | Current schema includes leases, worker identity, idempotency key, retry state, `awaiting_approval`, and non-video `work_items`. |
| Worker recovery + atomic claim | LIVE IN CODE | `worker.ts` uses `claimNextJob` and `recoverStaleJobs`; automatic ticker remains explicitly off unless enabled. |
| Portrait final assembly | LIVE | `POST /productions/:id/assemble` creates a 720x1280 portrait final and renders through ffmpeg. |
| Final Cut UI | LIVE | Operator can reorder shots, import external clips, download clips, assemble, download for CapCut, and upload the edited final. |
| Edited-final ingestion | LIVE | `POST /productions/:id/final-cut` uploads the CapCut result to Drive and creates a completed `videos.source='final'` row. |
| Delivery approval check | LIVE | `POST /productions/:id/publish` now checks the existing per-brand approval gate before calling Postiz. |
| Social delivery | LIVE / SEPARATE | Postiz is the existing publishing engine. Editing automation must not silently cross this boundary. |

### Implemented but intentionally disabled

- The in-process queue ticker is guarded by `WORKER_TICK_ENABLED=true`.
- Repository configuration states that automatic dispatch has never been enabled in production.
- This is a useful safety property for the shorts sprint: CapCut experimentation does not require
  enabling the paid-render queue.

## B. Contract-to-runtime drift

### B1. Canonical final-video pin is incomplete

`productions.final_video_row_id` exists in schema and migration 0024, but current source states
that **nothing populates it yet**.

The two current final producers are:

1. server-side ffmpeg assembly; and
2. manual/CapCut `POST /productions/:id/final-cut` upload.

Neither path populates `final_video_row_id`.

Publication therefore still re-derives the video to send by choosing:

1. newest completed `source='final'`;
2. otherwise newest approved video;
3. otherwise newest completed video.

**Classification: EXTEND before autonomous publication.**

For the vacation shorts MVP, publishing remains human-gated and out of scope, so this is not a
blocker to editing. It *is* a blocker to claiming exact approved-asset publication semantics.

### B2. A-Roll candidate/canonical architecture is not live

The design documents define:

- `render_attempts`;
- `canonical_renders`;
- segment identity;
- partial/candidate render lineage;
- provider reconciliation.

Repository search confirms the tables do not exist in current runtime schema. The HeyGen v3
migration explicitly says this work is deferred.

**Classification: DO NOT ASSUME / DEFER for shorts MVP.**

The shorts workflow should not depend on those tables. Preserve compatibility so the future
A-Roll track can absorb the same concepts later.

### B3. Agent front door is still absent

Current source contains design references for `POST /api/agent` and
`GET /api/agent/report`, but no corresponding gateway implementation was found.

**Classification: BUILD LATER unless required by the chosen CapCut integration.**

The first CapCut MVP can be driven from the authenticated ChatGPT/CapCut path without making the
Creator OS agent-front-door project a prerequisite.

## C. CapCut control-surface audit

### C1. Official CapCut × ChatGPT control surface exists

Current CapCut documentation states that the official CapCut integration can:

- accept uploaded footage;
- produce an edit plan and rough cut;
- sync an **editable draft** to the CapCut account;
- trim clips;
- reorder scenes;
- replace media;
- adjust captions;
- create captions in supported desktop workflows;
- continue refinement conversationally;
- open the result in CapCut for normal timeline editing.

Relevant official sources:

- https://www.capcut.com/mcp/chatgpt
- https://www.capcut.com/resource/how-to-use-capcut-in-chatgpt
- https://www.capcut.com/resource/can-chatgpt-edit-a-video

The CapCut plugin is available in this ChatGPT environment but is **not currently installed /
connected** for this project session.

**Classification: TEST FIRST.**

### C2. CapCut-native agentic editing also exists

CapCut's current desktop product includes EditPilot / conversational editing and Auto Cut.
Current CapCut documentation describes:

- trimming long recordings;
- pause removal;
- scene reordering;
- channel-specific versions;
- speech-pause-driven Auto Cut;
- script/instruction-driven edits in supported versions.

This makes CapCut itself capable of part of the editorial workload even if Master Atelier only
supplies structured instructions/presets.

**Classification: REUSE, not rebuild.**

### C3. Account/device capability still requires a real proof

This audit cannot inspect the Founder's installed CapCut Pro build, logged-in account, regional
feature flags, or whether the current desktop build exposes the exact ChatGPT/Codex handoff
required on the Founder's machine.

That is the only material unknown that should be resolved before implementation starts.

## D. Revised CapCut proof gate

Before the 20-hour implementation clock starts:

1. Install/connect the official CapCut plugin in ChatGPT.
2. Use one non-sensitive vertical fixture clip.
3. Request a 15–30 second 9:16 rough cut.
4. Require removal of obvious pauses/false starts.
5. Add captions.
6. Ask for one deterministic revision (for example, restore one sentence or shorten one segment).
7. Open/sync the result as an editable CapCut draft.
8. Confirm the timeline remains normally editable in CapCut Pro.
9. Export one MP4.
10. Re-upload that MP4 through the existing Creator OS Final Cut lane.

### PASS

All ten steps succeed without coordinate-driven UI automation.

### CONDITIONAL PASS

Rough cut + editable draft work, but one finish operation requires manual CapCut action.
Proceed with a semi-agentic v1 and automate that operation later.

### FAIL

No editable draft can be created/recovered reliably. Fall back to:

`MA intake/edit plan/assets → manual CapCut import → existing final-cut re-upload`.

Do not burn the sprint reverse-engineering CapCut GUI coordinates.

## E. Reuse / gap matrix

| Requirement | Decision | Notes |
|---|---|---|
| Production identity | **REUSE** | Existing `productions` is adequate for first shorts slice. |
| Source asset record | **EXTEND** | Existing `assets` works; add source-video metadata/probe fields only where necessary. |
| Video storage | **REUSE** | Existing Drive-backed media lifecycle. |
| Word-level transcript | **BUILD** | Current `transcripts` is meeting-oriented and not a video word-alignment model. |
| Edit decision list | **BUILD** | Persist separately from chat text. |
| CapCut rough cut | **REUSE / INTEGRATE** | Prefer official CapCut plugin / supported agentic surface. |
| CapCut desktop AI | **REUSE** | EditPilot/Auto Cut can accelerate first-pass cleanup. |
| 9:16 project | **REUSE** | Current Creator OS already models portrait assembly; CapCut also supports vertical drafts. |
| Captions | **REUSE + PRESET** | CapCut supports captions; MA should own vocabulary/style rules. |
| Complex motion graphics | **DEFER / EXTERNAL RENDER** | Do not automate fragile CapCut keyframes in v1. |
| Review checkpoint | **EXTEND** | Existing manual Final Cut review is the base; add timecoded revision artifact. |
| Final re-upload | **REUSE** | Existing endpoint already handles CapCut output. |
| Canonical final pin | **EXTEND** | `final_video_row_id` must be populated before exact-asset autonomous publishing. |
| `render_attempts` / `canonical_renders` | **DEFER** | Not required to prove shorts. |
| Creator OS agent front door | **DEFER for MVP** | CapCut/ChatGPT path can prove editing first. |
| Autonomous publish | **DO NOT BUILD** | Explicitly outside vacation MVP. |

## F. Primary architectural correction

The earlier sprint plan assumed the first likely implementation was:

`Creator OS → local CapCut worker → CapCut desktop`.

The audit changes the preferred order to:

```text
Master Atelier / Social Manager
        ↓
structured short brief + source media + edit intent
        ↓
official CapCut × ChatGPT integration
        ↓
editable CapCut draft
        ↓
Founder review / CapCut Pro
        ↓
export
        ↓
existing Creator OS final-cut ingestion
```

Only build a bespoke local worker if the official integration fails a required semantic
operation or if a later requirement demands unattended execution independent of ChatGPT.

## G. Shorts MVP blockers

### Hard blocker before clock starts

- Prove the official CapCut integration on the Founder's actual account/workstation workflow.

### Non-blocking gaps for the first short

- no word-level video transcript schema;
- no persisted edit decision list;
- no timecoded revision model;
- no brand caption preset registry;
- canonical final pin incomplete.

### Blockers only for later autonomy

- no Creator OS agent front door;
- no live candidate/canonical A-Roll model;
- automatic worker dispatch remains off;
- exact approved final is not yet pinned for publication.

## H. Audit conclusion

**CONDITIONAL GO for a 20-hour shorts MVP.**

The audit reduces implementation risk because most of the storage, review, final-cut ingestion,
portrait output, and publishing separation already exist. The newest CapCut capability also
eliminates the need to start with brittle desktop GUI automation.

The next action is not code. It is the **CapCut editable-draft proof** above. Once that passes,
the 20-hour plan should be re-baselined around integration, transcript/edit-plan persistence,
presetting, review/revision, and field hardening.
