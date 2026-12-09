# Master Atelier Agentic Production — Implementation Plan

## Purpose

This plan converts the 2026-09-08 Creator OS audit into a dependency-aware implementation sequence for the Master Atelier Agentic Production Initiative, using the HVN Global Accord pipeline as the first governed reference workflow.

The plan is intentionally conservative: preserve the working Creator OS spine, repair live execution weaknesses first, add governance primitives second, expose agent access only after control exists, then integrate the Accord/HVN MCP capability, implemented as a downstream domain MCP in `hvnglobalco-com` and reached through the `rmg-piaar-mcps` fabric.

The audit evidence is captured in draft PR #50 (`docs/atelier/audits/` on branch
`claude/master-atelier-agentic-production-s4bxil`). The corrected audit commit is `b9a528d`.

Governance references: the Accord/HVN Pipeline MCP is **contract 31** in `rmg-piaar-system`
(renumbered from 30 on 2026-09-09, when the 30–35 block was reserved as one allocation).

## System boundaries

Master Atelier is the full RMG creator suite. `rmg-creator-os` is its technical control plane and implementation platform.

Company repository boundaries for this initiative are:

| Repository | Authority / responsibility |
|---|---|
| `RMoor-Industries-Ltd-Co/rmg-piaar-system` | Governance, contracts, roles, cross-system architecture, initiative authority |
| `RMoor-Industries-Ltd-Co/rmg-creator-os` | Master Atelier control plane, durable workflow state, approvals, orchestration, agent front door |
| `RMoor-Industries-Ltd-Co/rmg-piaar-mcps` | Shared MCP **fabric** — front door, principal identity, authentication, authorization, routing, audit, observability, transport. Owns **no** domain capability |
| `RMoor-Industries-Ltd-Co/hvnglobalco-com` | HVN Global domain — Accord editorial doctrine, package validation rules, image/content rules, distinctiveness logic, and the **downstream Accord MCP implementation** |
| `RMoor-Industries-Ltd-Co/hvnhavenry-com` | HVN Havenry domain system when applicable |
| Social publishing implementation | Deferred until the distribution phase; not a blocker for the Accord MCP/reference run |

Do not create additional repositories for the Accord MCP. Its domain implementation belongs
inside **`hvnglobalco-com`**, which already exists — so the anti-repo-sprawl decision holds
without weakening the fabric.

`rmg-piaar-mcps` is the shared MCP fabric and, by its own governing file, *"owns no domain
capability"* — *"Connect, do not extract."* `rmg-piaar-system`'s repository-ownership table
agrees: the fabric owns gateways, identity, authn/authz, routing, audit, observability and
transport, while **domain-specific capabilities and downstream MCP implementations belong to
domain repositories**. Accord is an HVN Global domain capability, so it lives with its domain;
Creator OS orchestrates it but does not own its editorial doctrine or domain rules.

**Standing rule:** domain capability stays with the domain; the MCP fabric connects it; Creator
OS orchestrates it.

## Governing principles

1. **Tools provide capability; roles provide authority.**
2. Creator OS remains the durable workflow/control-plane authority.
3. MCP services provide governed domain capabilities and role-scoped tool surfaces; they do not become competing orchestration engines.
4. L0 is the starting autonomy level for the first Accord reference production: consequential gates remain human-approved.
5. Do not let a technically callable tool imply permission to use it.
6. Do not broaden the implementation footprint until the current phase exit criteria are satisfied.

## Audit disposition

The audit verdict is **STRUCTURAL GAPS**, not major rearchitecture.

The existing Creator OS spine should be protected:

- Postgres-backed production job queue with retry/backoff
- `(capability, provider)` renderer registry
- staged production records
- Drive-backed asset lifecycle
- Ad Index terminology and surfaces
- per-stage review UI
- aggregated health reporting
- working CI -> image publish -> deploy path

The missing layers are primarily:

- authority / actor / role / approval attribution
- durable pause for governed human gates
- an article-capable workflow parent that is not structurally tied to video productions
- machine-principal agent access

The implementation order below is designed to add those layers without replacing the existing working spine.

## Parallel, dated maintenance track — HeyGen A-Roll

**Added 2026-09-09. Client ported 2026-09-11 — see
[`heygen-v3-migration.md`](./heygen-v3-migration.md).** One repository item was time-critical
and belonged to no phase's scope: `packages/integrations/src/heygen.ts` called
`/v2/video/generate`, which HeyGen shuts down on **2026-10-31**. A-Roll is the only
client-backed renderer in the dispatch path, so following A1–A4 and then B–E in order could
have left it broken at a fixed date while this plan claimed to protect the working spine.

The client, its callers and its tests are now on v3, which also supplies the `Idempotency-Key`
that A-Roll decision **D-J3** makes a precondition of that track's step D.

It runs as an explicitly parallel track with that deadline, scoped in
[issue #53](https://github.com/RMoor-Industries-Ltd-Co/rmg-creator-os/issues/53) — plan first,
deliberately not folded into the Phase A pull request, which stays narrow.


---

# Parallel, dated implementation track — CapCut Pro Agentic Shorts Sprint

**Founder directive: 2026-12-07. Timebox: 20 Founder hours before vacation begins Friday,
2026-12-11. Primary target: short-form footage. Long-form is a fast follow, not part of this
track's acceptance gate.**

This track activates the video-production portion of Master Atelier without replacing the
governed phases below. It is intentionally narrow and builds on the already-working manual
CapCut final-cut loop in Contract 19.

## Audit gate — required before the implementation clock starts

The 2026-12-07 readiness audit is recorded in
[`audits/09-capcut-shorts-readiness-2026-12-07.md`](./audits/09-capcut-shorts-readiness-2026-12-07.md).

**Audit verdict: CONDITIONAL GO.** The 20 Founder implementation hours do not begin until the
official CapCut × ChatGPT integration proves an editable-draft round trip on the Founder's
actual account/workstation workflow, or the Founder explicitly accepts the semi-agentic fallback.

The audit also changes the preferred implementation order: test the supported CapCut integration
before building any bespoke local GUI-automation worker.

## Vacation media intake and routing lane

The ORR vacation workflow must support continuous daily ingestion while archive audit and editing
continue in parallel.

Drive intake root:

- `00_INTAKE/01_NEW_MEDIA` — Founder/mobile upload landing zone for new photos and videos.
- `00_INTAKE/90_NEEDS_REVIEW` — quarantine for media whose trip, lifecycle phase, privacy,
  social appropriateness, or destination folder cannot be determined confidently.

The intake router MUST:

1. inspect new media metadata first;
2. identify brand = ORR, trip, date/day, lifecycle phase, media type, and likely scene;
3. preserve the original asset; Drive routing should be a parent-folder move, not destructive
   re-encoding or duplicate upload;
4. move confidently classified media to the canonical raw-media folder for that trip/phase;
5. route ambiguous or potentially private/socially inappropriate media to `90_NEEDS_REVIEW`;
6. record source folder, destination folder, classification, confidence, and routing timestamp;
7. never move an item directly into selects, publishing, or archive merely because it appears
   visually strong;
8. allow the Assistant Editor audit to score and timecode the routed source later.

The existing GNUVERSE/ALLEN Drive capability already exposes audited folder-create/file-move
operations. The sprint should reuse that governed capability rather than inventing a second
Drive organizer.

This lane runs concurrently with production:

```text
DAILY VACATION CAPTURE
        ↓
00_INTAKE/01_NEW_MEDIA
        ↓
GNUVERSE / ALLEN ORGANIZER
        ├── confident → canonical ORR trip / phase folder
        └── ambiguous → 00_INTAKE/90_NEEDS_REVIEW
                         │
                         ▼
              Assistant Editor Audit
                         │
                 Selects / Opportunities
                         │
                         ▼
                    CapCut Production
```

The first completed short is therefore **not** a reason to stop the archive audit. Once the first
short proves the production path, new shorts may be processed while the broader Norwegian Aqua
audit, Drive normalization, and selects-library build continue in parallel.

## Ed + mathematical Brand Evaluator

The reusable Assistant Editor and versioned scoring/gating architecture is defined in
[`ed-brand-evaluator-architecture.md`](./ed-brand-evaluator-architecture.md).

This is a cross-brand Master Atelier capability. ORR/Norwegian Aqua is the first calibration
assignment. The first CapCut proof and evaluator calibration proceed in parallel; neither
authorizes autonomous publishing.

## Sprint objective

By the end of the 20-hour timebox, one raw vertical talking-head clip must be able to enter
Master Atelier / Social Manager and produce an **editable CapCut Pro project/draft** through a
machine-directed workflow that performs the repetitive editing work and stops for Founder
review before final delivery.

The minimum agentic path is:

```text
Raw vacation / talking-head footage
        ↓
Master Atelier video intake
        ↓
word-level transcript + edit plan
        ↓
rough-cut decision list
        ↓
CapCut Pro project/draft assembly
        ↓
branded captions + bounded graphic overlays
        ↓
machine QA
        ↓
Founder review / revision
        ↓
CapCut export
        ↓
existing Creator OS final-cut ingestion
```

The existing manual CapCut path remains the fallback and recovery path throughout this sprint.

## Definition of "up and running agentically"

The sprint is successful when all of the following are true for a real 9:16 short:

1. The Founder identifies one raw source clip and invokes one bounded edit command/workflow.
2. The system registers/probes the source and produces a word-aligned transcript.
3. The system proposes and applies a rough cut that removes clear dead air, false starts, and
   unwanted takes without requiring frame-by-frame manual cutting.
4. CapCut Pro opens/receives an editable project or draft containing the resulting sequence.
5. A short-form preset applies branded captions and at least one reusable graphics treatment.
6. The system produces a preview/review checkpoint rather than auto-publishing.
7. A timecoded Founder correction can be applied without rebuilding the entire project.
8. The approved edit exports from CapCut and returns through the existing
   `POST /productions/:id/final-cut` / final-video lifecycle.
9. No social post is published automatically as a side effect of editing.

## 20-hour milestone budget

| Milestone | Budget | Exit criterion |
|---|---:|---|
| **S0 — Scope + current-lane verification** | 1.0 h | Current download/re-upload CapCut loop and final-video pin are verified; one short-form acceptance fixture is selected. |
| **S1 — CapCut control proof** | 2.0 h | A local agent can create/open a CapCut project or editable draft, import one clip, make one deterministic timeline change, save, and read back/visually verify the result. |
| **S2 — Intake + transcript + edit plan** | 3.0 h | Source metadata, word-level transcript, and durable rough-cut plan/EDL exist for the fixture clip. |
| **S3 — Agentic rough cut in CapCut** | 4.0 h | The fixture's raw A-roll is assembled into an editable rough cut in CapCut from the persisted plan. |
| **S4 — Shorts finish preset** | 4.0 h | 9:16 canvas, branded captions, safe-zone rules, and 1–3 reusable overlay/graphic treatments are applied. Complex animation is rendered externally and placed as media rather than keyframed through fragile UI automation. |
| **S5 — Review, revision, export round trip** | 3.0 h | Founder can give at least one timecoded revision, receive the corrected draft, approve it, export it, and re-ingest the final through the existing Creator OS lane. |
| **S6 — Field hardening + vacation capture readiness** | 2.0 h | A second real clip completes the path; capture/import checklist and known limitations are documented. |
| **Contingency reserve** | 1.0 h | Held for CapCut connector/local-machine friction. |

**Total: 20.0 hours.**

## Hard go/no-go gate

**S1 must pass inside the first 3 total sprint hours (S0 + S1).**

If CapCut cannot be controlled reliably enough to create/import/change/save an editable project
within that window, the sprint MUST NOT consume the remaining hours reverse-engineering brittle
screen coordinates. Fall back to the existing manual CapCut handoff while keeping the agentic
front half:

```text
intake → transcript → edit plan → generated assets/captions package → human import to CapCut
```

That fallback still improves vacation production immediately and preserves later work toward a
more capable adapter.

## Shorts preset — required v1 behavior

The first preset is intentionally constrained:

- format: 9:16 vertical;
- primary use: Founder talking-head / direct-to-camera short;
- rough cut: remove clear dead air, filler clusters, false starts, and abandoned takes;
- captions: word-timed, brand vocabulary corrected, safe-zone aware;
- graphics: title/callout/counter/lower-third class only for v1;
- motion graphics: prefer pre-rendered transparent overlays (for example HyperFrames-style
  output) over CapCut-native multi-layer keyframe construction;
- audio: dialogue-first; simple normalization/leveling only in v1;
- human gate: required before export is treated as canonical;
- publishing: out of scope for the sprint.

## Explicit non-scope for the 20-hour sprint

Do not spend the shorts sprint on:

- autonomous web B-roll acquisition;
- long-form multi-chapter editing;
- advanced motion tracking;
- generalized NLE abstraction across Premiere/Resolve/Final Cut;
- automatic preset self-modification without Founder acceptance;
- autonomous publishing;
- replacing the existing Creator OS production model;
- a new repository, queue, or control plane.

## Long-form fast follow

After the shorts exit gate is proven, long-form should reuse the same intake, transcript,
editorial-plan, CapCut adapter, review, and export path. The additional long-form work is:

- chapter/segment planning;
- long-form pause/take-selection policy;
- B-roll/visual-beat plan;
- per-segment graphics plan;
- partial render/revision cache;
- music/SFX policy over longer durations;
- long-form QA and export profile.

**Planning estimate: 10–16 additional focused hours after the shorts MVP**, assuming S1 proves
the CapCut control surface. This estimate is not an authorization to widen the current sprint.

## Universe impact for this sprint

| Master Atelier Universe member | Classification | Sprint responsibility |
|---|---|---|
| `rmg-creator-os` | **REQUIRED UPDATE** | Owns durable video workflow state, CapCut handoff/adapter boundary, review state, final-cut ingestion, and the implementation plan. |
| `rmg-piaar-system` | **REQUIRED UPDATE — governance/initiative only** | Records the Founder activation and sprint scope in the fleet initiative registry. |
| `rmg-ai` | **AFFECTED / REVIEW** | May later supply ALLEN/ALLIE reasoning or an agent entrypoint; no code change is required to prove the shorts MVP. |
| `rmg-piaar-mcps` | **AFFECTED / REVIEW** | Shared MCP fabric remains available if a governed connector is needed; do not move CapCut domain logic into the fabric for this sprint. |
| `rmg-preview-gateway` | **NOT APPLICABLE to MVP** | No client-preview surface is required for vacation shorts. Revisit when remote review becomes a requirement. |

This applicability-first classification prevents the phrase "update the Universe" from becoming
a requirement to mutate every member repository.

## Sprint closeout evidence

Close the track only with:

- one recorded fixture raw clip;
- transcript/edit-plan artifact;
- editable CapCut project/draft;
- first-pass preview;
- Founder revision evidence;
- exported final;
- Creator OS final-video record/readback;
- known-limitations note;
- hours actually consumed per milestone.


---

# Phase A — Stabilize the Existing Execution Lane

## Objective

Repair live job-execution and publish-path weaknesses before adding agentic access.

These items are valuable even if the Accord initiative were cancelled.

## Required work

### A1. Atomic job claim

Replace the current non-atomic `SELECT ... LIMIT 1` followed by separate `UPDATE` behavior with an atomic claim strategy.

The implementation must guarantee that concurrent workers cannot dispatch the same queued job.

Acceptance conditions:

- one queued job can be claimed by only one worker;
- claim includes worker identity;
- claim includes a lease/lock expiration;
- concurrent claim test proves no duplicate dispatch;
- paid provider jobs cannot be duplicated through a claim race.

### A1b. A dispatcher, and a machine-usable way to reach it

**Added 2026-09-09.** A1's acceptance conditions describe a queue that is safe when workers
contend for it, and say nothing about whether any worker runs. In the deployed system, none
did: a repository-wide search for `/worker/tick` found only the route declaration, and
`infra/control-server/docker-compose.yml` defines neither a worker process nor a scheduler that
invokes it. The only crontab entry in `infra/` is the 03:30 database backup. Phase A could
therefore have passed its exit gate with queued work never dispatched.

The route was also unreachable *and* unprotected at once: the global session-cookie hook guards
it before its own `x-worker-secret` check, so a headless caller receives `401`; and that check
read `if (WORKER_SECRET && secret !== WORKER_SECRET)` while `WORKER_SECRET` was set nowhere in
`infra/` or `.github/`, making it a no-op.

Acceptance conditions:

- a dispatcher exists that survives normal container restarts, using an existing infrastructure
  primitive rather than a new service, broker, or repository;
- worker execution authenticates on a **machine** credential that fails closed when
  unconfigured, without weakening session authentication or making the routes public;
- the machine credential is distinct from any future agent/MCP credential — worker execution
  authority and agent authority stay separate surfaces;
- enabling execution of paid work is an explicit deployment decision, not a side effect of
  deploying the build.

### A1c. Cancellation is an atomic transition too

**Added 2026-09-09.** A1's conditions covered worker-versus-worker claims only. `DELETE
/queue/:id` read the job and then updated it by id with no status predicate, so a cancel racing
a claim could have both succeed — the caller told "cancelled" while the worker dispatched paid
work and wrote `done` — and the same path could rewrite an already-completed job to `cancelled`.

Acceptance conditions:

- cancellation is one conditional statement, not read-then-write;
- `queued -> cancelled` and `running-with-expired-lease -> cancelled` are the only transitions it
  may make; a live lease is refused;
- a terminal job (`done`, `failed`) can never be rewritten to `cancelled`;
- concurrency tests cover cancel-versus-claim, not only claim-versus-claim.

### A2. Lease and recovery / reaper

A worker crash must not strand a job in `running` forever.

Acceptance conditions:

- claimed jobs have a lease expiration;
- expired leases are discoverable;
- a safe recovery/reaper path returns eligible work to a recoverable state or explicitly fails it according to policy;
- operators do not require direct SQL to recover stranded jobs;
- recovery is observable and auditable.

### A3. Idempotency

Introduce idempotency at the execution boundary for operations that can incur external side effects or cost.

Acceptance conditions:

- duplicate requests with the same idempotency identity do not execute paid work twice;
- retry and worker recovery preserve idempotency identity;
- result persistence is associated with the idempotency key;
- tests cover lost-response/retry behavior.

### A4. Enforce delivery approval on publish

`POST /productions/:id/publish` must not fall back to an arbitrary completed render when an approval gate is required.

Acceptance conditions:

- publish reads the authoritative delivery approval record;
- missing/unapproved delivery returns a blocked response;
- the published asset is the asset covered by the approval evidence;
- tests prove a completed-but-unapproved render cannot publish.

## Phase A exit gate

Do not begin Phase C agent access until all four controls are implemented, tested, and deployed through the normal CI/CD path.

---

# Phase B — Add L0 Governance Primitives

## Objective

Make human approval, authority and long-running pause first-class durable system state.

## Required work

### B1. Actor / principal representation

Creator OS must be able to attribute consequential actions to an authenticated actor/principal and associated role.

Minimum information:

- actor/principal id
- actor type (human, service, agent/machine principal)
- role / authority context
- source system / authentication context where relevant

Do not treat the actor record alone as authorization policy; authorization may be delegated to the MCP/fabric layer while Creator OS records evidence.

### B2. Approval evidence

Approval records must include:

- approver identity
- approver role
- decision
- timestamp
- object/package/asset scope
- optional required note/reason
- provenance/source of the action

Approval must be durable evidence, not a UI boolean.

### B3. Durable pause / awaiting approval

Introduce a governed state that allows a workflow to pause without being treated as failed or running.

Conceptual state: `awaiting_approval` or equivalent.

Acceptance conditions:

- job/workflow can enter the pause state intentionally;
- it is not claimable by a worker while waiting;
- an authorized transition can resume it;
- rejection/revision has an explicit path;
- the dashboard/report surface can show what is waiting and for whom.

### B4. Article-capable workflow parent

Remove the requirement that every future production job must be parented to a video-shaped `productions` row.

Introduce or extend a generic production/workflow parent capable of representing at least:

- video production
- Accord editorial/article production
- future Master Atelier production types

Do not redesign all existing video entities unnecessarily. Preserve compatibility with the existing lane.

## Phase B exit gate

A synthetic Accord-like workflow must be able to exist, pause for founder approval, record who approved in what role, and resume without external MCP integration.

---

# Phase C — Establish the Agent Front Door

## Objective

Allow authorized machine principals to supervise and advance Creator OS workflows only after the control plane can safely attribute, pause, authorize and recover work.

## Required surface

Final paths may vary, but provide equivalents of:

- `POST /agent` — authenticated command/request entry; external URL `/api/agent`
- `GET /agent/report` — operational/status report; external URL `/api/agent/report`

**Paths are gateway-relative.** Caddy fronts the control server with `handle_path /api/*`, which
**strips** the `/api` prefix before forwarding, which is why every existing gateway route is
registered without it. Registering `/api/agent` in Fastify would make a client request to
`/api/agent` arrive as `/agent` and 404; only `/api/api/agent` would reach it. Register the
gateway-relative path and treat `/api/...` as the external URL, or change the proxy contract
deliberately.
- approvals read surface
- attributed transition/action endpoint

Use the existing Cappo / Constance / Vale machine-principal pattern as a reference rather than inventing an incompatible model.

## Security requirements

- default deny;
- dedicated machine-principal credentials;
- no secrets returned by report endpoints;
- every consequential transition attributed;
- tool access does not imply authority;
- idempotency applies to agent-triggered actions;
- failure returns a durable state plus an operator-visible control path.

## Phase C exit gate

An authorized test machine principal can request a permitted transition and retrieve status, while an unauthorized principal cannot invoke that transition. All actions are attributed and durable.

---

# Phase D — Accord L0 Reference-Run Readiness

## Objective

Prepare the minimum cross-system path for the first governed Accord reference production before introducing the Accord domain MCP.

## Required decisions / dependencies

### D1. HVN canonical brand identity

Resolve the current open relationship among HVN BrandKey, store identity, site/domain identity and Word Art/Accord scope.

This is a hard blocker because validation, branding rules and production metadata need one canonical representation.

### D2. Gate A transport in `hvnglobalco-com`

Define the minimum authorized transport for an Accord package/work item to enter the governed Master Atelier flow.

Do not overbuild the HVN Global application. The first transport may be deliberately narrow, but it must be explicit, authenticated and attributable.

### D3. Approval authority — ratified 2026-09-09

**HVN Global owns the approval decision. Creator OS owns the durable evidence and the workflow
consequence of that decision.** This preserves the boundary already implied by contract 20/32
and contract 31 without creating a second approval authority.

`hvnglobalco-com`:

- presents the governed Accord asset/package for founder review;
- authenticates, or receives, the authorized founder decision through the approved
  human-principal path;
- determines `APPROVED`, `APPROVED_WITH_NOTE`, or `REJECTED`;
- remains the domain authority for whether the Accord creative is approved.

`rmg-creator-os`:

- does **not** independently approve Accord creative;
- receives an attributed approval event/evidence from the HVN domain;
- records the package revision/digest, decision, approving principal, role, timestamp, notes and
  provenance;
- advances or pauses the Master Atelier workflow based on that authoritative evidence.

The distinction, stated so no implementation has to infer it:

```text
HVN domain:   "Was this creative approved?"
Creator OS:   "An authoritative approval occurred; what does the workflow do next?"
```

**No Creator OS code path may synthesize, infer, or independently grant Accord creative
approval.** Recording an approval and making one are different operations, and only the first
belongs here.

The authorized principal/fabric layer still determines whether a caller may execute the
approval action; how a human founder principal is authenticated through the fabric is the
combined D-F / D-H identity decision, which remains open.

### D4. MCP policy clarification

**Narrowed 2026-09-09.** Half of what this item once implied is already settled and needed no clarification. Contract 14's ⚠️ "MCP + OAuth = assistant-in-loop only" row carries an explicit callout limiting it to PIAAR *consuming* somebody else's MCP server; PIAAR *publishing* its own tools as a machine-authenticated MCP server is stated to be headless-safe, is contract 26, and is already live in `rmg-ai`. Nothing forbids the Accord MCP this plan proposes. (The audit's decision **D-A**, which claimed the opposite, is withdrawn — see `docs/atelier/audits/08-open-decisions.md`.)

What genuinely remains open is narrower: **machine-principal *consumption* of an external MCP server.** The ⚠️ row still binds where it applies — a headless stage must not borrow a person's OAuth session to reach SuperCool, ClickUp or Google Docs. Clarify policy so that an authenticated machine principal consuming an external MCP server, where one is available on machine credentials, is explicitly governed rather than implicitly allowed.

## Reference-run constraint

The first Accord run remains L0. No consequential gate is automatically approved.

## Phase D exit gate

A representative Accord article/work item can enter Creator OS, move through the generic workflow, pause for the upstream founder gate, **record the authoritative approval evidence produced by the HVN domain — bound to the exact package revision — and apply the corresponding workflow transition**, then resume, without requiring the future Accord MCP to compensate for missing Creator OS governance.

Creator OS **performs the workflow transition; it does not perform or decide the approval.** The
exit gate is met by recording an upstream decision and acting on it, never by producing one.
See D3.

---

# Phase E — Accord / HVN MCP Integration

## Objective

Implement the governed Accord/HVN image-and-content pipeline capability inside
`RMoor-Industries-Ltd-Co/hvnglobalco-com` as a downstream domain MCP, register it in
`rmg-piaar-mcps`'s downstream configuration with its own per-principal credential reference,
and reach it from Creator OS through the authorized machine-principal path. The fabric routes;
it does not host the domain logic.

The governing contract is maintained in `rmg-piaar-system` as **Contract 30 — Accord / HVN Image & Content Pipeline MCP**.

## Repository boundary

Do not create `accord-pipeline-mcp` as a separate repository.

Conceptually:

```text
hvnglobalco-com/                 domain — owns the capability
  <accord MCP surface>           package validation, brand rules, distinctiveness

rmg-piaar-mcps/                  fabric — owns the front door only
  config/business/downstream.json    registration + credentialRef (a NAME, never a value)
  packages/{authn,authz,routing,audit}

rmg-creator-os/                  control plane — owns durable workflow state
```

Use the actual repository conventions discovered during implementation. Note that
`rmg-piaar-mcps` names environment variables rather than storing values, and its security
packages carry zero runtime dependencies — a domain capability placed there would violate both.

## Ownership split

### Creator OS

Owns:

- production/workflow identity
- durable job/workflow execution state
- pause/resume
- actor/role attribution
- approval evidence
- orchestration

### Accord MCP

Owns:

- Accord package schema
- structural package validation
- visual/rule findings
- brand contamination checks
- distinctiveness operations
- domain-specific role-scoped tools
- determination that domain requirements for promotion readiness are satisfied

### MCP authorization layer

Owns:

- machine-principal authentication
- tool exposure
- default-deny authorization
- credential isolation

Do not duplicate Creator OS workflow state inside the MCP.

## Accord package requirements

The MCP design must enforce at least:

- article/content `copy`
- prompt/spec records
- generated image candidates mapped one-to-one to prompts
- metadata linking prompt -> asset -> placement -> findings/approval
- downstream promotion content only after the authorized boundary

A package missing required copy or another required component must fail at submission with a specific error.

## Required validation

Before founder review is reachable:

- complete prompt/image pairing;
- real/non-empty valid images;
- no missing required content;
- prohibited visible smoke check where applicable;
- cross-brand text/logo/mark check against explicit allowed marks;
- standalone-vs-composite placement check;
- HVN branding-discipline check;
- distinctiveness comparison against the canonical log.

Where a visual rule cannot be checked reliably enough by automation, require an explicit attributed CC attestation. Never silently pass an uncertain check.

## Role boundary acceptance tests

The Phase E implementation must reproduce and permanently block the three historical failure classes:

1. A coordinating agent cannot invoke canonical image generation through the Accord MCP.
2. A package with prohibited visual content or wrong-brand contamination cannot silently reach approved/promotion-ready state.
3. A package without the article copy cannot be accepted as complete.

Founder visual approval remains founder-only.

## Master Atelier read boundary

Distinguish two uses:

- **Control plane:** authorized Master Atelier orchestration can inspect status and request allowed domain actions.
- **Downstream promotion:** promotion/publishing consumers can consume only `PROMOTION_READY` packages and cannot mutate upstream creative state.

## Migration

Do not break Article 1/2 or existing Drive/Markdown history.

- inventory existing artifacts first;
- map them into the new schema without fabricating provenance;
- preserve rejected/superseded assets;
- keep Drive as an asset location during transition;
- after successful governed runs, determine which manual Markdown/folder controls can become generated views.

## Distinctiveness timing

Distinctiveness-log write-back may not block Article 1, but it must be operational before Article 2 or the no-repeat control becomes unenforced.

## Phase E exit gate

One Accord package completes the MCP-backed L0 path with complete audit evidence, role-scoped tool enforcement, validation findings, founder approval, and a valid `PROMOTION_READY` output consumed by Master Atelier without upstream authority leakage.

---

# Phase F — Distribution / Publishing Evaluation

## Objective

Evaluate publishing architecture only after the governed content pipeline reaches the real distribution boundary.

## Current disposition

Social publishing is not required for Phases A–E.

**This defers choosing a publishing architecture. It does not defer A4.** Hardening the existing
Postiz-backed `POST /productions/:id/publish` path — reading the authoritative delivery approval
record and failing closed — is mandatory Phase A work and gates Phase C agent access, exactly as
A4 and the Phase A exit gate state. Nothing in this phase permits that to slip to Phase F; a
publish path that is live today and unenforced is the more urgent of the two problems.

The 2026-09-08 audit established:

- Creator OS does not currently use `Social_Manager_v2.0`.
- No implemented Social Manager service is required for the current Accord MCP work.
- Creator OS documentation currently models Social Manager around self-hosted Postiz.
- Creator OS does not yet expose a generic `PublishEngine` abstraction.

Therefore `Social_Manager_v2.0` is **Deferred / Not Required for Current Initiative**.

## Phase F bounded evaluation

When publishing becomes necessary, compare:

1. Postiz-backed publishing;
2. direct provider APIs;
3. a hybrid provider-adapter model;
4. any proven alternative that preserves one Master Atelier publishing contract.

If `Social_Manager_v2.0` is evaluated, inspect its actual implementation before deciding whether to adopt, adapt, partially reuse, replace or archive it. Do not merge systems merely because they share the name Social Manager.

## Decision requirement

Publishing architecture is an ADR-level decision and must be explicit before adding another production publishing path.

---

# Deferred / Later Capabilities

The following should not block the first Accord governed run unless later evidence changes the dependency graph:

- full initiative entity inside Creator OS
- comprehensive generic audit-log subsystem beyond the minimum approval/action evidence
- generalized artifact-lineage platform
- structured logging overhaul
- advanced alerting
- producer-type registry
- automated promotion-package authoring
- multi-platform distribution
- analytics / attribution feedback loop
- higher autonomy levels

These are legitimate future-state capabilities but should not widen the current implementation footprint prematurely.

# Founder decisions

The current decision register for this plan is:

| Decision | Current recommendation | Timing |
|---|---|---|
| MCP policy vs. Contract 14 | Distinguish assistant-session MCP from authenticated machine-principal MCP | Before Phase E; policy clarified by Phase D |
| Queue architecture | Ratify the existing Postgres queue unless another requirement justifies migration | Phase A/B; BullMQ is not required to remove current blockers |
| HVN canonical identity | Resolve once for Accord, Word Art and future production | Hard blocker before Phase D exit |
| Producer/workflow state | Creator OS owns durable state | Ratify before Phase B implementation |
| Publishing architecture | Defer and run bounded evaluation | Phase F |
| Approval authority | Creator OS records evidence; authorization delegated to authorized principal layer | Before Phase B/C completion |
| Contract numbering collisions | Resolve clerically in governance repo without affecting implementation sequencing | As governance cleanup |

# Security maintenance track

The audit also surfaced Dependabot findings on the default branch. Dependency remediation should be handled as a separate security-maintenance track so it is not mixed with the Accord implementation scope.

Do not ignore high-severity vulnerabilities, but do not silently combine dependency upgrades with workflow/governance PRs unless a vulnerability directly blocks or compromises the current phase.

# Change discipline

For each phase:

1. document exact scope;
2. implement locally/development first;
3. run unit/integration tests appropriate to the control being changed;
4. open a focused PR;
5. require CI to pass;
6. deploy through the normal GitHub-driven path;
7. validate production only after deployment;
8. document the milestone and observed behavior before widening scope.

Do not use direct production edits to substitute for deploy parity unless an explicitly authorized emergency requires it.

# Program milestones

| Milestone | Definition |
|---|---|
| **M-A** | Existing execution lane is concurrency-safe, recoverable, idempotent and publish-gated |
| **M-B** | Creator OS can durably represent actors, approvals, pauses and article-shaped workflow state |
| **M-C** | Authorized machine principals can interact with Creator OS through an attributed, default-deny agent surface |
| **M-D** | First Accord-like L0 workflow can run through Creator OS governance without the Accord MCP |
| **M-E** | Accord MCP is implemented inside `hvnglobalco-com`, registered as a downstream in `rmg-piaar-mcps`, and one L0 package reaches `PROMOTION_READY` under enforced role/validation rules |
| **M-F** | Publishing architecture is deliberately selected and integrated behind a stable Master Atelier distribution contract |

# Definition of success for the initiative

The initiative succeeds when Master Atelier can take an Accord work item through a governed, attributable and recoverable production lifecycle where:

- coordinating agents cannot acquire specialist authority simply because a tool is reachable;
- incomplete packages fail structurally;
- visual/brand rule findings are system-enforced or require explicit attributed attestation;
- founders approve actual validated candidates rather than checklist defects;
- workflow state can pause safely and resume deliberately;
- MCP capabilities live in the centralized company MCP repository;
- Creator OS remains the durable orchestration authority;
- downstream promotion consumes only governed `PROMOTION_READY` outputs;
- publishing remains a separate, deliberate integration decision rather than an accidental dependency.
