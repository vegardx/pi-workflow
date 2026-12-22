# pi-workflow

Custom workflow runtime for [Pi](https://pi.dev).

This repository contains the durable static execution core and Pi extension for
trusted agent workflows with read-only and worktree agent tasks, durable
deterministic support-task execution, bounded nested static workflows executed
as linked child runs, declarative required and advisory finalizers
(`ctx.finalize`), human checkpoints with immutable decisions
(`ctx.checkpoint`), dynamic workflows (proposed TypeScript source that runs
in a sandboxed process against the same runtime only after a human has
approved its exact digest), and an operator surface (`/workflow`, the
`pi-workflow` widget, the `alt+w` inspector, and the
`workflow_retry`/`workflow_resume` tools) that projects the service's read
views. Version 8.0.0 on Pi `>=1.4.0 <2`; runtime contract revision 27 with
the feature flags `checkpoints: true`, `dynamicWorkflows: true` and
`modelRoutingProvider: true` alongside
the earlier flags, and it requires pi-subagent 0.21.0, contract revision 13
(`handoffExport: true`, `vmMemoryCeiling: true`,
`workspaceBudgetRefusal: true`, `capacityWait: true`,
`hostModelAdmission: true` among its required features). A run's concurrency
is clamped to the host's VM slots. The human-only `/workflow decide` and
`/workflow approve|reject` commands are part of the operator surface; a Pi tool
for handoff export remains unavailable.

## Goal

Provide one reusable workflow engine with:

- trusted static TypeScript workflow authoring and a human-approved dynamic
  frontend that runs the same authoring surface in a sandboxed process;
- typed task/artifact handles that materialize a declarative durable graph;
- stable tasks, explicit order/data dependencies, parallelism, pipelines,
  bounded fan-out/fan-in, and bounded nested workflows;
- schema-validated agent results and deterministic support tasks;
- declared cost/runtime budgets, optional total-token guards, and durable
  wall-clock deadlines;
- append-only lifecycle state, leases, fencing, resume, retry, replay, and
  reconciliation;
- fail-closed persistence, required and advisory finalizers declared with
  `ctx.finalize`, and bounded UI;
- physical child execution delegated to the exact extension-owned
  `SubagentService`.

```text
TypeScript effects
  (trusted static source in-process; approved dynamic source in a
   sandboxed process, declarations crossing a bounded RPC bridge)
      ↓
validated TaskSpec graph
      ↓
journal + scheduler + recovery
      ↓
shared pi-subagent service (agent tasks)
in-process support executor (support tasks)
linked child workflow run (nested workflow tasks)
```

Workflows without result-dependent branches can materialize their complete DAG
before execution. Data-dependent workflows materialize the same graph
incrementally across explicit result barriers.

`pi-workflow` owns orchestration. It does not spawn private child runtimes or
own publication, push, pull-request, merge, release, or deployment policy.

## Stability

`@vegardx/pi-workflow` 1.0.0 freezes four surfaces: the authoring API
(`defineWorkflow`, `defineSupportTask`, `WorkflowContext`, the handle and
request types), the service API (`createWorkflowService`,
`WorkflowServiceOptions`, every `WorkflowService` method and the views it
returns), the contract layer (the revision-21 schemas, constants, and
compatibility predicates), and the extension entry (the default export of
`@vegardx/pi-workflow/extension`, the fourteen `WORKFLOW_TOOL_DECLARATIONS`
tools, the `/workflow` grammar, the `pi-workflow` widget, and the `alt+w`
inspector). A breaking change to any of them is a new major version; adding
an export, an optional option or view field, a tool, or a `/workflow`
subcommand is a minor version; see
[Contracts](docs/contracts.md#public-api-and-stability) for the rule and
[CHANGELOG.md](CHANGELOG.md) for the record. 1.1.0 was such a minor release:
it adds the optional `WorkflowServiceOptions.registeredRoots` and the
package's own builtin workflow root, and changes nothing frozen. 2.0.0 is a
major for one reason only: contract revision 19 cannot read revision-18
persisted runs, and there is no migration. Its one schema change is additive
(the optional agent-task `memoryBytes`). 3.0.0 is a major for the same
reason: contract revision 20 cannot read revision-19 persisted runs, and it
reads them from a different place (see
[Where state lives](#where-state-lives)); it also requires Pi 1.4. 4.0.0 is
a major for the same reason: contract revision 23, for the agent workspace's
`startAtInput`, cannot read revision-22 runs. 5.0.0 is a major for the same
reason — contract revision 24, for the agent request's `continueFrom`, cannot
read revision-23 runs — and because the component library and `plan-to-ship`'s
output change shape with the review loop. 6.0.0 is a major for the same
reason: contract revision 25, for the pi-subagent revision-11 handshake and its
1 GiB guest memory floor, cannot read revision-24 runs. 7.0.0 is a major for
the same reason: contract revision 26, for the pi-subagent revision-12
handshake and its `capacity` failure code, cannot read revision-25 runs; the
subagent binding also gains the required `maxSlots`. 8.0.0 is a major for the
same reason — contract revision 27, for the persisted model-routing evidence on
an agent task, cannot read revision-26 runs — and because the model tiers, the
routing option, the removed stand-in models and the review record change
shape.

Import from the package root for anything that declares a shape or drives
the two APIs:

```ts
import { createWorkflowService, defineWorkflow } from "@vegardx/pi-workflow";
```

The engine (reducer, scheduler, executors, static runtime, materializer,
registry discovery, stores, projections, predicates, identity derivations,
and the dynamic VM host) lives at `@vegardx/pi-workflow/runtime`. That
subpath is exported but **not frozen**: its names may change in any minor
release, no name is exported from both entries, and the import gate refuses
it from a workflow definition. Embedders that import it accept that cost:

```ts
import { WorkflowRunJournal, reduceWorkflowEvents } from "@vegardx/pi-workflow/runtime";
```

Two further subpaths are exported and also **not frozen**, each until a later
minor pins it: `@vegardx/pi-workflow/components`, the component library
authored definitions may import (see [Component library](#component-library)),
and `@vegardx/pi-workflow/service-provider`, the seam another Pi extension
acquires a narrowed workflow client through (see
[Service provider](#service-provider)). Neither export list is pinned; both are
checked to be disjoint from the two pinned lists, so no frozen surface can move
with them.

`@vegardx/pi-workflow/package.json` is exported so an embedder can read the
installed `version` without knowing the install path
(`import("@vegardx/pi-workflow/package.json", { with: { type: "json" } })`).
Deep `dist/` paths are not exported. The exact root and runtime export lists
are pinned in `test/fixtures/public-api/root-exports.json` and
`runtime-exports.json`; the pack check and `test/public-api.test.ts` fail
when the package deviates from them.

## Where state lives

Run state is not project content. Runs, leases, `/workflow prune` trash, and
dynamic workflow proposals live under the Pi agent directory, keyed by the
project path:

```text
<agentDir>/workflow/<project key>/runs/<run-id>/
<agentDir>/workflow/<project key>/leases/<run-id>.lease.json
<agentDir>/workflow/<project key>/trash/<yyyymmdd-hhmmss>/<run-id>/
<agentDir>/workflow/<project key>/dynamic/<sha256>/
```

`agentDir` is `getAgentDir()`. The project key is Pi's own encoding of the
resolved project path — the leading separator dropped, every remaining
separator and colon rewritten to `-`, wrapped in `--`, so `/Users/x/src/proj`
becomes `--Users-x-src-proj--`. It is the key Pi already names
`<agentDir>/sessions/<project key>` with, so a project's sessions and its runs
are sibling directories. `src/persistence/state-root.ts` is the one place that
derives it (`workflowStateRoot`, exported from
`@vegardx/pi-workflow/runtime`); the shipped extension passes the result as
`WorkflowServiceOptions.storeRoot`, and an embedder that supplies its own
store root still decides where its state goes.

Definitions are the opposite and do not move: `<cwd>/workflows/*.workflow.ts`,
`<cwd>/.pi/workflows`, and `<cwd>/.pi/agents/*.md` are source and discovery,
read and reviewed with the project, and stay in the project.

Run state written by an earlier release under `<cwd>/.pi/workflow` is simply
not seen: there is no migration, no fallback root, and no dual-root reader.

## Documentation

- [Glossary](docs/glossary.md)
- [Architecture](docs/architecture.md)
- [Contracts](docs/contracts.md)
- [Authority model](docs/authority.md)
- [Persistence and recovery](docs/persistence.md)
- [Failure taxonomy](docs/failures.md)
- [Threat model](docs/threat-model.md)
- [Acceptance inventory](docs/acceptance.md)
- [Implementation research](docs/research.md)
- [Research source ledger](docs/research-sources.md)
- [Roadmap](docs/roadmap.md)
- [Compatibility matrix](docs/compatibility.md)
- [Changelog](CHANGELOG.md)
- [Workflow authoring skill](skills/workflow-authoring/SKILL.md)
- [Workflow operating skill](skills/workflows/SKILL.md)
- [1.0.0 qualification](docs/qualification.md)
- [macOS arm64 Phase 1 qualification](docs/qualification/macos-arm64-phase1.md)
- [macOS arm64 artifact pipeline qualification](docs/qualification/macos-arm64-artifact-pipeline.md)
- [macOS arm64 bounded parallel qualification](docs/qualification/macos-arm64-parallel.md)
- [macOS arm64 settled-result qualification](docs/qualification/macos-arm64-settled.md)
- [macOS arm64 bounded fan-out qualification](docs/qualification/macos-arm64-fan-out.md)
- [macOS arm64 bounded fan-in qualification](docs/qualification/macos-arm64-fan-in.md)
- [macOS arm64 pipeline builder qualification](docs/qualification/macos-arm64-pipeline.md)

## Dependency

[`pi-subagent`](https://github.com/vegardx/pi-subagent) owns every physical
agent run and attempt. Its extension registers a lazy provider on Pi's event bus.
Workflow acquires that exact service through the public typed provider export,
checks the exact runtime contract, and never constructs or shuts down a second
execution service. The required pi-subagent version, contract revision, and
feature values, together with the Pi, Node.js, and typebox ranges and the host
qualification status, are recorded in
[`compatibility.json`](compatibility.json) and explained in the
[compatibility matrix](docs/compatibility.md); tests and the pack check keep
them in step with `package.json`, `src/contracts.ts`, and CI.

## Service provider

The extension publishes the workflow runtime the same way pi-subagent
publishes its own: a lazy, frozen `{ contract, acquire(context) }` answering a
request event on a versioned channel, discovered twice so a provider swapped
during acquisition is refused rather than used. Another extension in the same
Pi process acquires it with

```ts
import { acquireWorkflowService } from "@vegardx/pi-workflow/service-provider";

const workflows = await acquireWorkflowService(pi.events, context);
```

and receives a `WorkflowReadClient`, not the `WorkflowService`. What crosses the
seam is **read, validate, project, observe, start the one allowlisted builtin,
and let a person answer the run**: `list`, `validate`, `project`, `inspect`,
`runs`, `observe`, `startBuiltin`, `awaitRun`, `decide`, `resume`, and `stop`.
There is no `invalidate`, no `retry`, no `reconcile`, and no general `run` —
starting an arbitrary workflow that writes stays the model's own `workflow_run`
call, in the open, in the transcript
([Authority model](docs/authority.md)). A run this client did not start cannot be
awaited through it either.

**The decision surface is the host's, not the model's.** `decide`, `resume` and
`stop` exist for the same reason `startBuiltin` does: a person answers in the
host's own dialog — the ship decision at the end, Retry / Stop / Re-plan when a
task fails — and routing that answer back through the model adds a turn and no
authority. The model never reaches these methods; there is no model-callable
decide and there never will be. What the runtime records is the provenance: a
decision taken here is filed with `source: "service-provider"` next to the
`decidedBy` it always had, so run evidence tells the host's dialog apart from
`/workflow decide` without pretending they are different kinds of authority.

```ts
await workflows.decide(runId, "ship", {
	decision: { ship: true },
	approver: "human:vegard",
});
await workflows.resume(runId, { taskId });   // re-attempt one failed task
await workflows.stop(runId);                  // cancel; handoffs survive
```

`decide` takes the checkpoint key narration shows (`ship`, `approve-<d>`, or
`<namespace>/<key>` inside a fan-out) or a task id, and refuses by name a token
that names no awaiting checkpoint — or more than one. To render what a person is
deciding on, ask `inspect` for the new `"checkpoints"` section: it carries every
checkpoint task's verified input values at `tasks[].checkpoint.inputs`, lease-free
— the ship gate's own `plan`, `summary-<d>`, `reviews-<d>` and `check-<d>`.

Failures that are not a `WorkflowServiceError` are flattened to one fixed
message, so a consumer never sees an internal error string or a stack.

`startBuiltin(ref, {input})` is the one gate, and its frozen allowlist
is `BUILTIN_STARTABLE_WORKFLOWS` — today exactly `["plan-to-ship"]`. Anything
not on it, every project and `dynamic:<sha256>` ref included, is refused with
"Workflow `<ref>` is not a builtin a service consumer may start; use
`workflow_run`."

**There is no headless start.** `runBuiltin` and its own allowlist existed for
one definition, a blind plan reviewer, and a plan check is a one-shot subagent
in the host now: one read-only opinion needs no durable run, no journal, no
lease and no allowlist here to be worth having.

```ts
const { runId } = await workflows.startBuiltin("plan-to-ship", {
	input: { plan, planDigest },
});
```

What qualifies a name here is not a property of the definition — a startable
builtin parks, writes and hands off, which is exactly what the headless list
forbids — but that **a person already decided, in a host dialog, one step
ago**. Routing that answer back through the model so it calls `workflow_run`
adds a turn and no authority. So `startBuiltin` creates the durable run and
returns its id: it never awaits and never observes. `input` is validated
against the definition's `inputSchema` with the same refusals `workflow_run`
raises and no run created by a refused one. **There is no `effort`:** the dial is
gone, models are set per role on the definition, and `plan-to-ship`'s
implementation roles inherit the host session's own model. A consumer that wants
a different model changes the session it starts the run from.

The run is an ordinary run: same journal, same checkpoints, visible in
`/workflow` and the widget, decided with `/workflow decide`, and readable
through this same client's `runs` and `inspect`. `awaitRun` is permitted on
it, because this client started it. The one thing that marks it is provenance:
its `run-created` event records `origin: "service-provider"`, because no model
turn and no `/workflow` command is in the transcript to show where it came
from. A run started by the tool or by the UI command records no origin — the
runtime cannot tell those two apart.

### Narrating a run

A host that shows a run to a person needs more than a status: pi-maestro posts
each task completion into the conversation and then gives the model a turn on
the interesting ones — a normalized review, the resumed implementer's answer, a
failure, the ship gate. Two methods carry that, and between them they are the whole surface.

`observe` fires once per durable append. The append that moved a task to a
terminal status — and only that one — carries `task`:

```ts
workflows.observe(({ runId, status, sequence, task }) => {
	if (!task) return;                       // most appends settle no task
	const { stage, taskKind, deliverable, cause } = task.narration;
	// stage      "recheck-d0" — `${namespace}/${key}`, as one string
	// taskKind   implement | check | review | normalize | resume | adjudicate
	//            | synthesis | gate | refine | other
	// deliverable "d0" — when the stage key names one
	// cause      a sanitized sentence, for a task that did not complete —
	//            composed from the journalled codes, never the child's prose
	post(`${stage} ${task.status}${cause ? `: ${cause}` : ""}`);
});
```

`task` also carries `taskId` and the execution's `outcome`, so a completion and
a failure are told apart without a second call. It carries **no** `summary`: an
observation is a synchronous notice in sequence order that reads no file, and a
summary is an artifact.

`inspect(runId, {include: ["run", "tasks", "output"]})` is where the summary
comes from. Every projected task carries the same `narration`, and with both
`"tasks"` and `"output"` asked for it carries `narration.summary` as well — the
agent's own `summary`, `verdict`, `answer` or `synthesis` when its result has
one, else a bounded rendering of the structured result
(`{checkPassed: true, findings: [3 item(s)]}`), cut to 1024 characters. That one
call is what a host hands the model when it wants a turn on what a task said.

Everything in `narration` is **derived** — from the task key, the journalled
outcome, and (for the summary) the committed result artifact. No definition
authors it, nothing about it is persisted, and it moves no contract revision.
The kind vocabulary is the stage-key convention `plan-to-ship` documents: a
leading `implement`, `check`, `recheck` (a `check`), `review`, `normalize`,
`resume`, `adjudicate`, `synthesis` or `refine` segment names the kind and the rest of that
segment names the deliverable — nothing follows the deliverable id — a checkpoint
is `gate` whatever it is called, and anything else is `other` — which is the
honest answer for a project definition that names its tasks its own way, not a
failure.

### Ceilings

The host's mode bounds every delegation this process makes, and it says so in
**pi-subagent's** vocabulary rather than its own: a `DelegationCeiling` is
`{workspaceModes?, tools?}`, registered once with
`registerDelegationCeilingProvider(pi.events, () => ceiling)` from
`@vegardx/pi-subagent/ceiling-provider`. pi-subagent's preflight refuses a launch
above it by name — *"workspace mode exceeds host ceiling: worktree (host allows
read-only)"*, *"tool exceeds host ceiling: write"* — and this package's job is to
carry the bound from the start of a run to every request the run makes, and to
refuse a start that could only ever end in that refusal.

**Definitions declare their needs** in the same vocabulary, as definition
metadata: `meta.needs = { workspace: "read-only" | "worktree" }`. `deep-research`
and `deep-review` declare `read-only`; `plan-to-ship` declares `worktree`. A
definition that declares none — every project definition written before this, and
every dynamic proposal — is **read as needing a `worktree` workspace**, because a
definition that writes and says nothing must not slip under a read-only ceiling.
`workflow_list` and `workflow_validate` report the resolved value as
`workflow.needs = {workspace, declared}`, and `workflow_validate`'s one-line
result says when the reading was an assumption:

```text
valid: my-workflow v1; needs a worktree workspace (assumed: the definition declares no needs)
```

**Starts carry the ceiling, and the caller decides.** `workflow_run` — the
model's tool — reads the host-registered provider and passes what it answers,
because the model acts inside whatever mode the host is in; a definition whose
needs exceed it is refused **before the run exists**, naming both sides:

```text
plan-to-ship needs a worktree workspace; the host ceiling allows read-only.
```

`startBuiltin(ref, {input, ceiling?})` takes an **explicit** ceiling and
refuses the same way. It does not read the provider, and that is deliberate: the
host starts the plan's run *while switching modes*, so the provider still answers
for the mode it is leaving. `hostCeiling()` on the read client is there for a
host that wants to show the current bound before it asks. `/workflow run` — a
person typing a command — passes none: they are the one who set the mode.

**The run records it and forwards it.** The ceiling is written onto the run
record at creation (`WORKFLOW_CONTRACT_REVISION` 22) and `task-launcher.ts`
lowers it onto every `SubagentRequest` the run makes, including a nested run's,
which inherits its parent's. A run **keeps the ceiling it started with**: the
answer a host would give now is a different answer, and a run whose bound moved
under it would be a run whose evidence no longer explains its own launches. A
launch above it is refused by pi-subagent's preflight and reported as that task's
failure on the existing path. Runs with no ceiling behave exactly as before.

### The session model a run inherits

A definition sets a model **per role**. A role either pins one exactly —
`{provider, id, thinking}` — or writes the literal `model: "inherit"`, which
means the model and thinking level the **host session** is using. There is no
effort dial behind either: `cheap | standard | deep` is gone, and what is left of
it is one fixed row per stage in `envelope` (limits and budget shares) plus the
`light | normal` tier a review still has (of the four routing tiers `fast | light |
normal | frontier`, `frontier` is never a review lens and `fast` runs only as a
standing sweep, so both are refused by name).

A definition that inherits declares it, so a start can be refused before
anything durable exists:

```ts
meta: { /* … */ needs: { workspace: "worktree", sessionModel: true } }
```

```text
deep-review inherits the session model, and this host has none.
```

`inherit` is resolved **once, at run start**, from the provider an embedder
installs as `WorkflowServiceOptions.sessionModel` (the shipped extension installs
`() => resolveSessionModel(pi.events)` from
`@vegardx/pi-subagent/session-model-provider`), and the exact answer is written
on the run record as `sessionModel: {provider, id, thinking}`. Every task that
inherited is then materialized with *that* value — substituted before hashing, so
`AgentTaskRequestSchema`, task identity and pi-subagent's contract never learn
the literal exists. Four things follow:

- **a run never mixes models.** Switching model mid-run does not split the run's
  implementers across two of them.
- **the journal says which model built the work**, because the resolved model is
  inside every persisted request and named once on the record.
- **replay is deterministic.** Resolution reads a frozen record field, never the
  host's answer of the moment, so a resume re-declares the identical identity. A
  nested run inherits its parent's resolved value verbatim.
- **pi-subagent never sees the literal.** The launcher forwards the exact model.

A definition that inherits without declaring `needs.sessionModel` is not quietly
served: the declaration fails materialization with `agent task declares model:
"inherit", but the run resolved no session model; declare needs.sessionModel so
the start is refused instead`.

Because the runtime sends the **resolved exact model**, pi-subagent's preflight
checks it against the agent template's `allowedModels` as an ordinary request. An
`inherit` entry in a template admits a *direct* delegation that asks to inherit,
not a workflow task that already resolved one — so a template used by an
inheriting role must also admit the session's model, by its exact
`provider/id:thinking` key or through `host`, or the task fails preflight with
`model exceeds ceiling: <model>`. The shipped `implementer` and `planner`
templates list `host`, so the host's model admission must cover the models it
runs sessions on.

`project(ref, input)` is the lease-free half of the seam: it runs the
definition's `run(ctx)` against a context that declares nothing durable — no
journal, no lease, no task identity, no subagent, no filesystem — and returns
the summed declared reservations of every task the graph would declare for
that input, the run's effective budget, and whether the one fits inside the
other. Barriers resolve from values synthesized out of the declared output
schemas, and a boolean synthesizes as `true`, so the projection is the
worst-case branch rather than an average one.

## Pi tools

The packaged extension registers every entry of the exported
`WORKFLOW_TOOL_DECLARATIONS` table, which carries each tool's parameter
schema, output schema, and service binding:

| Tool | Parameters | Output schema |
| --- | --- | --- |
| `workflow_list` | none | `WorkflowDefinitionListingSchema` |
| `workflow_validate` | `ref`, optional `input` | `WorkflowValidationResultSchema` |
| `workflow_run` | `ref`, `input` | `WorkflowServiceRunReceiptSchema` |
| `workflow_status` | `runId` | `WorkflowServiceRunViewSchema` |
| `workflow_wait` | `runId`, optional `timeoutMs` | `WorkflowServiceWaitViewSchema` |
| `workflow_stop` | `runId`, `reason` | `WorkflowServiceRunViewSchema` |
| `workflow_reconcile` | `runId`, optional `taskId` | `WorkflowServiceReconcileViewSchema` |
| `workflow_runs` | optional `statuses`, `includeChildren`, `limit`, `cursor` | `WorkflowRunPageSchema` |
| `workflow_inspect` | `runId`, optional `include`, `taskId` | `WorkflowRunInspectionSchema` |
| `workflow_logs` | `runId`, optional `afterSequence`, `limit` | `WorkflowLogPageSchema` |
| `workflow_invalidate` | `runId`, `taskId`, `reason` | `WorkflowServiceRunViewSchema` |
| `workflow_retry` | `runId`, `taskId`, `reason` | `WorkflowServiceRunViewSchema` |
| `workflow_resume` | `runId`, `reason`, optional `taskId` | `WorkflowServiceRunViewSchema` |
| `workflow_propose` | `source` | `DynamicWorkflowProposalViewSchema` |

Each tool result carries the typed service value as `details` and the same
value, checked against its output schema, as JSON text bounded to 48 KiB
(`workflowToolText`): run and log pages shrink to the bound and re-cursor so
later pages stay complete, an oversized inspection is refused with guidance to
narrow `include` or pass `taskId`, an oversized run `output` is omitted in
favor of the durable output artifact, and an oversized `workflow_list` shrinks
its `workflows` array with a marker while keeping every `problems` entry. `workflow_run` returns a durable run ID immediately.
Use `workflow_wait` for the bounded result (with `timeoutMs`, the current view
marked `timedOut` while the run keeps driving) or `workflow_stop` to persist
stop intent, abort in-process support work, and drain active child work.
`workflow_reconcile` takes `runId` and an optional `taskId` (forwarded
unchanged to `reconcile(runId, { taskId })`) to reconcile one cleanup-blocked
task instead of every blocked task in order. `workflow_runs`,
`workflow_inspect`, and `workflow_logs` read without taking a run lease;
`workflow_invalidate` re-executes a settled task and its dependents on a
failed or interrupted run; `workflow_retry` is the same restricted to a task
whose current execution failed or was interrupted, and `workflow_resume`
re-attempts an interrupted agent task on its existing subagent run and
attempt, preserving the child session. Both act only on durably failed or
interrupted root runs; `availableActions` in `workflow_runs` and
`workflow_inspect` lists them when they are legal. Every tool renders a
one-line call and collapsed result in the TUI from the table's
`summarizeCall`/`summarizeResult`.

`workflow_wait` on a run parked at a checkpoint returns its `waiting` view
immediately, marked `parked: true` and listing `pendingCheckpoints` — each
with the prompt, the task key, the answer shape, the declared inputs, and the
instruction to surface the question and stop; do not poll it. Checkpoint
decisions are human-only: there is no model-callable decide tool, by design,
and a model must never decide a checkpoint. A parked run is surfaced to the
operator: in a session with UI, Pi asks the person itself with a guided form
(the prompt, the inputs, and one dialog per decision field), and `/workflow
decide <run> <task> [json] [reason…]` and the inspector's decide entry open
the same form; passing `<json>` keeps the direct path. Every route requires an
interactive Pi session and an explicit confirmation, records the Pi session
identity as approver (never an argument), and is the pass-through for
`service.decide(runId, taskId, { decision, approver, reason? })`.
`workflow_propose` submits dynamic workflow TypeScript source and returns its
proposal as `dynamic:<sha256>`; it only proposes. Approval is human-only and
never a tool: there is no `workflow_approve`, `workflow_reject`, or
`workflow_proposals` tool, and `workflow_validate` and `workflow_run` accept a
`dynamic:<sha256>` reference only after a human approved it (see
[Dynamic workflows](#dynamic-workflows)).

### Operator surface

The extension registers one command, one shortcut, and one widget, all of
which are projections of the service's read surface: they consume
`availableActions`, `requiresAttention`, `ownership`, and `leasedElsewhere`
from run summaries and never decide legality themselves.

```
/workflow                                   inspector (TUI) or run list (print, rpc, json)
/workflow list                              trusted definitions
/workflow runs [--all]                      durable runs; --all includes nested children
/workflow prune [--apply] [--older-than <duration>]
                                            store-level; dry run without --apply
/workflow validate <ref> [json]
/workflow run <ref> [json]                  TUI without json opens an editor
/workflow show|status <run-prefix>
/workflow logs <run-prefix> [--tail <n>]    n: 1..500, default 20
/workflow wait <run-prefix> [--timeout <ms>] ms: 1000..3600000
/workflow stop <run-prefix> [reason…]
/workflow reconcile <run-prefix> [task-key]
/workflow invalidate <run-prefix> <task-key> [reason…]
/workflow retry <run-prefix> <task-key> [reason…]
/workflow resume <run-prefix> [task-key]
```

Run prefixes resolve through `listRuns` (children included) and an ambiguous
prefix is refused with the candidates; task keys are paths
(`phase-1/report`) or full task ids and never address abandoned tasks. The
action subcommands are derived from `IMPLEMENTED_WORKFLOW_RUN_ACTIONS`, so
the grammar, completions, and inspector palette only ever offer service
methods that exist; `decide`
(`/workflow decide <run-prefix> <task-key> [json] [reason…]`, which prompts
for the decision when `json` is omitted), `approve`, and `reject` follow as
human-only subcommands. `stop`, `invalidate`, `retry`, and `resume` ask for
confirmation when a UI is present; `print` mode executes directly and writes
to stdout.

`prune` is the one subcommand that is not a run action and takes no run
prefix: it addresses the run store, so it is not derived from
`IMPLEMENTED_WORKFLOW_RUN_ACTIONS`, never appears in the inspector's per-run
palette (which is `availableActions` and nothing else), and is not a tool. It
moves every terminal, settled run - `completed`, `completed-degraded`,
`failed`, `cancelled` - together with its lease file into
`<store>/trash/<yyyymmdd-hhmmss>/<run-id>/`, beside a manifest recording
the run ID, its status, when it was pruned, and why. A run that is still
running, still recoverable (`interrupted`, `cleanup-blocked`), or leased by a
live Pi process is refused; `--older-than` (`30m`, `24h`, `7d`, `4w`) keeps
recent runs. Without `--apply` it only lists what would move; with `--apply`
it confirms first when a UI is present and executes directly in `print` mode.
Pruning is an operator action on durable state outside a run's journal: it
appends no event and changes no run's status (see
[docs/authority.md](docs/authority.md)). **Nothing is deleted.** A pruned
run's evidence - journal, tasks, artifacts, decisions - is exactly the bytes
it had, under the trash entry's `run/`, and is recoverable by hand: move
`run/` back to `<store>/runs/<run-id>` and `lease.json` back to
`<store>/leases/<run-id>.lease.json`, where `<store>` is the project's store
root, `<agentDir>/workflow/<project key>` (see
[Where state lives](#where-state-lives)). `alt+w` opens the inspector without interrupting input. In the
TUI a two-line `pi-workflow` widget below the editor shows
`workflows ongoing: …` and `workflows need action: …`, is hidden when neither
applies, names `/workflow prune` on the attention line when every run that
needs action is a terminal prunable one (nothing else about attention changes:
a terminal failed run needs action until it is pruned), marks runs leased by another Pi process as `(n elsewhere)`, refreshes
from `subscribe`, and polls only while nonterminal runs exist. While a run
this session owns waits for a decision, its first line becomes
`waiting for you: <prompt>` and the counts collapse into the second.

## Bundled skills

The package ships the model-invoked `workflow-authoring` skill under
`skills/` (declared through `pi.skills`). It documents definition roots and
trust, the import allow-list, `defineWorkflow`, the `ctx` API with the bounds
and error messages the runtime throws, agent request limits, budgets, support
tasks, nested workflows, checkpoints, dynamic workflows (the same source
proposed through `workflow_propose`), failure semantics, invalidation, and the
validate-run-inspect loop, with examples that a test loads through the real
definition loader and through the dynamic manifest VM.

Two short **reference** skills ship beside them, `plan-schema` and
`workflow-components` under `skills/`, each a directory with its own `SKILL.md`
because Pi discovers a skill only from a directory containing that file. They
are tables, not prose: the pi-maestro plan document (deliverables, tasks, stage
kinds, policy dials, the default stage list, and what a stored plan has already
been validated for) and the component library (what each component lowers to,
its key rule and refusals, the stage envelope, the shared `Finding`, and the
compiled stage document). A reviewer that is shown a plan or a compiled graph
preloads them BY NAME — pi-maestro's plan check is one such reviewer — and a
preloaded skill costs a context entry rather than bytes, which is why they stay
short.

The companion `workflows` skill under `skills/workflows/` covers the other
side: operating existing runs — the fourteen `workflow_*` tools and their
bounds, the run statuses, why a parked run is surfaced to the human instead
of polled, the human-only approval and decision acts, the `/workflow` command
grammar, and the `availableActions` legality table — pinned to the runtime in
both directions by `test/skill-operating.test.ts`.

## Builtin workflows

The package ships its own definitions in `workflows/` (in the tarball, and
declared by the `pi.workflows` manifest key). The extension registers that
directory when it creates the service:

```ts
createWorkflowService({
	/* … */
	registeredRoots: [{ path: "<package>/workflows", scope: "builtin", source: "package" }],
});
```

Builtin definitions are **trusted package code**: they are trusted by their
installation source, so they are listed by `workflow_list` with
`scope: "builtin"`, `source: "package"`, and validate and run in any project
without Pi project trust — the project trust gate covers `<cwd>/workflows` and
`<cwd>/.pi/workflows` only. They buy discovery, not authority: a builtin
definition's task requests pass through the same grant intersection, runtime
policy, and human checkpoints as a project definition's.

They are loaded from source by the same loader as any other definition, so
their imports resolve from their own location inside the installed package
(`@vegardx/pi-workflow` resolves to the package itself, `typebox` to the peer
the consumer installed). The pack check installs the tarball and asserts that
`workflow_list` finds them there, with no problems. An embedder ships its own
definitions the same way: `registeredRoots` at construction, or
`service.registerRoot` later, with `scope: "package"` or `"builtin"`. Discovery
loads only `*.workflow.*` files, so `workflows/agents/*.md` travels in the same
directory without being mistaken for a definition.

**One broken file is that file's problem.** Discovery is per definition file:
a file that cannot resolve a module it imports, does not parse, throws while
evaluating, defines no valid default definition, or claims a name already taken
becomes a problem entry instead of an exception for the whole discovery.
`list()` returns `{ workflows, problems }`, where a problem is `{ path, problem }`
— the file's path relative to its root, and one sentence naming the class of
the cause, such as `cannot resolve module '@vegardx/pi-workflow' from
gated-answer.workflow.ts — the project must be able to resolve pi-workflow, for
example through a dependency or link` or `does not parse: Unexpected token
(2:0)`. No host path, URL, or stack text reaches the sentence. `/workflow list`
prints the problems after the table; a ref naming a broken file is refused with
that file's own sentence; every other ref, builtins included, is unaffected.
Roots are visited most trusted first — registered `package` and `builtin` roots,
then `<agentDir>/workflows`, then the project's — and the first file to claim a
name keeps it, so a project cannot shadow a builtin name. Project trust, the
import identity gate, and the discovery budgets are contract refusals and still
fail the whole discovery.

**Agent templates travel with the root.** When a root has an `agents/`
directory, every task a definition from that root launches carries its absolute
path as the request's `agentRoots`, and pi-subagent resolves the named
definition from it under `package` scope. A root consulted this way never
displaces a definition the host already discovers: `<agentDir>/agents/*.md` and
a trusted project's `.pi/agents/*.md` win for their own names. This is what
lets a builtin definition name `lens-reviewer` and run in a project that has no
`.pi/agents` of its own.

### `plan-to-ship`

`workflows/plan-to-ship.workflow.ts` is the first builtin and the only one that
writes: a **compiler** over a pi-maestro plan's `deliverables` and `policy`,
lowered onto the component library into one graph with one approval up front. Its
input is the plan document by value and the sha256 digest of that document's
canonical JSON, and nothing else:

```text
workflow_run { ref: "plan-to-ship", input: { plan, planDigest } }
```

It is also the one name on `BUILTIN_STARTABLE_WORKFLOWS`, so a host that has
already asked a person "Start the run?" can start it through the service
provider's `startBuiltin` instead of sending the model a turn to call
`workflow_run` ([Service provider](#service-provider)). The run is the same
run either way; only `run-created`'s `origin` differs.

It declares `meta.needs = { workspace: "worktree", sessionModel: true }`, because
every implementer and check it runs writes in one and its implementation roles
inherit the host session's model. A host whose delegation ceiling allows
`read-only` cannot start it at all — *"plan-to-ship needs a worktree workspace;
the host ceiling allows read-only."* — and neither can a host with no session
model — *"plan-to-ship inherits the session model, and this host has none."*
Both refusals land before a run exists ([Ceilings](#ceilings), [The session
model a run inherits](#the-session-model-a-run-inherits)).

**Models per role.** There is no effort dial:

| role | model |
| --- | --- |
| `refine` (`planner`) | `inherit` |
| `implement`, `check`, `recheck` (`implementer`) | `inherit` |
| `resume` | the implementer's own: pi-subagent reruns its launch plan |
| `review-<d>/<lens>` (`reviewer`) | routed: `{ persona: "code-review", tier, family: "other" when diverse }` — or the exact `reviews[].model` the plan pinned, at the review stage's thinking level |
| `normalize-<d>` (`reviewer`) | routed: `{ persona: "codebase-research", tier: "light" }`; it returns cluster ids, never prose |
| `adjudicate-<d>` (`adjudicator`) | routed: `{ persona: "adjudication", tier: "frontier", family: "other" }` — the implementer inherits the seat, so its judge comes from another family |
| the `receipt` finalizer (`planner`) | routed: `{ persona: "codebase-research", tier: "light" }`; recording what the run committed is not a thinking task |

The work inherits because the person who chose a model for the conversation that
produced the plan chose it for the work the plan describes. A review does not,
because a review's value is a fixed point of view a reader can reason about.
Limits, budget shares and the 2 GiB worktree memory grant are one fixed row per
stage in `envelope`, and every gate waits the same 24 hours.

**The stage walk.** A plan schema v8 document **authors no stages**. The
compiler derives them, the same list for every deliverable:

| stage | lowers to | task keys |
| --- | --- | --- |
| `implement` | `ctx.agent` | `implement-<d>` (hand-off H1) |
| `check` | `verifyHandoff` at H1 | `check-<d>` |
| `review-fan-out` | `reviewLenses` at H1, beside the check | `review-<d>/<lens>` |
| `normalize` | `clusterFindings`, then a merge-only call when more than one lens reported | `normalize-<d>`, then the record `reviews-<d>` |
| `resume` | the implementer continued in its own session (`continueFrom`) | `resume-<d>` (hand-off H2, or H1 unchanged) |
| `check` (`recheck`) | `verifyHandoff` at H2, only when H2 is new | `recheck-<d>` |
| `adjudicate` | one read-only judge at the resumed hand-off, over what the implementer contested | `adjudicate-<d>` |
| `gate` | `gate` | `approve-<d>`, `ship` |

`review-fan-out` and `normalize` are compiled only when the deliverable's
`reviews` list is non-empty; `resume` and `recheck` only under
`policy.resumes: 1`; `adjudicate` only with both (the default; `0` sends the findings to the gate
unanswered). A check verifies and never fixes; `checkRan: false` is unverified,
not broken, and is not by itself a reason to resume.

**The review loop.** Every lens reports
`{findings: [{claim, location: {file, line?}, evidence, severity: high | medium |
low, suggestion?}]}`. The harness **merges without judging**: findings of one
lens at one place (same file, lines within ±2) are one cluster; whether two
lenses saw the same thing is a question only the normalize call may answer, and
only by merging — an answer that names an unknown or repeated cluster, or
carries anything but `merges`, is ignored whole. The implementer is then resumed
in the session that wrote the change, at its own hand-off, with the check report
and `{items: [{id, claim, location, evidence}]}` ordered by file and line —
severity, lens, model, agreement and suggestion are withheld, so it answers the
finding rather than its reporter. It answers every item `fixed`, `declined` or
`out-of-scope` with its reasoning; an answer that skips or repeats an item is
refused, which leaves H1 standing. What it changed is rechecked. The resume runs
only when there is something to answer: a cluster, or a check that ran and
failed.

**Adjudication.** What the implementer CONTESTED — every cluster it declined or
called out of scope — goes to one judge, `adjudicate-<d>`, a `frontier` model
of a family other than the seat's, read-only at the resumed hand-off. It is
shown the change first, then each contested cluster's id, claim, location and
evidence beside the implementer's disposition and reasoning (severity, lens and
models withheld), and answers `{verdicts: [{id, verdict: upheld | overruled |
undecidable, reasoning}]}`, every contested id exactly once; any other answer
is refused and logged, not retried. Nothing goes back to the implementer, and
**no ruling holds the run**: a refused or failed adjudication leaves the
clusters unadjudicated. With nothing contested the stage is skipped with a log
line; a cluster every reporter of which ran at the `fast` tier is a lead and is
not adjudicated. The record carries each ruling on its cluster
(`adjudication: {verdict, reasoning, model, thinking, alias?, tier?, family?}`)
and the judge on `adjudicator`, and every gate, the receipt note and
`shipSummary` count contested, upheld, overruled and undecidable. When at least
two clusters, and at least half of them (`CONTESTED_SPEC_RATIO`), were
contested, the gate adds one sentence: the deliverable's spec is the likely
problem, not its implementation.

The builtin `pi-workflow/reviews-record` support task commits the harness's
record as `reviews-<d>`: the reviewers (`reviewerKey`, lens, model, thinking,
the router's optional alias, tier and family, attempt, status, count), the
clusters (claim, location, highest severity, `reportedBy` with attribution
stamped from the journal, `agreement: {count, of}`, suggestions, raw indices,
and the disposition), and the normalizer (`deterministic` or `model`, with its
model, the router's evidence, and prompt digest). The router's evidence never
enters `reviewerKey`, which hashes the exact model.
**A decline never holds the run**: the gate shows the counts — reviewers that
reported, clusters, clusters two or more reviewers raised, dispositions by
kind, rulings, and the last check — and the record carries the reasoning.

**What the plan schema deleted is refused by name.** There is no migration, so
each deleted key parses — a TypeBox "unexpected property" is not something a
person can act on — and the compiler then refuses it, one sentence each:
`policy.effort` with *"plan schema v8 removed `policy.effort`; models are set per
role and budgets are fixed"*, `tasks[].review` and v3's `tasks[].by` with *"plan
schema v8 moved review routing to `deliverables[].reviews`; a task is work
only"*, and `deliverables[].stages` with *"plan schema v8 does not author stages;
the compiler derives them from `reviews` and `policy`"*. That refusal, and every
other rule (`reads` between deliverables, more than 16 reviews, an `after` that
points forwards), lands **before the first task is declared**, so it costs
nothing.

**The gates come from `policy.gates`, and only from there.**

`policy.gates` decides what happens at the **end** of the run, and it is what the
mode a person left plan mode in chooses:

| `policy.gates` | gates | mode |
| --- | --- | --- |
| `ship` (default) | One `ship` gate over every handoff: the single human decision, after all the work and before publication. | `ask` |
| `every-deliverable` | A gate after each deliverable but the last, then `ship`. Answering `{"proceed":false}` stops the walk and declares nothing after it. | `ask` |
| `none` | **No gate anywhere.** When every deliverable is done the run completes and the **host publishes on completion** — on the authority of the yes that started the run. | `auto` |

Under `none` the run commits the *same* receipt a `ship: true` decision commits —
`receipt.planDigest`, `receipt.refs`, and one `deliverables[]` entry per handoff —
so a publication reader needs no new field, only `receipt`. What the ship gate
would have shown a person becomes `output.shipSummary`: the refined plan, and per
deliverable the implementer's latest report, the review record and the last
check — the gate's own `plan`, `summary-<d>`, `reviews-<d>` and `check-<d>`
inputs. The host renders that before it publishes.

`output.approved` is **always true**, under every gate policy: the start of the
run is the approval, `approve-plan` is gone, and nothing in a run can answer that
question a second time. Read `shipped` for the decision and `receipt.planDigest`
for what was approved.

**The start of the run is the approval.** `approve-plan` and
`approve-plan+ship` are gone, and a plan naming either is refused by name at
compile: *"`policy.gates` is "approve-plan+ship", which was removed because the
start of the run IS the approval — the plan-mode exit's yes, or a deliberate
`/plan run` — so ask for "ship", one decision after all the work and before
publication, or "every-deliverable", which adds one after each deliverable."*
A run exists because a person said yes to the plan it carries, so the first
work task is ready the moment the run is created; an up-front gate only asked
that same person to approve the same digest seconds later.

A plan cannot declare a gate of its own. When no gate can stop the walk
part-way the implementers are declared up front and run concurrently;
`every-deliverable` is walked strictly deliverable by deliverable, because work
nobody approved must not already be running when a person says stop.

**The compiled stage document, and the lowering.** One compilation, two views,
so they cannot drift. `compileStageDocument(plan, policy)` returns the
plan-facing `CompiledStageDocument` typed by `CompiledStageDocumentSchema` on
`@vegardx/pi-workflow/components` — the stages each deliverable got, in the
plan's own vocabulary — which is what a host shows a person before starting,
what a host's plan check reads, and what pi-maestro derives from the stored plan
for itself. `compileStages(plan, policy)` returns
the lowering: every task key the run will declare, in order, with the gate keys
it parks on, so a finding can point at `check-d0-fix-1` rather than at a
paragraph. Both are exported from the
definition; only the first is a shared contract.

**What "ship" means.** Nothing is pushed, merged, published, or turned into a
pull request — the runtime never applies a handoff, and `policy.publish` travels
on the plan for a reviewer and a host to read and is never read here. Shipping
is a receipt: for each deliverable the workflow-owned `git-format-patch`
artifact and the durable ref
`refs/pi-subagent/handoffs/<subagentRunId>/<subagentAttemptId>`, which survives
the child's release, plus the `planDigest` that was approved. A person — or
pi-maestro's audited Bash, authorized by the `ship` decision — takes it from
there with `git cherry-pick <handoffCommit>`.

A lens's `tier`/`diverse` resolve through `policy.reviewDefault` when the lens
says nothing. The host's router picks the model behind a tier
(`needs.modelRouting`; a host with none is refused at start);
`reviews[].model` pins an exact route.

**The four agents.** The definition names `planner`, `implementer`,
`reviewer` and `adjudicator`, and the package ships all four under
`workflows/agents/`. The run
carries that directory to pi-subagent as the request's `agentRoots`, and under
pi-subagent's `agentRootsFirst` a definition shipped there WINS over a
`<agentDir>/agents/*.md` or trusted-project `.pi/agents/*.md` of the same name.

Each template is an authority **ceiling** a task may narrow but never widen:
the implementer is the only one with `edit`/`write`/`bash`, the only one
allowed `workspaceModes: [worktree]`, and carries a 2 GiB
`workspaceWriteBytes` ceiling so a real install and build fit.

**The host admits the model.** Every shipped template lists `host` in
`allowedModels` and names no default `model`; `implementer` and `planner` also
keep `inherit` for a direct delegation. pi-workflow always sends the RESOLVED
exact model (the router's answer for a `modelRole`, the session model for
`inherit`), and pi-subagent's preflight asks the host's model-admission
provider whether it stands behind that model at that thinking level. The host
must register one with `registerModelAdmissionProvider` from
`@vegardx/pi-subagent/model-admission-provider` and admit every model its
router answers and every session model it runs on. On a host that registers
none, every builtin task is refused by name at preflight with `model exceeds
ceiling: <model> (template admits host, no host model admission provider
answered)`; a model the host declines is refused with `model exceeds ceiling:
<model> (template admits host, host does not admit it)`.

### `deep-review`

`workflows/deep-review.workflow.ts` is the shared review stage, so every caller
declares a reviewed subject the same way. It is also the smallest definition
built entirely out of the `@vegardx/pi-workflow/components` entry point:
`envelope` is every limit and `reviewFanOut` is the whole graph.

```text
workflow_run { ref: "deep-review", input: { subject, lenses?, synthesis?, maxFindings? } }
```

`subject` is one of three closed shapes, so a subject with nothing to read is
refused by `workflow_validate` rather than discovered by a reviewer:
`{ kind: "worktree-handoff", title, summary, handoff }` (the patch's identity —
baseline, commit, digest, size — never its bytes),
`{ kind: "tree", title, summary }` (the working tree the run can read), or
`{ kind: "document", title, summary, document }` (up to 256 KiB, delivered
whole across context entries). `lenses` is 1 to 16 of
`{ id, tier?, diverse?, skill?, model?, brief? }` and defaults to
`correctness`, `contracts`, and `risk`. `synthesis` is `required` (the
default), `optional`, or `none`.

The stages, in order:

1. **`review/<lens>`** — one read-only `lens-reviewer` per lens over the one
   subject, all at once, `disposition: "optional"`. The task key *is* the lens
   id; a repeated id takes `-2`, `-3`, … by declaration ordinal, never by a
   counter over runtime data.
2. **the barrier** — `ctx.settled` inside `reviewFanOut`. The verdict and the
   findings are computed from the lenses that reported, on a deterministic rail:
   two lenses that say the same thing about the same place say it once, the
   most severe wins, and a blocking finding forces `request-changes` even from
   a lens that approved.
3. **`review-synthesis`** — a reducer over the reports that arrived, declared
   only when `synthesis` is not `none` and at least one lens reported. It
   writes prose; it never decides the verdict.

The output is `{ verdict, findings, coverage, synthesis? }`. `coverage` carries
one row per declared lens — `{ lens, reported, verdict? }` — so a review that
lost a lens reads as three of four rather than as a complete one. **There is no
gate and no worktree**: nothing here writes, decides, or parks, which is why it
is safe to run while planning.

One agent template, `lens-reviewer`, covers both the lens reviewers and the
reducer. Its ceiling covers the component library's `review` and `synthesis`
rows at every review tier, and its `allowedModels` lists `host`, so a
`diverse` lens runs on whichever family the router answers, provided the host
admits it (see "The host admits the model" under `plan-to-ship`).

**Nothing here inherits the session model,** and that is a decision rather than
an omission. Every lens asks the host's router for a `code-review` model at its
tier (`normal` when it names none; `frontier` and `fast` are refused by name),
and the reducer at `normal`. A review's value is a fixed point of view a reader
can reason about. `deep-review` therefore runs on a host with no session model
at all — which is what keeps it safe to run while planning — and declares
`needs.modelRouting`, so a host with no router is refused at start.

A dead lens costs one thing today, stated rather than hidden: a materialization
barrier's control edge covers every task the barrier closed over, so the
reducer declared after it is blocked even though its inputs name only the
lenses that reported. It is therefore declared optional and read through
`ctx.settled`, and a run that loses a lens ends `completed-degraded` with the
verdict, the findings and the coverage all committed — never failed.

### `deep-research`

`workflows/deep-research.workflow.ts` answers one question from several
independent threads at once, has each thread's claims checked by a *different*
thread, and reports the answer with what it rests on.

```text
workflow_run { ref: "deep-research", input: { question, sources? } }
```

`question` is up to 2048 characters. A caller who names no `sources` gets three
fixed angles — `evidence`, `counterpoint`, `context` — which is what the `depth`
dial's `standard` column selected before the dial was removed. A caller who does
name `sources` gets one thread per source instead, up to 16 of
`{ id, kind: "path" | "url" | "note", ref | text, title? }`. Every role asks the
host's router for a `normal` `codebase-research` model, the cross-check for
another family (`family: "other"`); nothing here inherits the session model
either.

The stages, in order:

1. **`research/<thread>`** — one read-only `researcher` per thread, all at
   once, `disposition: "optional"`. The task key *is* the source id, or the
   angle id from the fixed table: `forEach`'s `idOf`, reading a field that is a
   literal or a required input field in both cases. Reordering the sources moves
   the tasks without renaming any of them.
2. **the barrier and the claim merge** — `ctx.settled`, then a deterministic
   rail: the claims of the threads that reported, in (thread, claim) order,
   with ids made unique and the tail past 64 dropped. Nothing is
   de-duplicated. Two threads reaching the same claim from different material
   is corroboration, which is the strongest thing a fan-out produces; a review
   collapses a repeated finding, and research must not.
3. **`cross-check/<thread>`** — one checker per reporting thread that still
   owns a claim, briefed as the *next* reporting thread, so **no thread marks
   its own homework**. It runs on the other model family for the same reason,
   and reports `agrees` plus a note per claim it was handed. A row naming a
   claim the checker was never given is dropped rather than reported.
4. **`synthesis`** — a reducer over the threads that reported. It writes the
   `answer` and nothing else: the claims and the cross-checks are already
   computed and are not the model's to change.

The output is `{ answer, claims, crossChecks, coverage }`. A claim is
`{ id, statement, support: [{ source, quote? }], confidence }`; a cross-check
is `{ claim, by, agrees, note? }`; `coverage` carries one row per declared
thread — `{ thread, reported, claims?, checkedBy? }` — so an answer that lost a
point of view reads as two threads of five rather than as a whole one. A run
whose reducer never ran still records every claim and a deterministic `answer`
saying what is missing. **There is no gate, no worktree and no handoff**:
the graph is structurally headless, which `headlessBuiltinViolations` asserts
against the shipped file. That is a property of the graph and not a licence to
start it without a model turn — no service consumer may start `deep-research`,
because what puts a name on `BUILTIN_STARTABLE_WORKFLOWS` is a person's decision
one dialog ago rather than anything a definition declares.

Its one agent template is `researcher`, and it covers all three kinds of task.
It has `read`, `grep`, `find` and `ls` and **no network tool**, so a `url`
source is a citation a thread may cite and may not fetch; a claim resting on
one is reported at low confidence rather than dressed up as read.

## Component library

`@vegardx/pi-workflow/components` is the library the builtins are assembled
from, and the one package subpath besides the root that the definition import
gate accepts. It exports `gate` (a checkpoint plus the branch it decides),
`envelope` (one fixed row per stage: the thinking level a role that names no
model of its own runs at, its limits, and its budget share), `forEach` and
`reviewFanOut` (bounded fan-out and its deterministic fan-in), `verifyHandoff`,
`reviewLenses`, and the review record's pure functions. It also carries the
shapes the builtins share rather than copy: the `Finding` a document reviewer
reports, the lens finding a code reviewer reports, the `reviews-<d>` record,
and `CompiledStageDocumentSchema` — the compiled stage document `plan-to-ship`
produces and every reader of a compiled plan consumes, so no definition has to
import another.

### `verifyHandoff`

One verifier that runs the repository's own check at a worktree hand-off and
reports `{summary, checkCommand, checkRan, checkPassed, checkTail}` honestly.
It **declares and returns** the handle and crosses no barrier, so a caller can
run the check beside something else and await it later. It verifies and never
fixes: the agent that wrote the change answers the report, and a second
`verifyHandoff` under another key checks what it handed back. `checkRan: false`
is **unverified**, not **broken**. The caller owns the prose, the tools, the
workspace and the agent name; the component owns the output schema, the model,
the limits (`envelope("verify")`, plus the write grant in a worktree), the
`patch` input and the workspace start, and refuses a request that declares any
of them.

### `reviewLenses` and the review record

`reviewLenses` declares one optional read-only lens per id at the subject's one
hand-off, each reporting `LensReportSchema`, settles them, and returns one
`ReviewerInput` per lens — its exact model, its prompt digest, the attempt the
journal says settled it, and its report when it reported. `clusterFindings`
joins one lens's findings at one place; `normalizeCandidates` and
`applyModelMerges` let a model merge across lenses and nothing else;
`implementerView` strips everything but claim, location and evidence and orders
by file and line; `checkResumeReport` requires every shown item answered
exactly once; `withDispositions`, `reviewerEntries` and `reviewCounts` build and
count the `ReviewsRecordSchema` record the builtin `reviewsRecordTask` commits.
All of them are pure functions over barrier values.

## Model roles

An agent task may name an exact `model`, or ask for one by role:

```ts
ctx.agent("review", {
	agent: "lens-reviewer",
	modelRole: { persona: "code-review", tier: "normal", family: "other" },
	// …
});
```

`tier` is `fast | light | normal | frontier`, `effort` is a THINKING LEVEL — the ladder
plus `max`, mapped to pi-subagent's `xhigh` — and not the removed
`cheap | standard | deep` dial, and `family: "other"` is the diversity request a
reviewer makes so it never marks its own homework. `model` and
`modelRole` are mutually exclusive.

The materializer resolves a role to an exact `{ provider, id, thinking }`
**before hashing**, so `AgentTaskRequestSchema`, task identity, and
pi-subagent's contract are unchanged: a role that resolves to the model a
hand-written task named produces the identical task identity. The resolution is
persisted with the task and re-used verbatim on every replay — only
re-authorized — because resolution is host-dependent and re-rolling it would
change identity mid-run; a model that has become unauthorized fails the task by
name rather than rerouting it.

The router itself is a **port**, never a dependency. The host implements
`ModelRoutingPort` (`resolve`, an optional `authorized`, and an optional `id`)
and hands it over Pi's event bus with `registerModelRoutingProvider(pi.events,
port)`; the shipped extension reads it per run with `resolveModelRouting`
(channel `@vegardx/pi-workflow/model-routing-provider/request/v1`). An embedder
passes a provider, `WorkflowServiceOptions.modelRouting: () => port`. Nothing
in this package imports a router, so the tier tables a router owns can change
without touching the runtime. A port with an `id` is recorded in the run record
as `modelRouting.router`, and a routed task's alias, tier and family are
persisted beside it and stamped into review records.

**No port installed is not a default.** A definition that routes declares
`needs.modelRouting: true`, and a host with no router is refused at start with
`<name> resolves models through routing, and this host has none.` A
`modelRole` in a definition that did not declare it fails materialization with
"No model routing is installed; declare an exact model." — the runtime never
guesses a model. `staticModelRouting(table)` from `@vegardx/pi-workflow/runtime`
is the constant-table test double a test or an embedder installs when it wants
routing without a router; every resolution it returns reports `source:
"static"` and says so in `fallbackReason`, because a table that answers every
tier with one model must not be mistaken for a tier walk.

## Support tasks

Trusted packages define typed descriptor helpers with `defineSupportTask` and
pass the matching `helper.registration(execute)` objects to
`createWorkflowService({ supportTasks })`. Workflows declare them with
`ctx.support(key, helper({ parameters, inputs }))`. The runtime resolves each
persisted descriptor against that constructor registry by exact implementation
identity, runs the implementation in the host process without a subagent,
model, VM, or worktree, and commits the output as a workflow-owned artifact.
Every service also registers the one builtin, `pi-workflow/reviews-record`
(`reviewsRecordTask`), which commits the review record it is handed unchanged.
The root exports are `defineSupportTask`, `reviewsRecordTask`,
`REVIEWS_RECORD_SUPPORT_NAME`, `SupportTaskExecutionRecordSchema`, and
`SupportTaskTerminalEvidenceSchema`; the engine pieces
`createWorkflowSupportTaskExecutor`, `supportRegistrationIdentity`, and
`deriveSupportImplementationIdentitySha256` are exported from
`@vegardx/pi-workflow/runtime`; see
[Contracts](docs/contracts.md#support-task-execution).

## Nested workflows

A workflow can run another discovered workflow as a linked child run:

```ts
export default defineWorkflow({
	meta: {
		name: "nest-parent",
		description: "Parent",
		version: 1,
		budget: { cost: 5, childRuntimeMs: 120_000 },
		timeoutMs: 600_000,
	},
	inputSchema: InputSchema,
	outputSchema: OutputSchema,
	run(ctx) {
		const task = ctx.agent("draft", {
			agent: "researcher",
			task: { goal: "Draft the document", context: [], instructions: [] },
			contextMode: "fresh",
			tools: ["read"],
			preloadSkills: [],
			contextScopes: ["project"],
			workspace: { mode: "read-only", cwd: ctx.cwd },
			limits: limits.readOnly,
			outputSchema: DocSchema,
		});
		return ctx.workflow("child", {
			workflow: "echo-child",
			input: { value: ctx.input.value },
			inputs: { doc: task.output },
		});
	},
});
```

The child is resolved by name from the same discovery pass and trust gate as
the parent. Its identity, source digest, schemas, budget, timeout, and
concurrency are captured at declaration together with the authored `input`
and any named artifact `inputs`, and the task is lowered into a
`kind: "workflow"` record. Artifact inputs follow the merged-input rule: each
producer becomes an order dependency, the authored `input` must be an object
without a key equal to an input name, and at launch every verified artifact
value is merged into it as a top-level key (`{ value, doc }` above), validated
against the child's input schema and the 900 KiB bound, and launched as the
child's plain `ctx.input`. Without artifact inputs the authored input is
validated at declaration. Execution launches a separate durable run with its
own journal, lease, artifact store, and subagent owner binding; the parent
reserves the child's declared budget, caps the child's deadline at its own,
records the injected artifact identities in the child's run record, and
imports the child's verified output as a parent-owned artifact before the task
completes. Depth is bounded at 0 through 3, a run may declare at most 64
workflow tasks, and recursion along the ancestor chain is rejected. The root
exports are `NestedWorkflowTaskSpecSchema`,
`NestedWorkflowInputArtifactsSchema`, `NestedWorkflowTerminalEvidenceSchema`,
and `MAX_NESTED_WORKFLOW_DEPTH`; `createWorkflowNestedRunExecutor` and
`deriveNestedWorkflowRunId` are exported from `@vegardx/pi-workflow/runtime`;
see [Contracts](docs/contracts.md#nested-workflow-tasks).

## Retry and resume

An agent request may declare how many fresh pi-subagent attempts the runtime
may make on the same child run after a classified failure:

```ts
const draft = ctx.agent("draft", {
	agent: "researcher",
	task: { goal: "Draft the document", context: [], instructions: [] },
	contextMode: "fresh",
	tools: ["read"],
	preloadSkills: [],
	contextScopes: ["project"],
	workspace: { mode: "read-only", cwd: ctx.cwd },
	limits: { ...limits.readOnly, retries: 3, resumes: 1 },
	outputSchema: DocSchema,
	retry: { attempts: 2, on: ["backoff", "manual"] },
	resume: { attempts: 1 },
});
```

`retry` applies to a `failed` child whose failure is classified `backoff` or
`manual` (`on` defaults to `["backoff"]`); `resume` applies to an `interrupted`
child whose failure is classified `resume`. Each `attempts` value is 1 through
10 and may not exceed the request's own `limits.retries` or `limits.resumes`.
Every attempt is recorded under the same task execution: intent is persisted
before the owner client's `retry` or `resume` call, the receipt after it, and
each attempt's settlement evidence is retained so budget usage sums across
attempts. pi-subagent enforces backoff; the runtime waits until `retryAt`,
bounded by the workflow deadline and stop signal, and declines the attempt when
either arrives first. Failures classified `never` or `reconcile` are never
retried by policy; an operator may still re-execute the task through
`workflow_retry` or, for an interrupted child classified `resume`, re-attempt
it through `workflow_resume`. The root exports are `AgentRetryPolicySchema`
and `AgentResumePolicySchema`; `createWorkflowTaskRetrier`,
`settledAgentUsage`, and `currentSubagentAttemptId` are exported from
`@vegardx/pi-workflow/runtime`; see
[Contracts](docs/contracts.md#retry-and-resume-attempts).

## Worktree tasks and handoffs

An agent request with `workspace: { mode: "worktree", cwd }` runs the child in
a pi-subagent worktree and must declare `limits.workspaceWriteBytes >= 1`. The
workflow-only `handoff` policy (`"required"` by default, or `"optional"`) is
part of task identity and is never sent to pi-subagent:

```ts
const implement = ctx.agent("implement", {
	agent: "implementer",
	task: { goal: "Implement the change", context: [], instructions: [] },
	contextMode: "fresh",
	tools: ["read", "grep", "edit", "write"],
	preloadSkills: [],
	contextScopes: ["project"],
	workspace: { mode: "worktree", cwd: ctx.cwd },
	handoff: "required",
	limits: { ...limits.readOnly, workspaceWriteBytes: 64 * 1024 * 1024 },
	outputSchema: SummarySchema,
});
const handoff = await ctx.handoff(implement); // WorkflowHandoffDescriptor
```

When the child completes, the task finalizer imports its structured output,
then calls pi-subagent's `exportHandoff`, verifies the returned reference
against the settled `{ attemptId, baselineHead, handoffCommit }` identity, its
format, digest, size (at most `MAX_WORKFLOW_HANDOFF_BYTES` = 16 MiB), and the
single-commit `git format-patch` shape, stores the bytes as a
content-addressed `.patch` artifact (`output: "handoff"`), and records
`task-execution-handoff-imported` before it persists release intent. Import
failure leaves the task `cleanup-blocked` at stage `handoff-import` until
reconciliation, except a handoff above the bound: that refusal is permanent,
so the task fails at stage `handoff-import` with "Workflow handoff exceeds the
import bound." and the child is left unreleased for the operator. A completed
child that captured no handoff completes under `"optional"` and fails after
release under `"required"`. The handle's
`handoff` may be named in a later task's `inputs` (the child receives the
descriptor, not patch bytes) or returned as the workflow output;
`WorkflowService.exportHandoff(runId, taskId)` returns the descriptor and the
verified bytes. The workflow never applies, pushes, or merges a handoff; a
task that names one of its handoff inputs as `workspace.startAtInput` runs in a
workspace pi-subagent checked out at that hand-off's commit. The root exports are `WorkflowHandoffDescriptorSchema`,
`HandoffPolicySchema`, `AgentWorkspaceRequestSchema`,
`SubagentHandoffEvidenceSchema`, `MAX_WORKFLOW_HANDOFF_BYTES`,
`WORKFLOW_HANDOFF_FORMAT_SHA256`, and `isHandoffHandle`;
`deriveSubagentSettlementEvidence` and `deriveWorkflowHandoffDescriptor` are
exported from `@vegardx/pi-workflow/runtime`; see
[Contracts](docs/contracts.md#worktree-tasks-and-handoffs).

## Checkpoints

A checkpoint is a human decision the run parks on:

```ts
const plan = ctx.agent("plan", { /* read-only request */ });
const approve = ctx.checkpoint("approve", {
	schema: Type.Object({ proceed: Type.Boolean() }, { additionalProperties: false }),
	prompt: "Approve the plan before the writer runs?",
	headless: "block",
	timeoutMs: 3_600_000,
	inputs: { plan: plan.output },
});
const decision = await ctx.result(approve); // parks here until decided
```

`ctx.checkpoint(key, { schema, prompt, default?, headless, timeoutMs?,
disposition?, after?, inputs?, replay? })` lowers to a `kind: "checkpoint"`
task that holds no concurrency lane and reserves no budget. When a lane has
nothing else to do and a checkpoint awaits a decision, the run moves
`running -> waiting` and the drive parks: `service.wait` returns the
non-terminal `waiting` view at once with `parked: true` and
`pendingCheckpoints`, and `availableActions` includes `decide`.
`service.decide(runId, taskId, { decision, approver, reason? })` validates the
value against the request schema, writes one immutable decision record under
the run's `decisions/` directory (bound to run, task, execution, and the exact
input artifacts the approver saw), stores the value as the task's JSON result
artifact, completes the task with "Checkpoint decided.", and restarts the
drive; a decision is never asked twice for one execution, and a second
decision for the same binding is refused. `timeoutMs` is relative to the
request and capped by the run deadline: an expired `headless: "block"`
checkpoint fails at stage `checkpoint-expired`, an expired
`headless: "use-explicit-default"` checkpoint records its validated `default`,
and `createWorkflowService({ checkpoints: { headless: true } })` decides
`use-explicit-default` checkpoints immediately without parking. A run never
reaches `failed`, `interrupted`, or `cleanup-blocked` with an open checkpoint:
`stop`, the deadline, and every failure path cancel it first
("Workflow run ended before the checkpoint was decided."). A checkpoint can
never be a finalizer. The root exports are `CheckpointTaskSpecSchema`,
`CheckpointTaskRequestSchema`, `CheckpointTerminalEvidenceSchema`,
`WorkflowDecisionRecordSchema`, `WorkflowDecideOptionsSchema`, and
`deriveDecisionRecordSha256`; `createWorkflowCheckpointTaskExecutor`,
`CHECKPOINT_RUN_ENDING_REASON`, `WorkflowDecisionRecordStore`,
`deriveCheckpointEffectSha256`, and `isStaticWorkflowParked` are exported
from `@vegardx/pi-workflow/runtime`; see
[Contracts](docs/contracts.md#checkpoints) and
[Persistence and recovery](docs/persistence.md#decision-records).

## Dynamic workflows

A dynamic workflow is the same `defineWorkflow` source a static definition
would hold, proposed as text instead of discovered from a file, and executed
in a sandboxed process only after a human approved it:

```text
model or embedder            human                             runtime
workflow_propose(source)  →  /workflow approve dynamic:<sha>  →  workflow_run("dynamic:<sha>", input)
service.propose              service.decideSource                service.run / service.validate
```

`service.propose(source, { proposer })` requires Pi project trust, applies
the static import gate (`@vegardx/pi-workflow`, `typebox`, and registered
support module specifiers only) plus two dynamic-only rules (no
`import.meta`; exactly one default export and no named exports), extracts
the manifest (`meta`, `inputSchema`, `outputSchema`) in a manifest-only VM,
and stores the proposal under `<store>/dynamic/<sha256>/` keyed by
the SHA-256 of the source bytes. Proposals are derived data: re-proposing the
same bytes returns the existing proposal. Approval is human-only, through a
Pi command with an explicit `ctx.ui.confirm`, never through a model-callable
tool; `service.decideSource(ref, { decision, approver, reason? })` writes one
immutable definition-level decision record (`source-approval` binding) whose
identity covers the source digest, the manifest, `hostApiSha256` (the VM
host API, the `amaro` 1.2.0 transformer, and every bound), and
`importPolicySha256` (the registered support helpers). A rejection is as
final as an approval; only a changed source (a new digest) can be approved,
and a package upgrade that changes `hostApiSha256` requires a fresh approval
of the same source. `service.run("dynamic:<sha>", input)` copies the source,
manifest, proposal, and approval record into the run's `definition/`
directory before the run record exists, records `definitionKind: "dynamic"`
with `approvalSha256` and `hostApiSha256`, and resumes only from that copy.

Every drive boots a fresh worker (one VM per drive): declarations are
synchronous RPC calls served by the ordinary static-runtime context, barriers
are asynchronous replies, and restart, park at a checkpoint, and invalidation
recovery all re-execute the source from entry in a new VM. The VM patches
`Date`, `Math.random`, and `console`, disables `eval`/`new Function`/wasm,
seals its global, and exposes no `process`, `require`, `fetch`, timers, or
`import()`; these are determinism aids. The security boundary is
the operating-system sandbox around the process (`sandbox-exec` on macOS,
`bwrap` on Linux, which must be installed); without one, dynamic workflows are
refused. A VM failure ends
the run `failed` with an exact reason (for example
"Dynamic workflow VM exceeded its memory limit."); a source that throws
appends "Dynamic workflow source execution failed: <name>: <message>". A
dynamic run is always a root run: it may declare nested static children, but
a dynamic definition is never a nested child, and `service.list()` stays
static-only (`service.proposals()` lists proposals). The root exports are
`DynamicWorkflowProposalRecordSchema`, `DynamicWorkflowProposalViewSchema`,
`SourceApprovalDecisionBindingSchema`, and the intake, approval, reference,
transformer, and watchdog constants (`DYNAMIC_REF_PREFIX`,
`DYNAMIC_REF_PATTERN`, `DYNAMIC_HOST_API_REVISION`, `DYNAMIC_TRANSFORMER`,
`DYNAMIC_TRANSFORMER_VERSION`, `DYNAMIC_BUILTIN_MODULES`,
`DYNAMIC_VM_BOOT_TIMEOUT_MS`, `DYNAMIC_VM_COMPUTE_TIMEOUT_MS`,
`DYNAMIC_VM_MANIFEST_TIMEOUT_MS`, `MAX_DYNAMIC_SOURCE_BYTES`,
`MAX_DYNAMIC_MANIFEST_BYTES`, `MAX_DYNAMIC_PROPOSALS`,
`MAX_DYNAMIC_PROPOSAL_RECORD_BYTES`, `MAX_DYNAMIC_APPROVAL_RENDER_BYTES`);
`createDynamicWorkflowDefinition`, `createDynamicDiscoveredWorkflow`,
`extractDynamicWorkflowManifest`, `deriveDynamicHostApiSha256`,
`deriveDynamicImportPolicySha256`, `deriveDynamicDefinitionIdentitySha256`,
`DynamicWorkflowExecutionError`, and the VM and RPC bounds are exported from
`@vegardx/pi-workflow/runtime`; see
[Contracts](docs/contracts.md#dynamic-workflows),
[Persistence and recovery](docs/persistence.md#dynamic-proposals-and-run-definition-copies),
and [Authority model](docs/authority.md#dynamic-workflow-host-api).

## Invalidation and re-execution

A durably `failed` or `interrupted` run can be re-driven from a chosen task
with `service.invalidate(runId, causeTaskId, reason)`. One `task-invalidated`
event records the cause, its exact transitive dependents, and the epochs
abandoned after the barrier that exposed them; the restarted drive replays the
on-path prefix exactly, re-materializes the invalidated tasks, and executes
each as a new task-execution generation with a fresh preflight, operation ID,
and subagent or child run. Abandoned declarations stay as history and are never
scheduled, a later declaration may readopt an abandoned key with an unchanged
request, result artifacts bind to the execution that produced them, and every
generation's settled usage counts against the budget. The root export is
`MAX_TASK_EXECUTION_GENERATIONS`; `invalidationClosure` is exported from
`@vegardx/pi-workflow/runtime`; the run view
lists every task with its generation and abandoned marker, and there is no Pi
tool for invalidation yet; see
[Contracts](docs/contracts.md#durable-effect-interpretation).

## Development

Until `@vegardx/pi-subagent` is published, development resolves it from the
sibling `../pi-subagent` checkout. CI checks out the exact qualified commit and
builds it before running:

```text
npm run check
```

## License

MIT
