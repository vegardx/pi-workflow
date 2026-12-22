# Changelog

`@vegardx/pi-workflow` follows semantic versioning over the four frozen
surfaces described in
[docs/contracts.md "Public API and stability"](docs/contracts.md#public-api-and-stability).
`WORKFLOW_CONTRACT_REVISION` is tracked independently in
[docs/compatibility.md](docs/compatibility.md).

## Unreleased

### Security

- Dynamic workflow source runs in its own process inside an operating-system
  sandbox instead of a thread of the Pi process. Source could escape `node:vm`
  and act with the user's full authority, already while a proposal was being
  read and before anyone approved it.

### Breaking

- Dynamic workflows need `sandbox-exec` (macOS) or `bwrap` (Linux) and are
  refused without it. The host API digest rotates, so earlier approvals no
  longer apply. `DYNAMIC_VM_SYNC_WAIT_MS` is gone.
- Quitting Pi pauses running workflows instead of cancelling them. The next
  session in the project offers to resume each one, as it does after a crash.
- `resume` without `taskId` continues every interrupted task instead of
  refusing when there are several.

### Added

- A workflow written for one task can name the agents this package ships.

### Fixed

- Stopping a dynamic workflow while its Linux sandbox was still starting could
  wait forever.
- A run is no longer refused as "lease unavailable" when nothing listens on its
  port: an outgoing connection uses it, or it was released a moment ago.
- `workflow_wait` ends when its turn is interrupted, so Escape works and
  quitting no longer hangs on it. The run continues.
- A run whose session crashed can be resumed: leftover agents are reconciled
  first instead of failing the run.
- A resumed worktree task can finish. Its hand-off names the attempt that
  created the worktree, which was rejected, and the usage lost when the earlier
  attempt was cut off failed the run, whether a person or the task's own
  `resume` policy continued it.

## 8.0.0

Major release: models are routed, not named. Every builtin role that does not
inherit the session model asks the host's router for one through `modelRole`,
the host's model admission fences what the router answers, the stand-in model
constants are gone, and `plan-to-ship` gains an adjudication stage. A routed
agent task persists the router's evidence beside its spec, so
`WORKFLOW_CONTRACT_REVISION` becomes 27, and a release that cannot read the
previous revision's runs is a major. A host pinning `>=7.0.0 <8` moves to
`>=8.0.0 <9`.

### Breaking

- **Revision 27 refuses revision-26 state.** Journals, snapshots, run records,
  decision records and dynamic proposals written by 7.0.0 are not read; there
  is no migration. The dynamic host API digest rotates.
- **The tier vocabulary is `fast | light | normal | frontier`** in
  `MODEL_ROLE_TIERS`, `ENVELOPE_TIERS`, `ReviewTier` and the compiled document.
  `light | standard | heavy` are refused like any unknown value; nothing maps
  them. An authored review (a `plan-to-ship` `reviews[]` entry or
  `policy.reviewDefault`, a `deep-review` lens) names `light` or `normal`:
  `frontier` is refused by name ("frontier is never a review lens"), and so is
  `fast` ("fast runs only as a standing sweep"). `reviewDefault.tier` defaults
  to `normal`.
- **The stand-in models are removed.** `MODEL_PROVIDER`, `MODEL_ID`,
  `DIVERSE_MODEL_ID`, `THINKING_BY_TIER`, `tierModel`, `Envelope.model` and the
  review fan-out's `diversity` seam (`ReviewDiversitySeam`,
  `ResolvedReviewLens.diverseStandIn`) are gone, with every stand-in log line.
  There is no tier-to-thinking table outside the `staticModelRouting` test
  double: the router decides the thinking level.
- **Routing is required by the builtins.** `plan-to-ship`, `deep-review` and
  `deep-research` declare `needs.modelRouting: true` and are refused before a
  run exists on a host with no router: "<name> resolves models through
  routing, and this host has none." Review lenses ask for `{ persona:
  "code-review", tier, family: "other" when diverse }` (an exact
  `provider/model` pin still wins, at the review stage's thinking level), the
  normalize call and the receipt for `{ persona: "codebase-research", tier:
  "light" }`, `deep-review` for `code-review` at `normal`, and `deep-research`
  for `codebase-research` at `normal`, its cross-checks for another family.
- **`WorkflowServiceOptions.modelRouting` is a provider**, `() =>
  ModelRoutingPort | undefined`, read at every run start and every drive.
- **`reviewFanOut` and `reviewLenses` take `modelRole`** for a lens that pins
  nothing, narrowed by the lens's `tier` and `diverse`; a diverse or tiered
  lens with neither a pin nor a role is refused.
- **The review record is revision 2** (`pi-workflow/reviews-record`): reviewers,
  `reportedBy` entries and the normalizer carry the router's optional `alias`,
  `tier` and `family`; clusters carry an optional `adjudication` and the record
  an optional `adjudicator`; `ReviewCounts` gains `contested`, `upheld`,
  `overruled` and `undecidable`.
- **The compiled stage document admits `adjudicate`**, and `plan-to-ship`
  derives it after `recheck` for every reviewed deliverable under
  `policy.resumes: 1`. `plan-to-ship` is `meta.version` 7.
- **`@vegardx/pi-subagent` `0.21.0` (exact) is required**, up from `0.20.0`,
  at contract revision 13 with the new required feature
  `hostModelAdmission: true`. Revision 12 is refused.
- **The shipped agent templates admit `host`.** Every template lists `host` in
  `allowedModels` and names no default `model`; `implementer` and `planner`
  keep `inherit`. A host must register pi-subagent's model-admission provider
  (`registerModelAdmissionProvider` from
  `@vegardx/pi-subagent/model-admission-provider`) and admit every model its
  router answers and every session model it runs on, or every builtin task is
  refused at preflight with "model exceeds ceiling: <model> (template admits
  host, no host model admission provider answered)".

### Added

- **The model-routing provider bus protocol**:
  `registerModelRoutingProvider(events, port)` and
  `resolveModelRouting(events)` on channel
  `@vegardx/pi-workflow/model-routing-provider/request/v1`, failing closed
  with `ModelRoutingProviderError` code `duplicate` or `invalid`; every
  `resolve()` answer is checked and a bad one is a named `ModelRoutingError`.
  The extension installs it per run, and the runtime contract advertises
  `modelRoutingProvider: true`.
- **`needs.modelRouting`**, reported by `workflow_list` and
  `workflow_validate`, and `modelRoutingRefusalMessage`.
- **Routing evidence on the journal**: a routed agent task persists
  `modelResolution { alias?, tier?, family? }` outside identity, re-used on
  replay, and `ctx.settled` hands a definition `model { provider, id,
  thinking, alias?, tier?, family? }`.
- **Adjudication in `plan-to-ship`**: `adjudicate-<d>`, one optional read-only
  `frontier` judge of another family at the resumed hand-off, rules `upheld |
  overruled | undecidable` on every cluster the implementer declined or called
  out of scope, every id exactly once; a refused or failed ruling leaves the
  clusters unadjudicated and is logged, never retried. The gates, the receipt
  note and `shipSummary` count the rulings, and say the deliverable's spec is
  the likely problem when at least two clusters and at least half of them
  (`CONTESTED_SPEC_RATIO`) were contested. The `adjudicator` agent template
  ships with it, the envelope gains the `adjudicate` row, and narration the
  `adjudicate` kind.

### Fixed

- The README and the `agentRootsFor` comment said a host's agent definition
  overrides a shipped template; under pi-subagent's `agentRootsFirst` the
  shipped template wins, and both now say so.

## 7.0.0

Major release: pi-subagent 0.20.0 (contract revision 12) is required. A full
host no longer refuses attempts at once: an attempt waits for a free VM slot
and, if none frees in time, fails with the new code `capacity` and zero usage
that is complete. pi-subagent's `ClassifiedFailureSchema`, embedded in every
persisted subagent settlement, gains that code, so `WORKFLOW_CONTRACT_REVISION`
becomes 26, and a release that cannot read the previous revision's runs is a
major. A host pinning `>=6.0.0 <7` moves to `>=7.0.0 <8`.

### Breaking

- **Revision 26 refuses revision-25 state.** Journals, snapshots, run records,
  decision records and dynamic proposals written by 6.0.0 are not read; there
  is no migration. The dynamic host API digest rotates.
- **`@vegardx/pi-subagent` `0.20.0` (exact) is required**, up from `0.19.0`,
  at contract revision 12 with the new required feature `capacityWait: true`.
  Revision 11 is refused.
- **`WorkflowSubagentBinding` gains the required `maxSlots`**, the host's
  concurrent VM slots. An embedder that supplies its own
  `WorkflowServiceOptions.subagents` must report it; a binding without a valid
  count (an integer from 1 to 32) is refused before the run exists with "The
  subagent binding reports no valid host VM slot count."
- **`WORKFLOW_RUNTIME_CONTRACT.requiredSubagent` no longer has pi-subagent's
  whole contract shape.** It names the revision and the features; pi-subagent's
  new `capacity` is a host setting, not a requirement, and is not published.

### Added

- **Concurrency is clamped to the host's VM slots.** A run's effective
  concurrency is also bounded by pi-subagent's `capacity.maxSlots` (default
  16, host-wide). A definition that asks for more is clamped, not refused;
  `run-created` records `concurrencyClamp` once and the run's log reads
  "Concurrency clamped from <n> to <slots>: the host has <slots> VM slots,
  shared by every run." Nested runs are clamped on their own; the slots are
  not partitioned, and pi-subagent's slot wait serialises the rest.
- `createWorkflowSubagentProvider` takes an optional agent directory, from
  which it reads pi-subagent's settings with pi-subagent's own reader.

### Fixed

- Two runs fanning out side by side on a small host no longer fail on
  "Workflow child usage evidence is incomplete." when the host runs out of VM
  slots: a refused attempt is a `capacity` failure (retry `backoff`) with
  complete zero usage, so an optional task spends its backoff retry and then
  fails, and the run ends `completed-degraded`.
- The implementer's cache instruction names pi-subagent 0.20.0's guest cache
  root, `/var/cache/pi-subagent`, instead of `/tmp/cache`.

## 6.0.0

Major release: pi-subagent 0.19.0 (contract revision 11) is required. A guest
below 1 GiB never booted, so pi-subagent's `MemoryBytesSchema` now spans 1 GiB
to 4 GiB in 64 MiB steps. That schema is part of `AgentTaskRequestSchema`, so a
revision-24 agent task spec may no longer validate: `WORKFLOW_CONTRACT_REVISION`
becomes 25, and a release that cannot read the previous revision's runs is a
major. A host pinning `>=5.0.0 <6` moves to `>=6.0.0 <7`.

### Breaking

- **Revision 25 refuses revision-24 state.** Journals, snapshots, run records,
  decision records and dynamic proposals written by 5.0.0 are not read; there
  is no migration. The dynamic host API digest rotates.
- **`@vegardx/pi-subagent` `0.19.0` (exact) is required**, up from `0.18.0`,
  at contract revision 11 with an unchanged feature set. Revision 10 is
  refused.
- **`memoryBytes` below 1 GiB is refused.** `AgentTaskRequestSchema` and
  `AgentTaskAuthoringRequest.memoryBytes` accept a multiple of 64 MiB from
  1 GiB to 4 GiB. The materializer's refusal reads "agent memoryBytes must be
  a multiple of 64 MiB from 1 GiB to 4 GiB", built from pi-subagent's
  `MIN_MEMORY_BYTES`, `MAX_MEMORY_BYTES` and `MEMORY_GRANULARITY_BYTES`.
  The builtin workflows already ask for 2 GiB (worktree stages) or name
  nothing.

### Changed

- pi-subagent no longer charges guest boot time to `attemptTimeoutMs`; a boot
  that hangs fails as `sandbox-launch`, which pi-subagent classifies and the
  workflow relays unchanged.

## 5.0.0

Major release: the review loop of `plan-to-ship` is redesigned around a
resumed implementer. Reviewers report standard findings, the harness clusters
them without judging, and the agent that wrote the change answers each one in
its own session; the separate fixer and the model synthesis are gone.
`WORKFLOW_CONTRACT_REVISION` becomes 24 for the persisted continuation, and a
release that cannot read the previous revision's runs is a major. A host
pinning `>=4.0.0 <5` moves to `>=5.0.0 <6`.

### Breaking

- **Revision 24 refuses revision-23 state.** Journals, snapshots, run records,
  decision records and dynamic proposals written by 4.0.0 are not read; there
  is no migration. The dynamic host API digest rotates.
- **`@vegardx/pi-subagent` `0.18.0` (exact) is required**, up from `0.17.0`,
  at contract revision 10 with `resumeAtHandoff: true`.
- **`plan-to-ship`'s output changes shape.** `findings[]` and the per-lens
  `reviews[]` are replaced by `reviews[]`: one `ReviewsRecordSchema` record per
  reviewed deliverable. `deliverables[].verifyRounds` becomes `resumed`.
  `shipSummary.deliverables[]` carries `summary`, `reviews?` and `check`. The
  ship gate's inputs are `plan`, `summary-<d>`, `reviews-<d>` and `check-<d>`.
- **`policy.maxFixRounds` is refused by name**; `policy.resumes` (0 or 1,
  default 1) replaces it.
- **The component library changes shape** (it is unfrozen): `verifyAndFix`,
  `fixFindings`, `synthesizeFindings`, their schemas and the `fix` envelope row
  are removed. The compiled stage document's kinds are `implement`, `check`,
  `review-fan-out`, `normalize`, `resume` and `gate`.
- **Narration**: the `fix` kind is gone; `normalize` and `resume` are new, and
  `recheck-<d>` narrates as `check`.

### Added

- **Continuations (`continueFrom`).** An agent task may continue the child
  run of a task whose hand-off it takes as input: the launcher persists a
  continue intent and calls pi-subagent's resume at hand-off with the task's
  rendered message instead of launching. The continuation shares its
  producer's run, and its hand-off is the run's latest export — the
  producer's, unchanged, when it changed nothing.
- **`ctx.settled` attribution**: each result carries the `attempt` (subagent
  run and attempt) the journal says settled it.
- **The `pi-workflow/reviews-record` builtin support task** (`reviewsRecordTask`
  at the root), registered by every service, commits a review record a
  definition computed as an artifact.
- **Components**: `verifyHandoff` (verify only, no barrier), `reviewLenses`,
  `LensReportSchema`, `ReviewsRecordSchema`, `ImplementerViewSchema`,
  `ResumeReportSchema`, `clusterFindings`, `normalizeCandidates`,
  `applyModelMerges`, `implementerView`, `checkResumeReport`,
  `withDispositions`, `reviewCounts`, and the `normalize` envelope row.
- **`plan-to-ship`'s review loop**: the check runs beside the lenses at H1; a
  merge-only `normalize-<d>` call runs only when more than one lens reported
  (an answer that drops, invents or rewrites is ignored whole); `resume-<d>`
  hands the implementer the check report and claims, locations and evidence
  only, and it answers every item `fixed`, `declined` or `out-of-scope`;
  `recheck-<d>` checks what it changed; `reviews-<d>` records attribution,
  agreement and dispositions. A decline never holds the run.

### Fixed

- **A check narrates its deliverable.** The verify task narrated
  `deliverable: "d0-verify-1"`; a stage that runs twice now takes a second
  stage id (`recheck`) instead of a suffix.

### Known

- Whether pi-subagent resumes a run whose worktree the workflow already
  released, and how it reports a resumed attempt's usage, is exercised only by
  the fake-client suite; a host run is pending.

## 4.0.0

Major release: a consumer of a hand-off now runs ON it, and a failed required
child fails its task by name. `WORKFLOW_CONTRACT_REVISION` becomes 23 for the
one persisted field that carries the first, and under the persisted-state rule
in [docs/contracts.md](docs/contracts.md#public-api-and-stability) a release
that cannot read the previous revision's runs is a major. A host pinning
`>=3.0.0 <4` moves to `>=4.0.0 <5`. No frozen export, shape or message was
removed or retyped.

### Breaking

- **Revision 23 refuses revision-22 state.** Journals, snapshots, run records,
  decision records and dynamic proposals written by 3.0.0 are not read; there
  is no migration. The dynamic host API digest rotates, so every dynamic source
  approval is invalidated.
- **`@vegardx/pi-subagent` `0.17.0` (exact) is required**, up from `0.16.0`, at
  contract revision 10 with `workspaceStartAt: true`.

### Added

- **`workspace.startAtInput`.** An agent task may name one of its own handoff
  inputs; the declaration is refused otherwise. The persisted spec holds the
  name, because the commit does not exist at declaration; at launch the
  launcher resolves it to the producer's verified imported `handoffCommit` and
  sends pi-subagent `workspace.startAt`. A producer that captured no handoff
  fails the consumer at stage `preflight`, before any preflight call, with
  "Workflow task workspace start input carries no hand-off commit.".
- `verifyAndFix` starts verify-n and fix-n at `patch`, `fixFindings` its fixer
  at its patch input, and `reviewFanOut` every lens at the subject's handoff (a
  subject with two handoffs is refused). The synthesis and the receipt read no
  tree and get none.

### Fixed

- **A failed worktree child settles.** pi-subagent reports a worktree
  attempt's workspace `retained` on every path but `completed`; the reducer
  refused that settlement, so a timed-out verifier stayed `running` and the run
  ended on "Static workflow source execution failed." with nothing failed. It
  now settles, is released, and the task fails before the run.
- **A required task's failure names itself.** The run's `-> failed` reason is
  "A required workflow task did not complete: <stage key>. <cause>", where the
  cause is the task's narration cause (code, origin, retry - never the child's
  message).
- A result barrier reports a lane's own error instead of "made no progress".
- **`plan-to-ship` no longer tells an agent to apply a hand-off.** The guest
  has no git; the prose now says the workspace already holds the change and
  the descriptor is for identity only. The agent templates say the same.

### Known

- A check verify task narrates `deliverable: "d0-verify-1"` rather than `"d0"`.
- pi-subagent still reads AGENTS.md and skills from the live cwd, not from the
  start-at tree.

## 3.0.0

Major release: run state moves out of the project and
`WORKFLOW_CONTRACT_REVISION` becomes 22, which under the persisted-state rule
in [docs/contracts.md](docs/contracts.md#public-api-and-stability) is what
makes it a major, and the Pi peers move to `>=1.4.0 <2`. Everything else since 2.0.0 is additive: two new entry
points — a component library and a service-provider seam — two more builtin
workflows built out of the first, two short reference skills, a model-routing
port the host installs, a lease-free read of a settled run's output and of a
checkpoint's decided value, a narration surface a host reads to tell a person
what a run is doing, and a support-task wiring fix in the extension. One frozen
shape is retyped — `list()` now returns a listing with the definitions that
loaded and the files that did not — and otherwise no frozen export, shape or
message was removed or retyped and no returned union was widened; the required
pi-subagent contract moves to revision 9 for the delegation ceiling and the
session-model inherit request, pinned to `0.16.0`, the pi-subagent release on
Pi 1.4. The builtin
`plan-to-ship`'s gate vocabulary does change, its per-deliverable stage list now
reviews, normalizes and then FIXES, the compiled stage document moves with both,
and the `plan-review` builtin and `runBuiltin` are removed outright — all over
unfrozen surfaces, and none of that is persisted state. What does move the
revision, to 21, is the run record's new `ceiling`: the host delegation ceiling a
run started under; and to 22, the run record's new `sessionModel`: the host
session's model a run inherited.

### Breaking

- **Pi 1.4 is required.** The `@earendil-works/pi-coding-agent` and
  `@earendil-works/pi-tui` peers move from `>=0.85.0 <0.86` to `>=1.4.0 <2`; a
  host on Pi 0.x must stay on 2.x. `@earendil-works/pi-server` is no longer a
  peer: Pi 1.2.0 removed it and nothing here imported it. No source change was
  needed: the extension registers no `before_agent_start`, `turn_end` or
  `agent_settled` handler, sends no session messages, and its tools throw
  rather than return `isError` results, so none of Pi's 0.86-1.4 behavioural
  changes reach it. Pi's sessions-directory key, which the run-state root
  mirrors, is unchanged.
- **`@vegardx/pi-subagent` `0.16.0` (exact) is required**, up from `0.15.0`.
  0.16.0 is pi-subagent on Pi 1.4; its contract stays at revision 9 with the
  same features, so `REQUIRED_SUBAGENT_CONTRACT` and the revision do not move.
- **macOS arm64 is not yet re-qualified on Pi 1.4.** The host record stays
  `qualified` against Pi 0.85.0, which this release no longer supports; a host
  run on Pi 1.4.0 is pending ([docs/compatibility.md](docs/compatibility.md)).
- **The effort dial is gone; models are set per role.** `cheap | standard | deep`
  decided every model, thinking level, limit, budget share, fix-round default,
  worktree memory grant and gate timeout in the package. It is removed, and a
  definition that still mentions the `Effort` type does not compile:
  - `plan-to-ship`'s input loses `effort`, `workflow_run`'s input schema for it
    loses the field with it, `startBuiltin`'s options lose the `effort` option
    (and `START_EFFORT_REFUSAL_MESSAGE` with it), `deep-review`'s input loses
    `effort`, and `deep-research`'s loses `depth`. The plan schema's
    `policy.effort` parses and is then refused **by name**: *plan schema v8
    removed `policy.effort`; models are set per role and budgets are fixed*.
  - `envelope(stage)` takes one argument and returns one fixed row per stage — the
    numbers the removed dial's `standard` column measured — and `Envelope` loses
    `effort`. `EFFORTS`, the `Effort` type, `gateTimeoutMs(effort)`,
    `nextRung`, `CompiledEffortSchema` and `CompiledStageDocument.effort` are
    gone; `GATE_TIMEOUT_MS` (one number, 24 hours), `WORKTREE_MEMORY_BYTES`
    (2 GiB for every worktree stage), `ENVELOPE_TIERS` and
    `tierModel(tier, diverse?)` replace what is left of them.
    `policy.maxFixRounds` stays as the plan's own knob and now defaults to `1`.
  - `verifyAndFix`, `synthesizeFindings` and `fixFindings` take `model` where they
    took `effort`, and `verifyAndFix` loses `escalate` (there is no ladder to
    escalate up) and `VerifyRound.fixEffort` with it. `projectVerifyAndFixBudget`
    takes `maxRounds` alone. The compiled verify-and-fix stage loses its
    optional `escalate`, which nothing ever emitted.
  - A `light | standard | heavy` **review tier** is the one dial left, and reviews
    are the only thing it applies to.
- **`model: "inherit"` and the run record's `sessionModel` (revision 22).** A role
  may write the literal `"inherit"` wherever it can write a model, meaning the
  host session's own model and thinking level. pi-workflow resolves it ONCE at run
  start from `WorkflowServiceOptions.sessionModel` — the shipped extension
  installs `() => resolveSessionModel(pi.events)` from
  `@vegardx/pi-subagent/session-model-provider` — records the exact answer on the
  run record as `sessionModel: {provider, id, thinking}`, and the materializer
  substitutes that value **before hashing**, exactly as it resolves a `modelRole`.
  So the persisted request, task identity and pi-subagent all see an exact model
  and never the literal; a run never mixes models; a replay re-declares the
  identical identity; and a nested run inherits its parent's resolved value.
  `WorkflowNeeds` gains `sessionModel?: boolean`, `resolveWorkflowNeeds` reports
  it, and `workflow_list`/`workflow_validate`'s `needs` view gains a required
  `sessionModel` field. A definition that declares it cannot run on a host with no
  session model, and the start is refused by name before anything durable exists:
  *`<name>` inherits the session model, and this host has none.* A definition that
  inherits WITHOUT declaring it fails materialization by name
  (`MODEL_INHERIT_UNAVAILABLE_MESSAGE`).
  `WorkflowRunRecordSchema` is `additionalProperties: false`, so the new field is
  what moves the revision from 21 to 22: it is the only place that says which
  model made a run's work. Revision-22 stores refuse revision-21 records; there is
  no migration.
  In `plan-to-ship` the refiner, the implementers, the check's verifiers and
  fixers, and the review fixer inherit; a review runs at its lens's tier, the
  synthesis at the standard reviewer tier, and the receipt recorder stays pinned.
  `deep-review` and `deep-research` inherit **nothing** and declare no
  `needs.sessionModel`: a review's value is a fixed point of view, and because the
  runtime sends the resolved exact model, an inherited model outside the
  `lens-reviewer`/`researcher` templates' `allowedModels` would fail preflight on a
  host whose session was on another family. The shipped `implementer` and `planner`
  templates list `inherit` — which admits a *direct* delegation that asks to
  inherit — and say that a template an inheriting role uses must also list the
  exact `provider/id:thinking` keys of the models you run sessions on.
- **`policy.gates: "none"` publishes on completion.** `plan-to-ship`'s gate
  vocabulary gains a third value, and it is what the mode a person left plan mode
  in chooses: `ship` (the default) and `every-deliverable` are `ask`, and `none` is
  `auto` — no gate anywhere, the run completes when every deliverable is done, and
  the HOST publishes on completion on the authority of the yes that started the
  run. A run under `none` commits the **same receipt** a `ship: true` decision
  commits — `receipt.planDigest`, `receipt.refs`, one `deliverables[]` entry per
  handoff — so a publication reader needs no new field, only `receipt`. What the
  ship gate would have shown a person becomes `output.shipSummary`: the refined
  plan and, per deliverable, the implementation summary, the normalized findings
  and the fix report — the gate's own `plan`, `summary-<d>`, `findings-<d>` and
  `fix-<d>` inputs. `output.approved` is documented as ALWAYS TRUE under every
  gate policy: the start of the run is the approval, and nothing in a run can
  answer that question a second time.
- **The service-provider client gains the host's decision surface**
  (`serviceProviderDecide: true`). `WorkflowReadClient` adds `decide`, `resume`
  and `stop`, and `inspect` admits a `"checkpoints"` section that carries every
  checkpoint task's verified input values at `tasks[].checkpoint.inputs` -
  lease-free, the artifact-backed shape, implying `"tasks"` - so a host can render
  the ship gate's `plan`, `summary-<d>`, `findings-<d>` and `fix-<d>` before it
  answers. The authority is the one that admits `startBuiltin`: a person answers
  in the host's own dialog, and the MODEL never reaches these methods. There is no
  model-callable decide, and `workflow_resume`/`workflow_stop` are unchanged
  operator tools. `decide` takes the checkpoint key narration shows (`ship`,
  `approve-<d>`, `<namespace>/<key>`) or a task id, and refuses by name a token
  that names no awaiting checkpoint or more than one.
  `CheckpointDecisionSourceSchema` gains `"service-provider"`, which is a
  persisted field value in `WorkflowDecisionRecord` and
  `CheckpointTerminalEvidence`; the schema is closed, so it travels in the
  revision-22 bump rather than being additive within 21.
- **One broken definition file no longer fails discovery for every ref.**
  Discovery is per definition file. A file that cannot resolve a module it
  imports (the field failure: a project's own `@vegardx/pi-workflow` import
  through a stale link), does not parse, throws while evaluating, defines no
  valid default definition, whose resolved path escapes its root, or that claims
  a name already taken becomes a **problem entry for that file** instead of an
  exception for the whole discovery. Before this, one such file made
  `workflow_list`, `workflow_validate <any ref>` and `workflow_run <any ref>` —
  builtins included — all fail with `"workflow definition module failed to
  load"`, with no way to see which file or why.
  `WorkflowService.list()` is retyped from `readonly WorkflowDefinitionSummary[]`
  to `WorkflowDefinitionListing` — `{ workflows, problems }` — and `workflow_list`
  returns the same shape under the new `WorkflowDefinitionListingSchema`
  (`WorkflowDefinitionSummaryListSchema` is unchanged and is now the listing's
  `workflows`). A problem is `{ path, problem }`: the file's path relative to its
  root, and one sentence naming the class of the cause —
  `cannot resolve module '<specifier>' from <file>` (plus *"— the project must be
  able to resolve pi-workflow, for example through a dependency or link"* when the
  specifier is this package), `does not parse: <first parser line>`,
  `failed to load: <error class name>`, `has no valid default definition`,
  `escapes its root`, or
  `duplicate workflow name <name>, also defined by <other file>`. The sentences
  pass the same allowlist gates as every other sanitized cause here, so no host
  path, URL or stack text reaches a view, and the only path a problem carries is
  the definition file's own. `/workflow list` prints the problems after the
  table; a ref naming a broken file is refused with
  `Workflow definition <file> is not loadable: <problem>` instead of
  `Workflow not found`; refs that load, and the widget and footer counts, are
  unaffected.
  Two changes travel with it. Duplicate names no longer fail discovery: the
  first file to claim a name keeps it and the later one becomes a problem. And
  roots are now visited **most trusted first** — registered `package` then
  `builtin` roots, then `<agentDir>/workflows`, then `<cwd>/workflows` and
  `<cwd>/.pi/workflows` — so a project can never take a name a builtin defines,
  and `list()` returns builtin and global definitions before a project's. Project
  trust, the import identity gate, the file limits and the discovery budgets stay
  contract refusals that fail the whole discovery. No persisted schema changes
  and `WORKFLOW_CONTRACT_REVISION` is untouched.
- **A run carries the host's delegation ceiling, and
  `WORKFLOW_CONTRACT_REVISION` becomes 21.** `WorkflowRunRecordSchema` gains the
  optional `ceiling` (pi-subagent's `DelegationCeilingSchema`): the bound the run
  started under, written at creation and never changed. A record is
  `additionalProperties: false`, and a reader that ignored the field would
  misread every launch the run made, so this moves the revision rather than being
  additive within it. Revision-21 stores refuse revision-20 leases, journals,
  snapshots, run records, decision records and dynamic proposals; there is no
  migration. The revision is an input to `hostApiSha256`, so every existing
  dynamic source approval is invalidated. `WORKFLOW_HANDOFF_FORMAT.revision`
  stays 7 — it names the pi-subagent revision that DEFINES the handoff rendering,
  which 0.14.0 does not change, and moving it would fail every existing handoff
  artifact's verification for no change in the bytes.
- **`plan-review` and `runBuiltin` are gone.** The blind plan reviewer was a
  workflow only so a host could reach it without a model turn; the plan check is
  a one-shot subagent in pi-maestro now, and one read-only opinion needs no
  durable run, no journal, no lease and no allowlist in this package. Removed:
  the definition `workflows/plan-review.workflow.ts`, its agent template
  `workflows/agents/plan-reviewer.md`, `BUILTIN_HEADLESS_WORKFLOWS`,
  `BuiltinHeadlessWorkflow`, `headlessRefusalMessage`, and
  `WorkflowReadClient.runBuiltin` with its refusal *"Workflow `<ref>` may not be
  started by a service consumer; use workflow_run."*. There is no replacement
  and no copy of the template.
  What stays: `startBuiltin` and `BUILTIN_STARTABLE_WORKFLOWS` (still
  `["plan-to-ship"]`, and no longer described as disjoint from a list that does
  not exist), `awaitRun`, `observe`, and every read. `headlessBuiltinViolations`
  stays too, as what it always measured — whether a graph would park, take a
  worktree or hand off — which `deep-review` and `deep-research` assert about
  themselves and which the startable allowlist's one name violates on purpose.
  `CompiledStageDocumentSchema` is unchanged: it was never `plan-review`'s, and a
  host that derives the compiled document to check a plan against still reads
  exactly that shape.
- **`plan-to-ship` reviews, normalizes, and then FIXES: the fix loop runs
  inside the deliverable.** The per-deliverable stage list was `implement`,
  `verify-and-fix`, `review-fan-out`, and the review's findings went nowhere but
  the ship gate. It is now `implement`, `check`, `review-fan-out`, `synthesis`,
  `fix` — with stable, documented keys `implement-<d>`, `check-<d>`
  (`check-<d>-verify-<n>` / `-fix-<n>`), `review-<d>/<lens>`, `synthesis-<d>`,
  `fix-<d>`. The `verify` stage is renamed `check` and its task keys move with
  it (`verify-d0-verify-1` is now `check-d0-verify-1`); the fan-out's own prose
  reducer is gone (`synthesis: "none"`) and `review-<d>-synthesis` no longer
  exists.
  - `synthesis-<d>` is a structured-output fan-in over the lenses that
    reported: `{findings: [{id, severity, lens, where, summary, suggestion?}],
    verdict}`, one de-duplicated list plus one paragraph. It is compiled
    whenever the deliverable has lenses, and it is `disposition: "optional"` for
    the same reason a reviewer is.
  - `fix-<d>` hands that list and the patch back to the implementer, which
    addresses every `blocking` and `major` finding (minor at its discretion),
    re-runs the project's check, and reports
    `{findings: [{id, outcome: "addressed" | "disputed" | "out-of-scope",
    note}], checkPassed}`. `disputed` requires a note **in the schema**, as a
    two-branch union. **There is no re-review.** The patch that ships is the
    fixer's.
  - **Fix rounds are one pool per deliverable.** `policy.maxFixRounds` bounds
    the whole deliverable: the check spends what it needs, the fix stage spends
    at most what is left, so the total never exceeds it. No fixer is declared —
    and the reason is logged to the journal and shown at the gate — when nothing
    is blocking or major, when the pool is spent, or when the synthesis did not
    run.
  - A fixer's own `checkPassed` never turns a `checkRan: false` deliverable
    into a verified one. `checkRan: false` is unverified rather than broken, and
    a fixer's own word is not the separate verification that answer is missing;
    the claim is shown at the gate, the verdict is not changed.
  - The `ship` gate's inputs are now `plan`, `summary-<d>`, `findings-<d>` and
    `fix-<d>`; `review-<d>` is gone. A per-deliverable gate's inputs are
    `summary`, `findings` and `fix`. `meta.version` moves to 3.
- **`CompiledStageDocumentSchema` gains the `synthesis` and `fix` stage
  kinds,** and a `review-fan-out` stage `plan-to-ship` compiles now carries
  `synthesis: "none"`. `COMPILED_STAGE_KINDS` is
  `implement | verify-and-fix | review-fan-out | synthesis | fix | gate`, the
  `verify-and-fix` stage's `id` is `check`, and a `fix` stage carries
  `maxRounds` — the deliverable's whole shared FIX-round pool (0-2), which is
  not the same unit as `verify-and-fix`'s `maxRounds` (verify rounds, 0-3). The
  compiled stage document is a PLAN-FACING VIEW derived on demand, not persisted
  run state, so `WORKFLOW_CONTRACT_REVISION` does not move for it.
- **`plan-to-ship` has no `approve-plan` gate: the start of the run is the
  approval.** `policy.gates` is now `ship` (the default) or
  `every-deliverable`, and both keep their old meaning minus the up-front
  approval: `ship` is one human decision over every handoff, after all the work
  and before publication; `every-deliverable` adds one gate after each
  deliverable but the last, whose gate IS the ship gate, and is still walked
  strictly deliverable by deliverable. There is no "no gates" value, because
  publication proof is a durable decision. The two removed values still parse —
  a TypeBox "unexpected property" is not something a person can act on — and
  the compiler then refuses them by name, before the first task is declared:
  *"plan-to-ship: `policy.gates` is "approve-plan+ship", which was removed
  because the start of the run IS the approval — the plan-mode exit's yes, or a
  deliberate `/plan run` — so ask for "ship", one decision after all the work
  and before publication, or "every-deliverable", which adds one after each
  deliverable."* A run exists because a person agreed the plan it carries:
  pi-maestro's plan-mode exit agrees the description, shows the compiled
  document, has it blind-reviewed and asks "Start the run?" before calling
  `startBuiltin`. Parking on `approve-plan` asked that same person to approve
  that same digest seconds later, so the gate is gone and the first work task
  is ready the moment `run-created` is written. The `approve-<deliverable>`
  keys are unchanged under `every-deliverable`; the `approve-plan` task key no
  longer exists and no receipt note says "no ship gate was declared" any more.
  The `ship` gate gains a `plan` input carrying the refined executable plan, so
  the refiner's `blockers` are still read by the person who decides — that was
  the one thing the removed gate showed and nothing else reports. There is no
  migration and no alias.
- **`CompiledGatesSchema` narrows to `"ship" | "every-deliverable"`.** It is
  the `gates` field of `CompiledStageDocumentSchema` on
  `@vegardx/pi-workflow/components` — the resolved `policy.gates` a compiled
  document carries. The compiled stage document is a PLAN-FACING VIEW, derived
  on demand from the stored plan, not persisted run state, so
  `WORKFLOW_CONTRACT_REVISION` does not move for it. `plan-review`'s `compiled`
  input schema narrows with it, and a host that derives the document for itself
  must narrow its own copy.

- **Run state lives under the Pi agent directory, keyed by the project path.**
  Runs, leases, `/workflow prune` trash, and dynamic workflow proposals move
  out of `<cwd>/.pi/workflow` and into
  `<agentDir>/workflow/<project key>/{runs,leases,trash,dynamic}`. The project
  key is Pi's own encoding of the resolved project path — the leading
  separator dropped, every remaining separator and colon rewritten to `-`,
  wrapped in `--`, so `/Users/x/src/proj` becomes `--Users-x-src-proj--` — the
  same key Pi names `<agentDir>/sessions/<project key>` with, so a project's
  sessions and its runs are sibling directories under one key.
  `src/persistence/state-root.ts` is the one place that derives it
  (`workflowStateRoot`, `encodeWorkflowProjectKey`, both now exported from the
  unfrozen `@vegardx/pi-workflow/runtime` entry), so every process that needs
  the root shares one module. **Run state left under `<cwd>/.pi/workflow` by
  an earlier release is simply not seen: there is no migration, no fallback
  root, and no dual-root reader.** Definitions are unaffected —
  `<cwd>/workflows/*.workflow.ts`, `<cwd>/.pi/workflows` and
  `<cwd>/.pi/agents/*.md` are source and discovery, not state, and stay in the
  project. `WorkflowServiceOptions.storeRoot` is unchanged and still frozen:
  the shipped extension is what now derives it, and an embedder still supplies
  its own.
- **`WORKFLOW_CONTRACT_REVISION` becomes 20.** The location of persisted state
  is part of the contract, so moving it advances the revision. No record shape,
  message, or identity derivation changes with it. Revision-20 stores refuse
  revision-19 leases, journals, snapshots, run records, decision records, and
  dynamic proposals, and there is no migration. Consumers that pin the runtime
  contract must raise their pinned revision; a mismatched pin fails provider
  discovery loudly rather than mis-calling.
- **Every dynamic workflow source approval is invalidated.** The contract
  revision is an input to `hostApiSha256` by construction, so the dynamic host
  API digest rotates with it: an approved source drops back to `proposed` and
  an operator must approve it again. Its proposal record and source bytes are
  unchanged, but they now live under the new root, so in practice the source is
  proposed and approved afresh.

### Changed

- **`@vegardx/pi-subagent` is pinned to `0.14.0`** (from `0.13.0`), for the
  delegation ceiling. `REQUIRED_SUBAGENT_CONTRACT` moves to revision 8 and gains
  `delegationCeiling: true`; `compatibility.json`, `docs/compatibility.md`,
  `docs/qualification.md` and both `ref:` lines in `.github/workflows/ci.yml`
  pin commit `0ae4c106b4235d8576bde75a23896ba413bcf88e`. The packed size bound
  moves from 2816 to 2944 KiB with its measurement recorded in
  `scripts/check-pack.mjs`; the entry bound stays at 208.

### Added

- **Definitions declare what they need of the host.** `meta.needs =
  { workspace: "read-only" | "worktree" }` is the most permissive workspace mode
  any task of the graph may ask for, stated in pi-subagent's own vocabulary so a
  host can compare it to a delegation ceiling without translating. `deep-review`
  and `deep-research` declare `read-only`; `plan-to-ship` declares `worktree`. It
  is OPTIONAL, and its absence is read as `worktree` — the conservative reading,
  because a definition that writes and says nothing must not slip under a
  read-only ceiling. `WorkflowDefinitionSummary.needs` is `{workspace, declared}`,
  so `workflow_list` and `workflow_validate` report the resolved value and whether
  the definition said it; `workflow_validate`'s one-line result spells the
  assumption out (*"needs a worktree workspace (assumed: the definition declares
  no needs)"*). New exports: `WorkflowNeedsSchema`, `WorkflowNeeds`,
  `DEFAULT_WORKFLOW_NEEDS`, `resolveWorkflowNeeds`.
- **Starts are refused above the host's ceiling, before a run exists.**
  `WorkflowServiceRunOptions.ceiling` is the bound a start carries, and the CALL
  SITE decides whether there is one: `workflow_run` (the model) reads the
  host-registered provider through the new
  `WorkflowService.hostDelegationCeiling()`; `startBuiltin(ref, {…, ceiling?})`
  (the host) takes an explicit one, because the host starts the plan's run WHILE
  switching modes and the provider still answers for the mode it is leaving;
  `/workflow run` (the person) passes none. A definition whose resolved `needs`
  exceed the ceiling is refused with *"`<name>` needs a `<workspace>` workspace;
  the host ceiling allows `<modes>`."* (`ceilingRefusalMessage`), and a ceiling
  that is not a `DelegationCeiling` with *"Host delegation ceiling is not a valid
  ceiling."* (`CEILING_INVALID_MESSAGE`). `WorkflowServiceOptions` gains
  `delegationCeiling`, which the shipped extension installs as
  `() => resolveDelegationCeiling(pi.events)`; without it every run is unbounded,
  exactly as before. The read client gains `hostCeiling()` so a host can show the
  current bound before it asks a person to start anything. New export:
  `needsFitCeiling`.
- **The run forwards the ceiling into every launch.** `task-launcher.ts` lowers
  `record.ceiling` onto every `SubagentRequest`, and the preflight response must
  state the same ceiling or the launch is refused with the existing "Subagent
  preflight response does not match the workflow task." A nested run inherits its
  parent record's ceiling. The ceiling is not part of the task spec and task
  identity is unchanged: which mode the host was in is a property of the run. A
  launch above the bound is refused by pi-subagent's own preflight
  ("workspace mode exceeds host ceiling: …", "tool exceeds host ceiling: …") and
  reported as that task's failure on the existing path.
- **`narration`: what a host needs to narrate a run.** Every projected task view
  now carries `narration: {stage, taskKind, deliverable?, summary?, cause?}`,
  and a run observation carries `task: {taskId, status, outcome?, narration}` on
  the append that moved a task to a terminal status. `stage` is
  `${namespace}/${key}` as one string; `taskKind` is
  `implement | check | review | synthesis | fix | gate | refine | other`;
  `deliverable` is the deliverable the stage key names; `cause` is a sanitized
  sentence COMPOSED from the journalled closed vocabularies (the delegated run's
  status, the failure code, its origin, its retry class, or the workflow stage)
  and never quotes the evidence's own message or guidance, because an inspection
  carries no child prose. `narration.summary` needs an artifact, so it appears on
  `inspect(runId, {include: [..., "tasks", "output"]})` and never on an
  observation, which is a synchronous notice in sequence order that reads no
  file. It is the agent's own `summary`/`verdict`/`answer`/`synthesis` when its
  result has one, else a bounded rendering of the structured result, cut to
  `MAX_NARRATION_SUMMARY_LENGTH` (1024).
  Everything here is DERIVED from durable state — `src/narration.ts` is a pure
  function of `(namespace, key, kind)` — so no definition authors it, nothing is
  persisted, and `WORKFLOW_CONTRACT_REVISION` does not move. New root exports:
  `taskNarration`, `narrationSummary`, `NARRATED_TASK_KINDS`,
  `MAX_NARRATION_SUMMARY_LENGTH`, `WorkflowTaskNarrationSchema`,
  `WorkflowObservedTaskSchema`, `WorkflowNarratedTaskKindSchema` and their types.
  `WorkflowJournalAppendNotice` on `@vegardx/pi-workflow/runtime` gains an
  optional `task`, because the journal is the only place that holds a
  post-append projection synchronously.
- **`synthesizeFindings` and `fixFindings`** on
  `@vegardx/pi-workflow/components` (`src/components/review-fix.ts`): the
  "review, then fix" pair, with the two schemas pinned in the component —
  `FindingSynthesisSchema` / `NormalizedFindingSchema` and
  `FindingFixReportSchema` / `FixFindingOutcomeSchema` — plus
  `FIX_OUTCOMES`, `NORMALIZED_FINDING_SEVERITIES`,
  `ACTIONABLE_FINDING_SEVERITIES`, `MAX_FIX_NOTE_LENGTH`, the two skip reasons
  `NO_ACTIONABLE_FINDINGS_REASON` and `NO_FIX_ROUNDS_REASON`, and the default
  input names `DEFAULT_FINDINGS_INPUT` / `DEFAULT_FIX_PATCH_INPUT`. The pattern
  is `skills/workflow-authoring/SKILL.md` § "Normalize a fan-out's findings,
  then fix them".
- **`ReviewOutcome.handle`** on `reviewFanOut`'s result: the reviewer's own task
  handle, so a caller can declare a second reducer of its own over the fan-out.
  Additive, and the same rule applies to it as to every other handle there —
  only a lens whose `reported` is true may be named in a downstream task's
  `inputs`.

- **`startBuiltin` on the service-provider client: a host starts
  `plan-to-ship` itself.** `WorkflowReadClient` gains
  `startBuiltin(ref, {input, effort?}): Promise<{runId}>`, over the same
  request channel and the same acquired client as the rest of the seam. It
  creates the durable run and returns; it never awaits and never observes. Its
  allowlist is the new frozen `BUILTIN_STARTABLE_WORKFLOWS`, today
  `["plan-to-ship"]`, separate from `BUILTIN_HEADLESS_WORKFLOWS` and disjoint
  from it: `plan-review` is refused here and `plan-to-ship` is still refused by
  `runBuiltin`. Every other ref — a project definition that took an allowlisted
  name, a `dynamic:<sha256>` proposal, anything else — is refused with
  "Workflow `<ref>` is not a builtin a service consumer may start; use
  workflow_run." `input` is validated against the definition's `inputSchema`
  exactly as `workflow_run` validates its own, with the same refusals and no
  run created by a refused one; the optional `effort` (`"cheap" | "standard" |
  "deep"`) is written onto the input object before that one validation, and an
  `effort` with a non-object input is refused with "Workflow input must be a
  JSON object to carry an effort." The run it creates is an ordinary run —
  same journal, same checkpoints, visible in `/workflow` and the widget,
  decided with `/workflow decide`, readable through this client's `runs` and
  `inspect` — and `awaitRun` is permitted on it, because this client started
  it. **Why it exists:** the decision is a person's, taken in the host's own
  dialog, and sending the model a turn so that it calls `workflow_run` adds a
  turn and no authority. Nothing else about the seam widens: there is still no
  `decide`, no `stop`, no `invalidate`, and no general `run`.
- **`serviceProviderStart: true` on the runtime contract.** The new feature
  flag is what a consumer pins to know the seam has `startBuiltin`.
  `isCompatibleWorkflowProvider` compares every feature key, so a consumer
  built against the previous feature set fails discovery loudly rather than
  calling a method that is not there. `WORKFLOW_CONTRACT_REVISION` stays 20:
  the flag is additive and the one persisted change under it is an optional
  field (below).
- **`run-created` records how the run was started.** The event data gains the
  optional `origin`, whose only value is `"service-provider"`, written by
  `startBuiltin` and by nothing else. `WorkflowService.run` takes an optional
  third argument, `WorkflowServiceRunOptions`, to carry it; it changes no
  validation, no identity derivation, and no execution. A run started by the
  `workflow_run` tool and one started by the `/workflow run` command reach
  `run` through the same call with nothing to tell them apart, so neither
  records an origin — absent means "started in the open, with a transcript or
  a command line to show for it". A service-provider start has neither, which
  is why it is the value worth journalling. It carries no extension id: the
  request channel carries none and `ExtensionContext` has none, so one would be
  a guess. **The revision does not advance.** The field is optional on an
  `additionalProperties: false` event, the reducer does not read it, and
  nothing derives identity from it — revision-20 additive on exactly the terms
  `WorkflowRunRecordSchema.modelRouting` already is.
- **`/workflow prune [--apply] [--older-than <duration>]` and
  `service.prune`.** Store-level retention, not a run action (`<store>` below
  is the project's store root, `<agentDir>/workflow/<project key>`): it takes
  no run
  prefix, is not derived from `IMPLEMENTED_WORKFLOW_RUN_ACTIONS`, is absent
  from the inspector's per-run palette, and is not a tool. It moves every
  terminal, settled run — `completed`, `completed-degraded`, `failed`,
  `cancelled` — and its lease file out of `<store>/runs/<run-id>` and
  `<store>/leases/<run-id>.lease.json` and into
  `<store>/trash/<yyyymmdd-hhmmss>/<run-id>/` as `run/` and `lease.json`,
  beside a `manifest.json` (`schema`, `contractRevision`, `runId`, `status`,
  `prunedAt`, `reason`) written before anything is renamed. Runs that are
  still running, still recoverable (`interrupted`, `cleanup-blocked`), or
  leased by a live process are refused, and `--older-than` (`30m`, `24h`,
  `7d`, `4w`, up to 365 days) keeps recent ones. A dry run is the default and
  moves nothing; `--apply` confirms first when a UI is present and executes
  directly in `print` mode. Pruning appends no journal event and changes no
  run's status — it is an operator action on durable state outside a run's
  journal — and **nothing is deleted**: a pruned run's evidence is exactly the
  bytes it had, under the trash entry, and is recoverable by hand. `listRuns`
  stops reporting a pruned run. The widget's `workflows need action:` line now
  names `/workflow prune` when every run it counts is a terminal prunable one;
  attention semantics are unchanged. Adding a subcommand and a service method
  is additive; nothing persisted changed.
- **`@vegardx/pi-workflow/components`.** A fourth entry point exporting the
  component library: `gate`, `envelope`, `forEach`, `reviewFanOut` and
  `verifyAndFix`, with their error and finding types and the compiled stage
  document below. Adding an entry point and its exports is a
  minor release under the stability policy. The entry is **unfrozen** — its
  exports may change in any minor release — and it is recorded as such in
  `compatibility.json` `piWorkflow.api.entryPoints` and
  [docs/compatibility.md](docs/compatibility.md). Its export list is not
  pinned, but it is checked to be disjoint from the two pinned lists, so no
  frozen surface moves with it.
- **The builtin `deep-review` workflow.** `workflows/deep-review.workflow.ts`
  and the `lens-reviewer` agent template it names, discovered from the same
  `workflows/` builtin root as `plan-to-ship` and needing no project trust. It
  reviews one subject — a worktree handoff's descriptor, the working tree, or a
  document — through 1 to 16 read-only lenses at once, merges what came back on
  a deterministic rail, and reports `{ verdict, findings, coverage, synthesis? }`
  with one coverage row per lens. No gate, no worktree, nothing written. It is
  the first definition assembled entirely from the component library
  (`envelope` for the effort dial, `reviewFanOut` for the graph), which is what
  makes it an executable example of the patterns rather than a second
  implementation of them.
- **The builtin `plan-review` workflow.** `workflows/plan-review.workflow.ts`
  and the `plan-reviewer` agent template it names: the **blind reviewer**, and
  the one definition a service consumer may start without a model turn, through
  `runBuiltin` and the frozen `BUILTIN_HEADLESS_WORKFLOWS` allowlist. In:
  `{ plan, planDigest, intent, compiled, projection, effort }` — a pi-maestro
  plan verbatim, the graph it compiled into, and the lease-free projection of
  that graph. Out: `{ verdict: "ready" | "gaps" | "blocked", findings (≤32),
  notes? }` in the shared `Finding` shape, with `patch` RFC 6902-shaped so
  accepting a finding is a mechanical apply against the stored plan rather than
  a re-prompt. The graph is exactly one read-only agent with
  `contextMode: "fresh"` and **no context scopes**, so no `AGENTS.md` and no
  project context file is projected into it — blindness is declared, not asked
  for in prose, and a reviewer that had read the planning conversation would
  only ever agree with it. **No checkpoint, no worktree and no handoff**, which
  is what makes it legal on the allowlist; `headlessBuiltinViolations` checks
  that structurally against the shipped file. The verdict is recomputed from the
  findings' severities and the more severe of the two is recorded, so a blocking
  finding can never be filed under `ready`.
- **The builtin `deep-research` workflow.** `workflows/deep-research.workflow.ts`
  and the `researcher` agent template it names. In: `{ question, depth,
  sources? }`, where `depth` is also the thread count — a caller who names no
  sources gets a fixed per-depth table of two, three or five angles, and a
  caller who names up to 16 `{ id, kind: "path" | "url" | "note", ref | text }`
  gets one thread per source. Out: `{ answer, claims, crossChecks, coverage }`.
  The graph is `forEach` twice around two `ctx.settled` barriers: independent
  read-only threads, then one cross-check per reporting thread briefed as a
  *different* thread and run on the other model family, so no thread marks its
  own homework, then one reducer that writes the answer and nothing else. The
  claims and the cross-checks are computed on a deterministic rail, and
  **nothing is de-duplicated** — unlike a review, two threads reaching the same
  claim from different material is corroboration rather than noise. A dead
  thread subtracts a coverage row instead of failing the run, and a run that
  also loses its reducer still records every claim under a deterministic
  `answer` saying what is missing. No checkpoint, no worktree and no handoff,
  which `headlessBuiltinViolations` asserts structurally — the definition is
  deliberately **not** on `BUILTIN_HEADLESS_WORKFLOWS`, because being
  structurally headless and having a reason to start without a model turn are
  different things.
- **`CompiledStageDocumentSchema`,** exported from
  `@vegardx/pi-workflow/components`. The compiled stage document — `{
  deliverables: [{ id, stages }], effort, gates }` over the `implement`,
  `verify-and-fix`, `review-fan-out` and `gate` kinds — shared by the compiler
  that produces it and the blind reviewer that reads it, so neither builtin has
  to import the other and neither carries a copy that can drift.
- **Two reference skills, `plan-schema` and `workflow-components`.** Short
  tables under `skills/`, each its own directory with a `SKILL.md` because Pi
  discovers a skill only from a directory containing that file. They document
  the pi-maestro plan document and the component library respectively, and
  `plan-review` preloads both by name. A preloaded skill costs a context entry
  rather than bytes, which is why they are tables and not prose.
- **`@vegardx/pi-workflow/service-provider`.** A fifth entry point: the seam
  another Pi extension in the same process acquires the workflow runtime
  through, structurally identical to pi-subagent's — a lazy, frozen
  `{ contract, acquire(context) }` answering a request event on a versioned
  channel, discovered twice so a provider swapped during acquisition is refused
  rather than used. What crosses it is narrowed to a `WorkflowReadClient`:
  `list`, `validate`, `project`, `inspect`, `runs`, `observe`, `runBuiltin`,
  and `awaitRun`. There is no `invalidate`, `retry`, `reconcile`, or general
  `run` — starting a workflow that writes stays the model's own `workflow_run`
  call, in the open, in the transcript. (`runBuiltin` is removed later in this
  same unreleased section, and `decide`/`resume`/`stop` are added there as the
  host's own decision surface.) `runBuiltin` is gated by the frozen
  `BUILTIN_HEADLESS_WORKFLOWS` allowlist, which belongs to the runtime rather
  than the caller and whose members must declare no checkpoint, no worktree and
  no handoff — the property `headlessBuiltinViolations` checks, since
  `workflow_validate` cannot. The extension registers the provider for its own
  lifetime. The entry is **unfrozen** and recorded as such in
  `compatibility.json` and [docs/compatibility.md](docs/compatibility.md).
- **`WorkflowService.project(ref, input)` and `WorkflowBudgetProjection`.** A
  lease-free budget projection: the definition's `run(ctx)` is executed against
  a context that declares nothing durable — no journal, no lease, no task
  identity, no subagent, no filesystem — and the declared reservations of every
  task the graph would declare are summed and compared against the run's
  effective budget. Barriers resolve from values synthesized out of the
  declared output schemas, and a boolean synthesizes as `true`, so the answer
  is the worst-case branch. Adding a service method and a view is a minor
  release under the stability policy.
- **Model roles.** `AgentTaskAuthoringRequest` gains the optional `modelRole`
  (`{ persona, tier?, effort?, family? }`), mutually exclusive with `model`.
  The materializer resolves it to an exact `{ provider, id, thinking }`
  **before hashing**, so `AgentTaskRequestSchema`, task identity, and
  pi-subagent's contract are unchanged, and a role that resolves to the model a
  hand-written task named produces the identical task identity. The resolution
  is persisted with the task and re-used verbatim on every replay, only
  re-authorized. The router is a port — `WorkflowServiceOptions.modelRouting`,
  typed `ModelRoutingPort` — never a dependency: nothing in this package
  imports a router. With no port installed a `modelRole` fails materialization
  with "No model routing is installed; declare an exact model."; the runtime
  never guesses. `staticModelRouting(table)` on
  `@vegardx/pi-workflow/runtime` is the constant-table stand-in, and every
  resolution it returns reports `source: "static"` with a `fallbackReason`
  saying so.
- **`WorkflowRunRecordSchema.modelRouting`.** Optional, revision-19 additive:
  `{ router }`, the id of the routing port the run was created with, so a run
  says which router answered for it. Every record written before this still
  validates, a reader that does not know the field ignores it, and nothing
  derives identity from it.
- **`verifyAndFix`.** A component: a bounded verify-then-fix loop over one
  implementer's worktree handoff, unrolled at declaration into
  `<key>-verify-<n>` and `<key>-fix-<n>` — a pure function of the caller's key
  and the round ordinal. `maxRounds` bounds the **verify** rounds, capped at 3,
  so at most two fix rounds follow and the component never returns a fix nobody
  checked. Three verify rounds are the plan vocabulary's two fix rounds, and
  [docs/research.md](docs/research.md) measures that as the same graph its
  `maxFixRounds: 2` row measured — 4.4 s of worst-case resume at 21 % of the
  projection bound. The cap is a cap on replay: every round awaits a barrier, and a
  resume re-declares every epoch already crossed. A verifier always runs at
  `envelope(effort, "verify")`; a fixer is a retry, so `escalate: "thinking"`
  runs it one rung up the ladder, and escalating from `deep` is refused rather
  than silently ignored. `checkRan: false` stops the loop instead of starting a
  fix round — unverified is not broken — and returns
  `{ passed: false, checkRan: false }` for the caller's gate.
- **`inspect(runId, { include: ["output"] })` carries a settled run's output.**
  A new `include` member puts the run's committed output value on
  `run.output` of the inspection, read from the output artifact and verified
  against the digest the journal records — the same value, through the same
  bound, that the artifact-backed `status` and `wait` views carry. It is
  absent unless the run is terminal *and* committed an output, and absent
  from every inspection that did not ask for it, so the default selection
  reads no artifact at all. The bound is the artifact bound,
  `MAX_WORKFLOW_ARTIFACT_BYTES` (16 MiB): the store refuses to write a larger
  artifact and re-checks the recorded size on the read, so an output that
  would not fit cannot exist. Adding an `include` member widens an accepted
  input and adding an optional view field is additive, so
  `workflow_inspect`'s parameter and output schemas both still accept
  everything they accepted before.
- **Checkpoint decision views carry the decided value without an artifact.**
  `tasks[].checkpoint.decision.value` is now present on the lease-free
  inspection too, read from the run's durable decision record rather than
  from the decision result artifact. The journal stays authoritative: a value
  is shown only when the record's `valueSha256` equals the `sha256` the
  journalled decision names, and a record that disagrees is refused with
  `Checkpoint decision could not be read and verified.` rather than
  displayed. The artifact-backed path (`status`, `wait`, `decide`) is
  unchanged, and the lease-free inspection still reads no checkpoint
  `inputs`. A host can therefore prove a gate's answer — `{ "ship": true }` —
  without taking the run's lease and without `decide`.
- **`WorkflowArtifactStore.openUnleased` and
  `WorkflowDecisionRecordStore.openUnleased`.** Read-only stores over a run's
  `artifacts/` and `decisions/` directories, opened without the run's lease
  for the two reads above. Every reader verifies exactly what an owned
  store's does; every writer refuses with `… is read-only`; neither creates a
  directory. Both are `@vegardx/pi-workflow/runtime` internals, and neither
  entry point's pinned export list changed.
- **Authored definitions may import `@vegardx/pi-workflow/components`.** The
  definition import gate now accepts that specifier alongside
  `@vegardx/pi-workflow`, `typebox`, and registered support modules. It is
  trusted package code and makes the same identity trade the root import
  already makes: a definition's source identity covers its own bytes, not the
  package's. `@vegardx/pi-workflow/runtime` remains rejected.

### Changed

- **Plan document v5: a task is work, reviews are a list, stages are never
  authored.** pi-maestro's plan document moves to `schemaVersion: 5`. A task is
  `{id, title, body?}` and nothing else — there is no `review`, `by` or kind
  field on it — and every review a deliverable gets is one entry of
  `deliverables[].reviews` (0–16 of `{lens, tier?, diverse?, skill?, model?}`,
  absent == none, duplicate lens ids keeping the `-2`/`-3` ordinal rule). A plan
  no longer authors `stages` at all: `plan-to-ship` derives each deliverable's
  stage list — implement, verify-and-fix, and a review fan-out when and only
  when `reviews` is non-empty — from `reviews` and `policy`, and `policy.gates`
  alone says where a person is asked. The plan mirrors, the blind reviewer's
  instructions, the `plan-reviewer` template and the `plan-schema` skill all
  move with it.

  There is **no migration**, from version 3 or from yesterday's version 4. Each
  deleted key is admitted by the input schema only so the compiler can refuse it
  BY NAME — refused by TypeBox it would read as an unexpected property, which a
  person cannot act on — so `workflow_validate` still answers `valid: true` and
  the compilation refuses, before the first task is declared:

  - ``plan-to-ship: deliverable "<id>" task "<id>" carries `review`: plan schema
    v5 moved review routing to `deliverables[].reviews`; a task is work only, so
    move it to the deliverable's `reviews` list and store the plan at
    `schemaVersion: 5`.``
  - ``plan-to-ship: deliverable "<id>" task "<id>" carries `by`, plan schema
    v3's name for a task review: plan schema v5 moved review routing to
    `deliverables[].reviews`; a task is work only, so move it to the
    deliverable's `reviews` list and store the plan at `schemaVersion: 5`.``
  - ``plan-to-ship: deliverable "<id>" declares `stages`: plan schema v5 does
    not author stages; the compiler derives them from `reviews` and `policy`, so
    drop the block and store the plan at `schemaVersion: 5`.``

  The blind reviewer is also told that **`policy` is out of scope**: effort,
  gates, publication and base were decided by the person in the host's dialogs,
  so it raises no finding whose `where` points into `/policy`. Both plan mirrors
  stay tolerant of plan fields this runtime does not read, so pi-maestro owns
  the schema as before.
- **`@vegardx/pi-subagent` `0.12.0` (exact) is required**, up from `0.11.0`.
  The release adds optional `agentRoots` to the launch request, which is what
  lets a builtin definition's agent templates resolve; the contract revision is
  unchanged at 7, so `REQUIRED_SUBAGENT_CONTRACT` and
  `isCompatibleSubagentContract` are untouched. `compatibility.json` and
  `.github/workflows/ci.yml` move the pinned pi-subagent commit to
  `8d0c344ce4e86831567b5831fb9eb490d7adde73` so CI builds a source tree whose
  version matches the pin.
- **`plan-to-ship` compiles a plan into stages.** The builtin is now a compiler
  over `plan.deliverables` and `plan.policy` rather than a fixed five-stage
  pipeline, lowered entirely onto the component library — `gate` for every human
  decision, `envelope` for the whole effort dial, `verifyAndFix` for the bounded
  check-and-fix loop, `reviewFanOut` for the review stage. The stage list is
  DERIVED, never authored, so every deliverable compiles to the same shape and
  keeps the task key `implement-<deliverable>`. What is new is a
  `verify-and-fix` stage: `policy.maxFixRounds` defaults to 0 at `cheap`, 1 at
  `standard` and 2 at `deep`, and the compiler maps a plan's FIX rounds to the
  component's VERIFY rounds as `maxRounds = fixRounds + 1`, so a fix is never
  left unchecked.
  - `input.effort` is now **optional**, falling back to `plan.policy.effort` and
    then to `standard`; `{ plan, planDigest, effort }` keeps working unchanged.
  - The gates come from `policy.gates` alone: `approve-plan` (no ship gate, so
    nothing ships and the receipt names no ref), `approve-plan+ship` (the
    default), or `every-deliverable` (a gate after each deliverable but the
    last, whose gate is `ship`). A plan cannot declare a gate of its own, and a
    compiled deliverable therefore never carries a `gate` stage. A gate answered
    `{"proceed":false}` stops the walk and declares nothing after it.
  - The effort dial no longer selects review lenses — it ran the first lens at
    `cheap` and every lens twice at `deep` — because `deliverables[].reviews`
    and `policy.reviewDefault` now say which lenses run and what each is worth.
    A `deep` run of a two-lens plan therefore declares two reviewers, not four.
  - Reviewers report the shared `Finding` shape (`ReviewReportSchema`) instead
    of the definition's own `{severity, summary}`, so findings merge on the
    component's deterministic rail and reach the output. A dead lens now
    degrades the run instead of blocking the ship gate: the gate names only a
    synthesis that ran.
  - The compilation is available as data in two views from one derivation, so
    they cannot drift. `compileStageDocument(plan, policy)` returns the
    plan-facing `CompiledStageDocument` — the stages each deliverable got, in
    the plan's own vocabulary, which is what `plan-review` validates its
    `compiled` input against and what pi-maestro derives for itself; the derived
    stage list is the same one pi-maestro derives, field for field, and the one
    translation is `maxRounds`, which a compiled document records in VERIFY
    rounds. `compileStages(plan, policy)` returns the LOWERING (`StageLowering`,
    declared in the definition and deliberately not part of the component
    library): every task key the run will declare, in order, with the gate keys
    it parks on.
  - Every rule is refused in that one compilation, before the first task is
    declared, including the three deleted plan keys above, more than 16 reviews
    on one deliverable, and a non-empty `reads` between deliverables, which was
    silently dropped before.
  - The run output gains `deliverables[].verifyRounds`, `reviews[].deliverable`
    and a merged `findings` array. `meta.version` becomes 2.

### Fixed

- **The launcher accepts the context-scope union pi-subagent documents, and a
  mismatch says which condition failed.** `validatePreflight` required the launch
  plan's `contextScopes` to equal the request's, while `compileLaunchPlan` unions
  them with the agent definition's, so every task that selected no scope under a
  template that requires one — the `synthesis-<d>` reducer of every reviewed
  `plan-to-ship` deliverable, whose `reviewer` requires `project` — failed with a
  bare "Subagent preflight failed before launch." and its real reason only in an
  unjournaled `cause`. Scopes and `preloadSkills` are now read as grants the plan
  must COVER, the ceiling's sorted lists are compared as sets, everything else
  stays equality, and the refusal names the condition: "Subagent preflight
  response does not match the workflow task: context scopes: plan [] does not
  cover request [project]."
- **`plan-to-ship`'s review synthesis is required, so a skipped fix is no longer
  silent.** `synthesis-<d>` inherited `synthesizeFindings`'s `optional` default,
  so a synthesis that failed let the deliverable reach the ship gate reporting
  "0 of 1 deliverable(s) ran a fixer" and nothing about why. It is
  `disposition: "required"` now and its value is read at a `ctx.result` barrier,
  so a synthesis that cannot run fails the run — including when a dead lens
  blocks it, which is the cost `synthesizeFindings` documents and a caller with
  an autonomous fixer accepts; `meta.version` moves to 4.
- **A handle is recognized across two copies of the package.** The task,
  artifact and handoff handle brands moved from module-local symbols to the
  global registry (`Symbol.for`). A builtin definition imports the component
  library through the package's own `./components` entry while the runtime that
  made the handles may be a second copy of the module; a module-local brand made
  `isTaskHandle` answer false for a handle that is one, so `gate` and
  `verifyAndFix` refused a correct declaration with "pass handle.output … never
  the task handle itself". Nothing about a handle changed, and no frozen shape
  moved.
- **Support task registrations reach the workflow service.** The extension
  built its service without passing `supportTasks`, so the host-process
  support implementations in `src/support-registry.ts` were never registered
  and their module specifiers were never admitted to the definition import
  gate. The extension now passes them, which is the constructor form the
  contract's `supportTaskExecution` feature promises.
- **A builtin definition's agent templates resolve in any project.** The
  builtin workflows name `lens-reviewer`, `plan-reviewer`, `implementer`,
  `planner`, `reviewer` and `researcher`, and the package ships those
  definitions under `workflows/agents/`, but nothing told pi-subagent where
  they were: a run in a project without matching `.pi/agents` failed at once
  with "Subagent preflight failed before launch. agent not found:
  lens-reviewer". A run composed from a root that has an `agents/` directory
  now lowers that directory's canonical path onto every subagent request it
  makes, as `SubagentRequest.agentRoots`, and pi-subagent resolves the named
  definition from it under `package` scope. The roots are the run's, not the
  task's: no task spec, event or record changed, so
  `WORKFLOW_CONTRACT_REVISION` stays 19. A project's own `.pi/agents` and a
  host's `<agentDir>/agents` still win for their own names, because a request
  root is consulted only for a name pi-subagent's discovery does not define.
  This needs the pi-subagent release that ships `agentRoots` on the launch
  request, so the exact peer pin is now `0.12.0`; its contract revision is
  unchanged at 7.

## 2.0.0

Major release. The only reason it is a major is the stability policy's
persisted-state rule in
[docs/contracts.md "Public API and stability"](docs/contracts.md#public-api-and-stability):
"Runs journaled by revision 18 are readable by every 1.x release; a release
that cannot read them is a major." `WORKFLOW_CONTRACT_REVISION` becomes 19 and
revision-19 stores refuse revision-18 leases, journals, snapshots, run
records, decision records, and dynamic proposal records. No migration is
offered. A 1.1.0 run directory cannot be read by this release, so 1.2.0 was
not available; the rule that would have allowed a minor ("a revision bump is a
minor version when it only adds optional fields, feature flags, or event types
and every frozen shape still type-checks") is subordinate to the
persisted-state rule, which this bump breaks.

No frozen export was removed, renamed, or retyped, no returned union widened,
and no tool name, parameter, or output schema changed. The single schema
change is additive and explicitly permitted under the freeze ("A frozen schema
may therefore gain optional fields under a new revision").

### Breaking

- **`WORKFLOW_CONTRACT_REVISION` is 19.** Runs journaled by 1.x are not
  readable. Finish or abandon in-flight runs before upgrading; there is no
  migration and none is planned.
- **Handoff artifact digests changed.** `WORKFLOW_HANDOFF_FORMAT.revision` is
  7, so `WORKFLOW_HANDOFF_FORMAT_SHA256` — the `schemaSha256` of every handoff
  artifact — changed with it. A handoff artifact written by 1.x does not
  verify here.
- **`@vegardx/pi-subagent` `0.11.0` (exact) is required**, up from `0.10.0`.
  `REQUIRED_SUBAGENT_CONTRACT` is contract revision 7 and additionally
  requires `vmMemoryCeiling: true` and `workspaceBudgetRefusal: true`;
  `isCompatibleSubagentContract` refuses revision 6 and refuses a revision-7
  contract missing either flag.

### Added

- **Agent task `memoryBytes`.** `AgentTaskAuthoringRequest` and
  `AgentTaskRequestSchema` gain an optional `memoryBytes`: the guest VM memory
  grant, validated against pi-subagent's `MemoryBytesSchema` (a positive
  integer multiple of 64 MiB, at most 4 GiB) and lowered unchanged to
  pi-subagent. It is a request to narrow, never to widen: the agent definition
  declares the ceiling, an omitted request takes it, and a request above it is
  refused at preflight. The materializer refuses a malformed value with
  "agent memoryBytes must be a positive multiple of 64 MiB and at most
  4 GiB". `memoryBytes` participates in agent task identity, which the
  revision bump covers.
- **The preflight refusal is relayed unchanged.** A refusal raised by
  pi-subagent itself — "memory request exceeds agent ceiling" among them — now
  follows the fixed prefix "Subagent preflight failed before launch." in the
  terminal evidence and the task failure reason, instead of being replaced by
  that prefix alone. A mismatch the launcher detects locally still records the
  prefix by itself, so the prefix remains a stable match for callers.
- **`workspace-budget` is never retried.** pi-subagent classifies an exhausted
  `workspaceWriteBytes` as `workspace-budget` with `retry: "never"`; the
  workflow retrier declines it with or without a declared retry policy and
  journals no retry intent. Covered by a regression test.
- **Builtin workflow memory dial.** `workflows/agents/implementer.md` raises
  its `memoryBytes` ceiling to 4 GiB, and `plan-to-ship` requests 1 GiB at
  `cheap`, 2 GiB at `standard`, and 4 GiB at `deep`. The implementer's
  instruction now names the memory its own stage was granted instead of a
  fixed 512 MiB.

### Changed

- The CI pi-subagent pin is `e42cd28f2f970872a1a460079efc1a992c0bd7c9`
  (0.11.0, contract revision 7) in both checkout steps, and
  `compatibility.json` records it as `piSubagent.ciCommit` and as the
  `linux-x64` host's `piSubagentCommit`. The macOS arm64 host still records
  the commit that actually ran, `55e84bd…`.

## 1.1.0

Additive minor release: guided checkpoint prompts, the package's own builtin
workflow root with the `plan-to-ship` pipeline, and a handoff-bound fix. No
frozen export, shape, schema, message, or tool changed;
`WORKFLOW_CONTRACT_REVISION` stays 18 and the required pi-subagent contract
stays revision 6 (`0.10.0`).

### Added

- **Pi asks the session user.** When a run this session owns parks at a
  checkpoint in a session with dialog-capable UI, the extension opens a
  guided form once per checkpoint execution: the prompt in full, the run, the
  expiry countdown, the declared `inputs`, and the answer shape, then one
  dialog per decision field (boolean, enum, string, number, or a small flat
  object; a JSON editor for anything larger). The service remains the only
  validator, dismissing records nothing and leaves the run parked, and an
  answer records exactly one decision with `approver: "pi-session"`. There is
  still no model-callable decide tool.
- **`/workflow decide <run> <task> [json] [reason…]`.** The `<json>` argument
  is now optional: without it, the command opens the guided form. With it,
  the existing path and its confirmation are unchanged.
- **Inspector decide entry.** The `alt+w` inspector's palette gains "Decide a
  checkpoint", offered only while `availableActions` lists `decide`; it opens
  the same form.
- **Widget line.** While a run this session owns waits for a decision, the
  `pi-workflow` widget's first line becomes `waiting for you: <prompt>` (cut
  to the widget width) and the ongoing and attention counts collapse into the
  second. The widget still shows at most two lines and still takes no lease:
  the prompt comes from one cached, lease-free `inspect` per parked run.
- **Pending-checkpoint view fields.** Every `pendingCheckpoints` entry of
  every run view gains six optional fields: `taskKey`, `prompt` with
  `promptTruncated`, `schemaSummary`, `inputsSummary` (artifact-backed views
  only), and `instruction`. Adding optional view fields is a minor release
  under the 1.0 policy; existing readers are unaffected.
- **Model guideline.** `workflow_wait` and `workflow_status` now state, in
  their descriptions and `promptGuidelines`, that a parked result carries the
  checkpoint prompt and its inputs summary, that a person answers it in the
  session, and that the model surfaces the question and stops instead of
  deciding or polling. Their collapsed result line for a parked run reads
  `waiting for you: <prompt>`.
- **Service API**: `WorkflowServiceOptions.registeredRoots`, an optional list
  of `package`/`builtin` definition roots present from the first discovery.
  It is the constructor form of `registerRoot`, validated the same way, and it
  does not discover eagerly, so registering a package root never forces a
  project-trust decision at service creation.
- **Builtin workflows**: the package ships a `workflows/` directory (in the
  tarball, declared by `files` and the `pi.workflows` manifest key) and the
  extension registers it as `{ scope: "builtin", source: "package" }`. Its
  definitions are trusted package code: `workflow_list`, `workflow_validate`,
  and `workflow_run` reach them in any project without Pi project trust, and
  their imports resolve from inside the installed package. When the project
  being worked in is the pi-workflow checkout itself, the directory is already
  `<cwd>/workflows` and the extension omits the builtin root.
- `workflows/plan-to-ship.workflow.ts`: the `plan -> approve -> implement ->
  ship` pipeline. A read-only `refine` agent, the `approve-plan` checkpoint
  (`headless: "block"`, and the only approval record), one `implement-<id>`
  worktree agent per deliverable with `handoff: "required"` that attempts the
  repository's install and check in its own worktree and reports
  `checkRan`/`checkPassed`/`checkTail` honestly, optional reviewers over the
  plan's review tasks fed each handoff's descriptor, the `ship` checkpoint, and
  a required `receipt` finalizer. Input is a pi-maestro plan by value with its
  sha256 digest and a `cheap|standard|deep` effort dial; output is a receipt
  naming each durable handoff ref and the approved `planDigest`. Nothing is
  pushed, merged, published, or applied: shipping is a cherry-pickable ref plus
  the imported patch artifact.
- `workflows/agents/{planner,implementer,reviewer}.md`: the three agent
  definitions `plan-to-ship` names, shipped as templates a person copies into
  `<agentDir>/agents` or a trusted project's `.pi/agents`. pi-subagent
  discovers agents from those two places only, so a builtin workflow cannot
  install them; a missing one fails its task at pi-subagent preflight.
- The pack check installs the tarball and asserts that the packed extension's
  `workflow_list` and `workflow_validate` discover the builtin definition, and
  that the packed agent templates parse through the packed pi-subagent's own
  `discoverAgents`.

### Fixed

- **Oversized handoff fails closed.** A worktree handoff above
  `MAX_WORKFLOW_HANDOFF_BYTES` (or refused by pi-subagent's export bound) now
  terminalizes the execution as `failed` at stage `handoff-import` with
  `Workflow handoff exceeds the import bound.` instead of leaving the run
  `cleanup-blocked` with an unsatisfiable `reconcile`; the child's worktree
  stays unreleased and protected on the pi-subagent side, and a run already
  wedged in the old shape converges to `failed` on its next `reconcile`. No
  persisted schema changed; the reducer admits one new terminal shape, so a
  journal written after such a failure is rejected by pre-1.1 readers of
  revision 18.

### Documentation

- `docs/contracts.md` (checkpoint views, operator surface, widget),
  `README.md`, `docs/acceptance.md`, `docs/qualification.md` (the rewritten
  "Checkpoint decide" item), and the `workflow-authoring` skill, which now
  tells authors to write prompts as answerable questions, declare `inputs`
  for everything the decider must read, and keep decision schemas small and
  flat.
- The builtin root and `plan-to-ship` in `README.md`, `docs/contracts.md`,
  `docs/architecture.md`, `docs/authority.md`, `docs/acceptance.md`,
  `docs/compatibility.md`, and the `workflow-authoring` skill.

## 1.0.0

First stable release. No runtime behaviour, schema, event, identity, or
handshake changed relative to 0.1.0; `WORKFLOW_CONTRACT_REVISION` stays 18
and the required pi-subagent contract stays revision 6 (`0.10.0`).

### Frozen surfaces

- **Authoring API** (`@vegardx/pi-workflow`): `defineWorkflow`,
  `defineSupportTask`, `WorkflowContext`, every handle and request type
  (`TaskHandle`, `AgentTaskHandle`, `WorktreeTaskHandle`, `ArtifactHandle`,
  `HandoffHandle`, `TaskInputHandle`, `AgentTaskAuthoringRequest`,
  `NestedWorkflowRequest`, `CheckpointRequest`, `FinalizeRequest`, ...), and
  the predicates `isTaskHandle`, `isArtifactHandle`, `isHandoffHandle`,
  `isWorkflowDefinition`.
- **Service API** (`@vegardx/pi-workflow`): `createWorkflowService`,
  `WorkflowServiceOptions`, every `WorkflowService` method (`registerRoot`,
  `list`, `validate`, `run`, `status`, `wait`, `stop`, `decide`,
  `invalidate`, `retry`, `resume`, `reconcile`, `listRuns`, `inspect`,
  `logs`, `previewInvalidation`, `subscribe`, `exportHandoff`, `propose`,
  `inspectProposal`, `proposals`, `decideSource`, `shutdown`),
  `WorkflowServiceError`, `createWorkflowSubagentProvider`, and the view
  types and schemas the methods return.
- **Contract layer** (`@vegardx/pi-workflow`): the revision-18 request, spec,
  record, evidence, event, projection, and view schemas; the identity and
  bound constants (`MAX_*`, `DEFAULT_*`, the root `DYNAMIC_*` constants,
  `WORKFLOW_HANDOFF_FORMAT_SHA256`); `WORKFLOW_CONTRACT_REVISION`,
  `WORKFLOW_RUNTIME_CONTRACT`, `isCompatibleSubagentContract`,
  `isWorkflowRuntimeContract`; the decision-record schemas with
  `deriveDecisionBindingSha256`, `deriveDecisionRecordSha256`, and
  `deriveJsonValueSha256`; `WORKFLOW_RUN_ACTIONS`,
  `IMPLEMENTED_WORKFLOW_RUN_ACTIONS`, `isTerminalWorkflowRunStatus`,
  `DEFAULT_INSPECT_SECTIONS`.
- **Extension entry** (`@vegardx/pi-workflow/extension`): the default export,
  the fourteen tools of `WORKFLOW_TOOL_DECLARATIONS` (with `workflowToolText`
  and `MAX_TOOL_OUTPUT_BYTES` at the root), the `/workflow` command grammar
  (sixteen subcommands), the `pi-workflow` widget, and the `alt+w` inspector.

The exact root export list is `test/fixtures/public-api/root-exports.json`;
the pack check and `test/public-api.test.ts` fail when the package deviates
from it.

### Package layout

- New subpath `@vegardx/pi-workflow/runtime` (`dist/runtime/index.js`): the
  engine, explicitly **not frozen**. Its names may change in any minor
  release; no name is exported from both entries; the workflow import gate
  refuses it from a definition.
- New subpath `@vegardx/pi-workflow/package.json` so an embedder can read the
  installed `version` without knowing the install path.
- Deep `dist/` paths remain unexported.
- Consumers need TypeScript `moduleResolution` `node16`, `nodenext`, or
  `bundler` (exports map; no `typesVersions`).

### Moved to `@vegardx/pi-workflow/runtime`

These names were exported from the root in 0.1.0 and are exported only from
the runtime entry in 1.0.0. Embedders that imported them change the specifier
to `@vegardx/pi-workflow/runtime`; authored workflows are unaffected (they
import root names only). The complete list is
`test/fixtures/public-api/runtime-exports.json`; by module:

- `artifact-input`: `projectWorkflowArtifactInputs`,
  `readWorkflowArtifactInputs`, `verifyWorkflowArtifactInputs`,
  `validateWorkflowTaskContext`, `WorkflowArtifactInputError`.
- `artifact-store`: `WorkflowArtifactStore`, `WorkflowArtifactStoreError`,
  `canonicalArtifactJson`.
- `attempts`: `currentSubagentAttempt`, `currentSubagentAttemptId`,
  `settledAgentUsage`.
- `budget`: `budgetExceededReason`, `reservedWorkflowUsage`,
  `settledWorkflowUsage`, `workflowUsage`.
- `checkpoint-executor`: `CHECKPOINT_RUN_ENDING_REASON`,
  `cancelOpenWorkflowCheckpoints`, `createWorkflowCheckpointTaskExecutor`,
  `WorkflowCheckpointExecutionError`.
- `decision-store`: `WorkflowDecisionRecordStore`,
  `WorkflowDecisionRecordError` (the record and binding schemas stay at the
  root).
- `dynamic/constants` (VM and RPC internals): `DYNAMIC_ASYNC_METHODS`,
  `DYNAMIC_SYNC_METHODS`, `DYNAMIC_CONTEXT_METHODS`,
  `DYNAMIC_CONTEXT_PROPERTIES`, `DYNAMIC_RPC_MESSAGE_TYPES`,
  `DYNAMIC_SHIM_EXPORTS`, `DYNAMIC_VM_ABORT_GRACE_MS`,
  `DYNAMIC_VM_CODE_GENERATION`, `DYNAMIC_VM_RESOURCE_LIMITS`,
  `DYNAMIC_VM_SYNC_WAIT_MS`, `MAX_DYNAMIC_HANDLE_REFS`,
  `MAX_DYNAMIC_RPC_ARGS`, `MAX_DYNAMIC_RPC_MESSAGES`,
  `MAX_DYNAMIC_RPC_MESSAGE_BYTES`, `MAX_DYNAMIC_VM_ERROR_CHARS` (the intake,
  approval, reference, transformer, and watchdog constants stay at the root).
- `dynamic/definition`, `dynamic/execution-error`, `dynamic/identity`,
  `dynamic/proposal-store`, `dynamic/vm-host`:
  `createDynamicWorkflowDefinition`, `createDynamicDiscoveredWorkflow`,
  `DynamicWorkflowExecutionError`, `isDynamicWorkflowExecutionError`,
  `deriveDynamicDefinitionIdentitySha256`, `deriveDynamicHostApiSha256`,
  `deriveDynamicImportPolicySha256`, `WorkflowDynamicStoreError`,
  `extractDynamicWorkflowManifest`.
- `execution` (run-internal identity derivations): `deriveTaskExecutionId`,
  `deriveSubagentOperationId`, `deriveSubagentResultSha256`,
  `deriveSubagentSettlementEvidence`, `deriveWorkflowArtifactId`,
  `deriveWorkflowFailureSha256`, `deriveWorkflowHandoffDescriptor`,
  `deriveNestedWorkflowRunId`, `deriveCheckpointEffectSha256`,
  `deriveSupportImplementationIdentitySha256` (`deriveJsonValueSha256` stays
  at the root).
- `handoff`: `verifyWorkflowHandoffEvidence`,
  `WorkflowHandoffVerificationError`, `WORKFLOW_HANDOFF_UNVERIFIED_MESSAGE`,
  `WORKFLOW_HANDOFF_VERIFICATION_MESSAGES`.
- `lifecycle`: `transitionWorkflowRunStatus`, `transitionWorkflowTaskStatus`,
  `InvalidWorkflowRunTransitionError`, `InvalidWorkflowTaskTransitionError`.
- `materializer`: `WorkflowTaskMaterializer`, `WorkflowMaterializationError`,
  `deriveWorkflowTaskId`, `deriveAgentTaskIdentity`,
  `deriveSupportTaskIdentity`, `deriveNestedWorkflowTaskIdentity`,
  `deriveCheckpointTaskIdentity`.
- `nested-run-executor`: `createWorkflowNestedRunExecutor`,
  `WorkflowNestedRunError`.
- `persistence/journal`: `WorkflowRunJournal`, `readWorkflowJournalUnleased`,
  `WorkflowJournalEventSchema`, `WorkflowRunSnapshotSchema`.
- `persistence/run-lease`: `acquireWorkflowRunLease`, `probeWorkflowRunLease`,
  `WorkflowRunLeaseRecordSchema`, `WorkflowRunLeaseFencedError`,
  `WorkflowRunLeaseUnavailableError`, `WorkflowPersistenceCorruptionError`.
- `reducer`: `reduceWorkflowEvents`, `rebuildWorkflowSnapshot`,
  `invalidationClosure`, `WorkflowEventReductionError`.
- `registry`: `discoverWorkflows` (`WorkflowDefinitionLoadError` and
  `WorkflowDefinitionTrustError` stay at the root).
- `run-actions` (legality predicates): `admitsInvalidation`,
  `availableWorkflowRunActions`, `awaitsRecovery`, `deadlinePassed`,
  `hasOpenOperatorIntent`, `isNestedRun`, `isReopenedTask`,
  `pendingCheckpoints`, `requiresAttention`, `resumableTasks`,
  `resumeRefusal`, `retryableTasks`, `runActionFacts`,
  `OPERATOR_RESUME_REASON`.
- `run-projection`: `runSummary`, `runInspection`, `runLogs`, `taskViews`,
  `pendingCheckpointViews`, `invalidationPreview`, `compareRunSummaries`,
  `encodeWorkflowRunCursor`, `decodeWorkflowRunCursor`.
- `run-record`: `WorkflowRunRecordStore`, `WorkflowRunRecordSchema`,
  `WorkflowRunRecordError`.
- `scheduler`: `createWorkflowSequentialScheduler`, `WorkflowSchedulerError`.
- `static-runtime`: `createStaticWorkflowRuntime`, `isStaticWorkflowParked`,
  `StaticWorkflowRuntimeError`.
- `support`: `supportRegistrationIdentity`.
- `support-executor`: `createWorkflowSupportTaskExecutor`,
  `WorkflowSupportExecutionError`.
- `task-finalizer`: `createWorkflowTaskFinalizer`,
  `WorkflowTaskFinalizationError`.
- `task-launcher`: `createWorkflowTaskLauncher`, `WorkflowTaskLaunchError`.
- `task-retrier`: `createWorkflowTaskRetrier`, `WorkflowAttemptError`.

The type-only exports of the same modules (executor, scheduler, runtime,
journal, lease, materializer, and projection option and result types) moved
with them.

### Contract revision 18 (unchanged, carried into 1.0.0)

Revision 18 bundles two halves under one contract revision, both already in
0.1.0 and both frozen here:

- human checkpoints: `ctx.checkpoint`, `kind: "checkpoint"` tasks that park
  the run `running -> waiting`, `WorkflowService.decide`, immutable decision
  records in the run's `decisions/` store, `headless: "block"` and
  `headless: "use-explicit-default"` expiry policies, the human-only
  `/workflow decide` command, and `pendingCheckpoints` / `parked: true` in
  the wait view (feature `checkpoints: true`);
- dynamic workflows: `WorkflowService.propose` / `workflow_propose`,
  digest-keyed proposals under `.pi/workflow/dynamic/<sha256>/`, the
  manifest-only VM, `decideSource` writing a `source-approval` decision record
  bound to the source digest, manifest, `hostApiSha256`, and
  `importPolicySha256`, `dynamic:<sha256>` references accepted by `validate`
  and `run` only after approval, one worker-thread VM per drive, and the
  human-only `/workflow approve` and `/workflow reject` commands (feature
  `dynamicWorkflows: true`).

Earlier revisions (support-task execution, nested workflows and artifact
inputs, retry and resume attempts, execution generations, transactional
invalidation, finalizers, operator attempts, worktree tasks with handoff
import) are described in `docs/contracts.md` and `docs/roadmap.md`.

## 0.1.0

Development releases before the API freeze; not published. The history is in
the git log and `docs/roadmap.md`.
