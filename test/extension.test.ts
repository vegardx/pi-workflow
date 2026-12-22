import { randomUUID } from "node:crypto";
import {
	mkdir,
	readdir,
	readFile,
	realpath,
	stat,
	writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	createEventBus,
	type ExtensionAPI,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
	SUBAGENT_RUNTIME_CONTRACT,
	type SubagentService,
} from "@vegardx/pi-subagent";
import { registerSubagentServiceProvider } from "@vegardx/pi-subagent/service-provider";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowRunId, WorkflowTaskId } from "../src/contracts.js";
import { resolveWorkflowNeeds } from "../src/definition.js";
import { registerDynamicSourceAdmissionProvider } from "../src/dynamic/admission-provider.js";
import workflowExtension from "../src/extension.js";
import { registerModelRoutingProvider } from "../src/model-routing-provider.js";
import { workflowStateRoot } from "../src/persistence/state-root.js";
import { discoverWorkflows } from "../src/registry.js";
import { staticModelRouting } from "../src/runtime/model-routing.js";
import type {
	WorkflowRunSummary,
	WorkflowServiceRunView,
} from "../src/service-views.js";
import { WORKFLOW_TOOL_DECLARATIONS } from "../src/tools.js";
import { createParkedRunObserver } from "../src/ui/parked-observer.js";
import { useTempAgentDir } from "./fixtures/agent-dir.js";

type Handler = (...args: unknown[]) => unknown;
type Command = {
	description?: string;
	getArgumentCompletions?: (prefix: string) => unknown;
	handler: (args: string, ctx: unknown) => Promise<void>;
};

/**
 * A shared pi-subagent service that never launches anything: checkpoint-only
 * workflows bind an owner client and then never call it.
 */
function idleSubagentService(): SubagentService {
	const refuse = () =>
		vi.fn(async () => {
			throw new Error("unexpected subagent call");
		});
	const client = Object.fromEntries(
		[
			"preflight",
			"launch",
			"findByOperation",
			"status",
			"listRuns",
			"logs",
			"wait",
			"interrupt",
			"steer",
			"followUp",
			"retry",
			"resume",
			"reconcile",
			"release",
			"abandon",
			"pin",
			"unpin",
			"exportArtifact",
			"exportHandoff",
		].map((method) => [method, refuse()]),
	);
	return {
		forOwner: vi.fn(() => client),
		listRuns: refuse(),
		inspectRun: refuse(),
		runLogs: refuse(),
		subscribe: vi.fn(() => () => {}),
		getLiveState: vi.fn(),
		subscribeLive: vi.fn(() => () => {}),
		prune: refuse(),
		shutdown: vi.fn(async () => {}),
	} as unknown as SubagentService;
}

function capture(options: { subagents?: boolean } = {}) {
	const tools: ToolDefinition[] = [];
	const commands = new Map<string, Command>();
	const shortcuts: string[] = [];
	const handlers = new Map<string, Handler>();
	let events: ExtensionAPI["events"];
	if (options.subagents) {
		events = createEventBus();
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => idleSubagentService(),
		);
	} else {
		events = {
			on: vi.fn(),
			emit: vi.fn(),
		} as unknown as ExtensionAPI["events"];
	}
	const api = {
		events,
		registerTool(tool: ToolDefinition) {
			tools.push(tool);
		},
		registerCommand(name: string, command: Command) {
			commands.set(name, command);
		},
		registerShortcut(shortcut: string) {
			shortcuts.push(shortcut);
		},
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
		},
	} as unknown as ExtensionAPI;
	workflowExtension(api);
	return { api, tools, commands, shortcuts, handlers };
}

const theme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as never;

function rendered(component: { render(width: number): string[] } | undefined) {
	return component?.render(200).map((line) => line.trimEnd());
}

type ToolText = { content: Array<{ type: string; text?: string }> };

/** The single text block a workflow tool returns. */
function toolText(result: unknown): string {
	const [block] = (result as ToolText).content;
	if (block?.type !== "text" || typeof block.text !== "string") {
		throw new Error("workflow tool did not return one text block");
	}
	return block.text;
}

/** The directory the extension registers as its builtin root. */
const builtinRoot = fileURLToPath(new URL("../workflows", import.meta.url));

/**
 * The definitions the package itself ships, discovered through the registry
 * exactly as the extension's service does.
 */
async function builtinSummaryList(): Promise<unknown> {
	const workflows = await discoverWorkflows({
		cwd: await emptyProject(),
		agentDir: path.join(await emptyProject(), "agent"),
		projectTrusted: false,
		registeredRoots: [
			{ path: builtinRoot, scope: "builtin", source: "package" },
		],
	});
	return workflows.workflows.map((entry) => ({
		name: entry.definition.meta.name,
		description: entry.definition.meta.description,
		version: entry.definition.meta.version,
		concurrency: entry.definition.meta.concurrency,
		budget: { ...entry.definition.meta.budget },
		timeoutMs: entry.definition.meta.timeoutMs,
		scope: entry.scope,
		source: entry.source,
		path: entry.path,
		identitySha256: entry.identity.identitySha256,
		needs: resolveWorkflowNeeds(entry.definition.meta),
	}));
}

async function pathExists(target: string): Promise<boolean> {
	try {
		await stat(target);
		return true;
	} catch {
		return false;
	}
}

async function emptyProject(): Promise<string> {
	const cwd = path.resolve(".pi", "test-extension", `empty-${randomUUID()}`);
	await mkdir(cwd, { recursive: true });
	return cwd;
}

/**
 * The extension derives its store root from `getAgentDir()`, so every test
 * that boots it gets a throwaway agent directory; nothing here ever writes to
 * the real one.
 */
let agentDir: string;

beforeEach(async () => {
	agentDir = await useTempAgentDir(
		path.resolve(".pi", "test-extension", `agent-${randomUUID()}`),
	);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("workflow Pi extension", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("registers the tool table, the /workflow command, the alt+w shortcut, and session hooks", async () => {
		const { api, tools, commands, shortcuts, handlers } = capture();
		expect(tools.map((tool) => tool.name)).toEqual(
			WORKFLOW_TOOL_DECLARATIONS.map((tool) => tool.name),
		);
		// Checkpoint decisions and source approvals are human-only commands.
		expect(WORKFLOW_TOOL_DECLARATIONS).toHaveLength(14);
		expect(
			tools.filter((tool) => /decide|approve|reject|proposals/.test(tool.name)),
		).toEqual([]);
		expect(tools.map((tool) => tool.name)).toEqual([
			"workflow_list",
			"workflow_validate",
			"workflow_run",
			"workflow_status",
			"workflow_wait",
			"workflow_stop",
			"workflow_reconcile",
			"workflow_runs",
			"workflow_inspect",
			"workflow_logs",
			"workflow_invalidate",
			"workflow_retry",
			"workflow_resume",
			"workflow_propose",
		]);
		for (const tool of tools) {
			const declaration = WORKFLOW_TOOL_DECLARATIONS.find(
				(candidate) => candidate.name === tool.name,
			);
			expect(tool.parameters).toBe(declaration?.parameters);
			expect(tool.label).toBe(declaration?.label);
			expect(tool.description).toBe(declaration?.description);
			expect(typeof tool.renderCall).toBe("function");
			expect(typeof tool.renderResult).toBe("function");
		}
		expect(
			tools.find((tool) => tool.name === "workflow_list")?.promptSnippet,
		).toBe("List trusted durable workflows");
		expect(
			tools.find((tool) => tool.name === "workflow_run")?.promptSnippet,
		).toBeUndefined();
		expect([...commands.keys()]).toEqual(["workflow"]);
		expect(commands.get("workflow")?.description).toBe(
			"List, run, inspect, and control durable workflows",
		);
		expect(shortcuts).toEqual(["alt+w"]);
		// The prompt events keep the parked-run observer off the screen while
		// Pi or another extension holds a dialog open.
		expect([...handlers.keys()]).toEqual([
			"session_start",
			"ui_prompt_start",
			"ui_prompt_end",
			"session_shutdown",
		]);
		expect(
			tools.find((tool) => tool.name === "workflow_run")?.description,
		).toContain("run ID immediately");
		expect(
			tools.find((tool) => tool.name === "workflow_stop")?.description,
		).toContain("Persist stop intent");
		const reconcile = tools.find((tool) => tool.name === "workflow_reconcile");
		if (!reconcile) throw new Error("workflow_reconcile missing");
		const runId = "workflow_reconcileparams";
		expect(Value.Check(reconcile.parameters, { runId })).toBe(true);
		expect(
			Value.Check(reconcile.parameters, { runId, taskId: "task_abcdef" }),
		).toBe(true);
		expect(Value.Check(reconcile.parameters, { runId, taskId: "bad" })).toBe(
			false,
		);
		expect(Value.Check(reconcile.parameters, { runId, extra: true })).toBe(
			false,
		);
		expect(Value.Check(reconcile.parameters, { taskId: "task_abcdef" })).toBe(
			false,
		);
		await handlers.get("session_shutdown")?.({}, {});
		// W1-PROVIDER: the only bus subscription the extension makes is the
		// service-provider discovery channel, and it is made once, at load,
		// for the whole life of the extension - not per session.
		expect(
			vi
				.mocked(api.events.on)
				.mock.calls.map((call: readonly unknown[]) => call[0]),
		).toEqual(["@vegardx/pi-workflow/service-provider/request/v1"]);
	});

	it("renders one-line calls and collapsed results from the declaration table", () => {
		const { tools } = capture();
		const tool = (name: string) => {
			const found = tools.find((candidate) => candidate.name === name);
			if (!found) throw new Error(`${name} missing`);
			return found;
		};
		expect(
			rendered(
				tool("workflow_wait").renderCall?.(
					{ runId: "workflow_abc123", timeoutMs: 5000 },
					theme,
					{} as never,
				),
			),
		).toEqual(["workflow_wait workflow_abc123 · 5000 ms"]);
		expect(
			rendered(tool("workflow_list").renderCall?.({}, theme, {} as never)),
		).toEqual(["workflow_list"]);
		expect(
			rendered(
				tool("workflow_runs").renderCall?.(
					{ statuses: ["running", "failed"], includeChildren: true },
					theme,
					{} as never,
				),
			),
		).toEqual(["workflow_runs running,failed · children"]);
		const view = { runId: "workflow_abc123", status: "running" };
		expect(
			rendered(
				tool("workflow_status").renderResult?.(
					{
						content: [{ type: "text", text: JSON.stringify(view, null, 2) }],
						details: view,
					},
					{ expanded: false, isPartial: false },
					theme,
					{} as never,
				),
			),
		).toEqual(["", "workflow_abc123 running"]);
		expect(
			rendered(
				tool("workflow_status").renderResult?.(
					{
						content: [{ type: "text", text: "line one\nline two" }],
						details: view,
					},
					{ expanded: true, isPartial: false },
					theme,
					{} as never,
				),
			),
		).toEqual(["", "line one", "line two"]);
		expect(
			rendered(
				tool("workflow_logs").renderResult?.(
					{
						content: [{ type: "text", text: "{}" }],
						details: { runId: "workflow_x", entries: [{}], lastSequence: 7 },
					},
					{ expanded: false, isPartial: false },
					theme,
					{} as never,
				),
			),
		).toEqual(["", "1 entry · seq 7"]);
		expect(
			rendered(
				tool("workflow_list").renderResult?.(
					{
						content: [{ type: "text", text: '{"workflows":[],"problems":[]}' }],
						details: { workflows: [], problems: [] },
					},
					{ expanded: false, isPartial: false },
					theme,
					{} as never,
				),
			),
		).toEqual(["", "0 workflow(s)"]);
	});

	it("wraps rendered tool text with pi-tui only after a TUI session loaded it", async () => {
		const { tools, handlers } = capture();
		const runs = tools.find((tool) => tool.name === "workflow_runs");
		if (!runs) throw new Error("workflow_runs missing");
		const call = () =>
			runs.renderCall?.(
				{ statuses: ["running", "failed"], includeChildren: true },
				theme,
				{} as never,
			);
		// Outside the TUI nothing from pi-tui is loaded: lines pass through.
		expect(call()?.render(12)).toEqual([
			"workflow_runs running,failed · children",
		]);
		const context = {
			cwd: await emptyProject(),
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui: { notify: vi.fn(), setWidget: vi.fn() },
		};
		try {
			await handlers.get("session_start")?.({ reason: "startup" }, context);
			// pi-tui's Text wraps to the viewport width.
			const wrapped = call()?.render(12) ?? [];
			expect(wrapped.length).toBeGreaterThan(1);
			expect(wrapped.every((line) => line.length <= 12)).toBe(true);
			expect(wrapped.join("").replace(/\s+/g, "")).toBe(
				"workflow_runsrunning,failed·children",
			);
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	});

	it("starts the service lazily from tool context and drains on shutdown", async () => {
		const { tools, handlers } = capture();
		const cwd = await emptyProject();
		const context = {
			cwd,
			isProjectTrusted: () => true,
			ui: { notify: vi.fn() },
		};
		const list = tools.find((tool) => tool.name === "workflow_list");
		if (!list) throw new Error("workflow_list missing");
		const listed = await list.execute(
			"call-1",
			{},
			new AbortController().signal,
			undefined,
			context as never,
		);
		// The empty project contributes nothing; the package's own builtin
		// root is what is listed.
		const listing = JSON.parse(toolText(listed)) as {
			workflows: Array<{ scope: string }>;
			problems: unknown[];
		};
		expect(
			listing.workflows.filter((entry) => entry.scope === "builtin"),
		).toEqual(await builtinSummaryList());
		expect(listing.problems).toEqual([]);
		await handlers.get("session_shutdown")?.({}, context);
	});

	// F1: the extension registers the package's own workflows/ directory as a
	// builtin root, so the shipped definitions are listed in an untrusted
	// project, carry scope "builtin" and source "package", and validate.
	it("registers the package builtin workflow root without project trust", async () => {
		const { tools, handlers } = capture();
		const context = {
			cwd: await emptyProject(),
			isProjectTrusted: () => false,
			ui: { notify: vi.fn() },
		};
		const call = async (name: string, params: unknown) => {
			const tool = tools.find((candidate) => candidate.name === name);
			if (!tool) throw new Error(`${name} missing`);
			const result = await tool.execute(
				`call-${name}`,
				params,
				new AbortController().signal,
				undefined,
				context as never,
			);
			return JSON.parse(toolText(result));
		};
		try {
			const listed = (await call("workflow_list", {})) as {
				workflows: Array<Record<string, unknown>>;
				problems: unknown[];
			};
			expect(
				listed.workflows.filter((entry) => entry.scope === "builtin"),
			).toEqual(await builtinSummaryList());
			expect(listed.problems).toEqual([]);
			const planToShip = listed.workflows.find(
				(entry) => entry.name === "plan-to-ship",
			);
			expect(planToShip).toMatchObject({
				name: "plan-to-ship",
				scope: "builtin",
				source: "package",
			});
			expect(path.dirname(String(planToShip?.path))).toBe(
				await realpath(builtinRoot),
			);
			const validated = await call("workflow_validate", {
				ref: "plan-to-ship",
			});
			expect(validated).toMatchObject({
				valid: true,
				workflow: { name: "plan-to-ship", scope: "builtin" },
			});
		} finally {
			await handlers.get("session_shutdown")?.({}, context);
		}
	});

	it("keeps the widget out of non-TUI sessions", async () => {
		const { handlers } = capture();
		const setWidget = vi.fn();
		const context = {
			cwd: await emptyProject(),
			mode: "rpc",
			isProjectTrusted: () => true,
			ui: { notify: vi.fn(), setWidget },
		};
		await handlers.get("session_start")?.({ reason: "startup" }, context);
		expect(setWidget).not.toHaveBeenCalled();
		await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		expect(setWidget).not.toHaveBeenCalled();
	});

	it("registers a hidden widget on an idle TUI session and clears it on shutdown", async () => {
		const { handlers } = capture();
		const setWidget = vi.fn();
		const context = {
			cwd: await emptyProject(),
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui: { notify: vi.fn(), setWidget },
		};
		await handlers.get("session_start")?.({ reason: "startup" }, context);
		expect(setWidget).toHaveBeenCalledTimes(1);
		expect(setWidget).toHaveBeenCalledWith("pi-workflow", undefined, {
			placement: "belowEditor",
		});
		await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		// The controller hides on stop, then the hook clears the key itself.
		expect(setWidget.mock.calls.at(-1)).toEqual(["pi-workflow", undefined]);
		expect(setWidget.mock.calls.length).toBeGreaterThanOrEqual(2);
	});

	// A project file that does not load is reported after the table, never
	// instead of it: the builtins and the project's other definitions still
	// list, and the person is told which file and why.
	it("prints definition problems after the /workflow list table", async () => {
		const { commands } = capture();
		const command = commands.get("workflow");
		if (!command) throw new Error("/workflow missing");
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const notify = vi.fn();
		const cwd = await emptyProject();
		await mkdir(path.join(cwd, "workflows"), { recursive: true });
		await writeFile(
			path.join(cwd, "workflows", "broken.workflow.ts"),
			"export default {\n",
		);
		await command.handler("list", {
			cwd,
			mode: "print",
			hasUI: false,
			isProjectTrusted: () => true,
			ui: { notify },
		});
		const printed = log.mock.calls.map((call) => String(call[0])).join("\n");
		expect(printed).toContain("plan-to-ship");
		expect(printed).toContain("1 definition file(s) could not be loaded:");
		const problem = printed
			.split("\n")
			.find((line) => line.startsWith("  broken.workflow.ts: "));
		expect(problem).toMatch(/^ {2}broken\.workflow\.ts: does not parse: \S/);
		expect(problem).not.toMatch(/[\s(<"'][/~]/);
		expect(problem).not.toMatch(/\bat\s+\S*\s*\(/);
		expect(problem).not.toContain(cwd);
		expect(notify).not.toHaveBeenCalled();
		log.mockRestore();
	});

	it("routes /workflow output through operatorOutput and never rethrows", async () => {
		const { commands, handlers } = capture();
		const command = commands.get("workflow");
		if (!command) throw new Error("/workflow missing");
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const notify = vi.fn();
		const cwd = await emptyProject();
		const print = {
			cwd,
			mode: "print",
			hasUI: false,
			isProjectTrusted: () => true,
			ui: { notify },
		};
		await command.handler("list", print);
		// The project is empty; the package's builtin root is always listed.
		expect(log).toHaveBeenCalledWith(expect.stringContaining("plan-to-ship"));
		expect(log).toHaveBeenCalledWith(expect.stringContaining("builtin"));
		expect(notify).not.toHaveBeenCalled();

		const rpc = { ...print, mode: "rpc" };
		await command.handler("bogus", rpc);
		expect(notify).toHaveBeenLastCalledWith(
			expect.stringMatching(
				/^Unknown workflow command: bogus\. Expected one of list, runs, prune, validate, run, approve, reject, show, status, logs, wait, stop, reconcile, invalidate, retry, resume, decide\.$/,
			),
			"warning",
		);
		await command.handler("stop", rpc);
		expect(notify).toHaveBeenLastCalledWith(
			"Run prefix required for stop.",
			"warning",
		);
		await command.handler("stop workflow_missing", rpc);
		expect(notify).toHaveBeenLastCalledWith(
			"Run not found: workflow_missing",
			"warning",
		);
		await command.handler("run example", rpc);
		expect(notify).toHaveBeenLastCalledWith(
			"Usage: /workflow run <ref> <json-input>",
			"warning",
		);
		await command.handler("validate missing-workflow", rpc);
		expect(notify.mock.calls.at(-1)?.[1]).toBe("error");
		await expect(command.getArgumentCompletions?.("sh")).resolves.toEqual([
			{ value: "show", label: "show" },
		]);
		await expect(command.getArgumentCompletions?.("show ")).resolves.toBeNull();
		await expect(command.getArgumentCompletions?.("approve ")).resolves.toEqual(
			[{ value: "approve dynamic:", label: "dynamic:" }],
		);
		await handlers.get("session_shutdown")?.({ reason: "quit" }, rpc);
	});

	it("refuses decide, approve, and reject without a dialog-capable session", async () => {
		const { commands, handlers } = capture();
		const command = commands.get("workflow");
		if (!command) throw new Error("/workflow missing");
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const notify = vi.fn();
		const confirm = vi.fn(async () => true);
		const cwd = await emptyProject();
		const print = {
			cwd,
			mode: "print",
			hasUI: false,
			isProjectTrusted: () => true,
			ui: { notify, confirm },
		};
		const ref = `dynamic:${"a".repeat(64)}`;
		await command.handler(`approve ${ref}`, print);
		expect(log).toHaveBeenLastCalledWith(
			"Dynamic workflow approval requires an interactive Pi session.",
		);
		await command.handler(`reject ${ref} unsafe`, print);
		expect(log).toHaveBeenLastCalledWith(
			"Dynamic workflow approval requires an interactive Pi session.",
		);
		// Grammar errors come first and name the usage.
		await command.handler("approve nope", print);
		expect(log).toHaveBeenLastCalledWith(
			"Dynamic workflow reference must be dynamic:<64 hex characters>.",
		);
		await command.handler("decide workflow_ab approve {bad", print);
		expect(log).toHaveBeenLastCalledWith(
			"Checkpoint decision is not valid JSON.",
		);
		expect(confirm).not.toHaveBeenCalled();
		expect(notify).not.toHaveBeenCalled();
		await handlers.get("session_shutdown")?.({ reason: "quit" }, print);
	});

	it("records source decisions only after an explicit confirm with the session approver", async () => {
		const { tools, commands, handlers } = capture();
		const command = commands.get("workflow");
		if (!command) throw new Error("/workflow missing");
		const propose = tools.find((tool) => tool.name === "workflow_propose");
		if (!propose) throw new Error("workflow_propose missing");
		const notify = vi.fn();
		const confirm = vi.fn<(title: string, body: string) => Promise<boolean>>();
		const cwd = await emptyProject();
		const context = {
			cwd,
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui: { notify, confirm, setWidget: vi.fn() },
			sessionManager: { getSessionId: () => "session-7" },
		};
		try {
			const source = `import { defineWorkflow } from "@vegardx/pi-workflow";

export default defineWorkflow({
	meta: { name: "ui-approve", description: "Approval fixture", version: 1, budget: { cost: 10, childRuntimeMs: 600000 }, timeoutMs: 600000, concurrency: 1 },
	inputSchema: { type: "object", properties: {}, additionalProperties: false },
	outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false },
	async run(ctx) {
		ctx.phase("answer");
		return { answer: "fixed" };
	},
});
`;
			// Decline inline confirm on propose so the proposal remains undecided for
			// the explicit `/workflow approve` command assertions below.
			confirm.mockResolvedValueOnce(false);
			const proposed = await propose.execute(
				"call-1",
				{ source },
				new AbortController().signal,
				undefined,
				context as never,
			);
			const { ref } = proposed.details as { ref: string };
			expect(ref).toMatch(/^dynamic:[a-f0-9]{64}$/);
			expect(confirm).toHaveBeenCalledTimes(1);
			confirm.mockClear();

			// Cancelled: rendered, asked, nothing recorded.
			confirm.mockResolvedValueOnce(false);
			await command.handler(`approve ${ref}`, context);
			expect(confirm).toHaveBeenCalledTimes(1);
			const [title, body] = confirm.mock.calls[0] ?? [];
			expect(title).toBe(`Approve dynamic workflow ${ref.slice(8, 20)}…?`);
			expect(body).toContain(`Dynamic workflow ${ref}`);
			expect(body).toContain("name: ui-approve v1");
			expect(body).toContain("decision: none (awaiting a human decision)");
			expect(body).toContain("   1 │ import { defineWorkflow }");
			expect(notify).toHaveBeenLastCalledWith("No decision recorded.", "info");
			await expect(
				command.getArgumentCompletions?.("approve dyn"),
			).resolves.toEqual([{ value: `approve ${ref}`, label: ref }]);

			// Confirmed: recorded with the session id, never an argument.
			confirm.mockResolvedValueOnce(true);
			await command.handler(`approve ${ref} sessionId: mallory`, context);
			expect(notify).toHaveBeenLastCalledWith(
				`Approved ${ref}. Run it with workflow_run or /workflow run ${ref}.`,
				"info",
			);
			await expect(
				command.getArgumentCompletions?.("approve dyn"),
			).resolves.toEqual([{ value: "approve dynamic:", label: "dynamic:" }]);
			const inspect = tools.find((tool) => tool.name === "workflow_validate");
			if (!inspect) throw new Error("workflow_validate missing");
			await expect(
				inspect.execute(
					"call-2",
					{ ref, input: {} },
					new AbortController().signal,
					undefined,
					context as never,
				),
			).resolves.toMatchObject({
				details: { workflow: { name: "ui-approve" } },
			});

			// Decided: refused from the view before any confirm.
			await command.handler(`reject ${ref}`, context);
			expect(confirm).toHaveBeenCalledTimes(2);
			expect(notify).toHaveBeenLastCalledWith(
				`reject is unavailable: ${ref} is already approved.`,
				"warning",
			);
			// Unknown digest: the service refusal is surfaced verbatim.
			const missing = `dynamic:${"0".repeat(64)}`;
			await command.handler(`approve ${missing}`, context);
			expect(notify).toHaveBeenLastCalledWith(
				`Dynamic workflow proposal not found: ${missing}`,
				"error",
			);
			expect(confirm).toHaveBeenCalledTimes(2);
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	});

	it("decides a parked checkpoint only after an explicit confirm and records the session approver", async () => {
		const { tools, commands, handlers } = capture({ subagents: true });
		const command = commands.get("workflow");
		if (!command) throw new Error("/workflow missing");
		const tool = (name: string) => {
			const found = tools.find((candidate) => candidate.name === name);
			if (!found) throw new Error(`${name} missing`);
			return found;
		};
		const notify = vi.fn();
		const confirm = vi.fn<(title: string, body: string) => Promise<boolean>>();
		const cwd = await emptyProject();
		await mkdir(path.join(cwd, "workflows"), { recursive: true });
		await writeFile(
			path.join(cwd, "workflows", "ui-decide.workflow.ts"),
			`export default {
  schema: "pi-workflow-definition",
  meta: { name: "ui-decide", description: "Checkpoint workflow", version: 1, budget: { cost: 1000, childRuntimeMs: 3600000 }, timeoutMs: 600000, concurrency: 1 },
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false },
  async run(ctx) {
    ctx.phase("review");
    const approve = ctx.checkpoint("approve", { schema: { type: "object", properties: { proceed: { type: "boolean" } }, required: ["proceed"], additionalProperties: false }, prompt: "Approve the plan?", headless: "block", timeoutMs: 60000 });
    const decision = await ctx.result(approve);
    return { answer: decision.proceed ? "approved" : "declined" };
  }
};
`,
		);
		const context = {
			cwd,
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui: { notify, confirm, setWidget: vi.fn() },
			sessionManager: { getSessionId: () => "session-7" },
		};
		const signal = new AbortController().signal;
		try {
			const started = await tool("workflow_run").execute(
				"call-1",
				{ ref: "ui-decide", input: {} },
				signal,
				undefined,
				context as never,
			);
			const { runId } = started.details as { runId: string };
			const parked = await tool("workflow_wait").execute(
				"call-2",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			expect(parked.details).toMatchObject({ status: "waiting", parked: true });

			// Print mode never records a decision, even for a legal one.
			const print = { ...context, mode: "print", hasUI: false };
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			await command.handler(
				`decide ${runId} approve '{"proceed": true}'`,
				print,
			);
			expect(log).toHaveBeenLastCalledWith(
				"Checkpoint decisions require an interactive Pi session.",
			);
			expect(confirm).not.toHaveBeenCalled();

			// Cancelled: the prompt and the parsed decision were shown; nothing recorded.
			confirm.mockResolvedValueOnce(false);
			await command.handler(
				`decide ${runId.slice(0, 14)} approve '{"proceed": true}' Reviewed the plan`,
				context,
			);
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(confirm.mock.calls[0]).toEqual([
				`decide ${runId.slice(0, 12)}…?`,
				'Checkpoint approve: Approve the plan?\nDecision: {"proceed":true}\nThe decision is recorded once, immutably, and the run continues from it.',
			]);
			expect(notify).not.toHaveBeenCalled();
			const still = await tool("workflow_wait").execute(
				"call-3",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			expect(still.details).toMatchObject({ status: "waiting", parked: true });

			// A missing task and a non-checkpoint refusal are surfaced verbatim.
			await command.handler(`decide ${runId} nope true`, context);
			expect(notify).toHaveBeenLastCalledWith(
				"Task not found: nope",
				"warning",
			);

			// Confirmed: recorded under the session approver, never an argument.
			confirm.mockResolvedValueOnce(true);
			await command.handler(
				`decide ${runId} approve '{"proceed": true}' approver: mallory`,
				context,
			);
			expect(notify.mock.calls.at(-1)?.[0]).toMatch(
				new RegExp(
					`^decide accepted for ${runId}: approve decided; run is (waiting|running|finalizing|completed)\\.$`,
				),
			);
			expect(notify.mock.calls.at(-1)?.[1]).toBe("info");
			const final = await tool("workflow_wait").execute(
				"call-4",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			const view = final.details as {
				status: string;
				output?: unknown;
				tasks?: { key: string; checkpoint?: { decision?: unknown } }[];
			};
			expect(view).toMatchObject({
				status: "completed",
				output: { answer: "approved" },
			});
			expect(
				view.tasks?.find((entry) => entry.key === "approve")?.checkpoint
					?.decision,
			).toMatchObject({
				source: "operator",
				decidedBy: "pi-session",
				reason: "approver: mallory",
				value: { proceed: true },
			});
			// A completed run no longer offers decide.
			await command.handler(`decide ${runId} approve true`, context);
			expect(notify).toHaveBeenLastCalledWith(
				"decide is unavailable while the run is completed.",
				"warning",
			);
			expect(confirm).toHaveBeenCalledTimes(2);
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	});

	it("reads the model router from the bus at every start", async () => {
		const { api, tools, handlers } = capture({ subagents: true });
		const tool = (name: string) => {
			const found = tools.find((candidate) => candidate.name === name);
			if (!found) throw new Error(`${name} missing`);
			return found;
		};
		const signal = new AbortController().signal;
		const cwd = await emptyProject();
		await mkdir(path.join(cwd, "workflows"), { recursive: true });
		await writeFile(
			path.join(cwd, "workflows", "routed.workflow.ts"),
			`export default {
  schema: "pi-workflow-definition",
  meta: { name: "routed", description: "Routed fixture", version: 1, budget: { cost: 10, childRuntimeMs: 1000 }, timeoutMs: 600000, concurrency: 1, needs: { workspace: "read-only", modelRouting: true } },
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false },
  run() { return { answer: "done" }; }
};
`,
		);
		const context = {
			cwd,
			mode: "print",
			hasUI: false,
			isProjectTrusted: () => true,
			ui: { notify: vi.fn(), confirm: vi.fn(), setWidget: vi.fn() },
		};
		try {
			// Nothing registered on the bus: the start is refused by name.
			await expect(
				tool("workflow_run").execute(
					"call-1",
					{ ref: "routed", input: {} },
					signal,
					undefined,
					context as never,
				),
			).rejects.toThrow(
				"routed resolves models through routing, and this host has none.",
			);
			// A router registered later is read at the next start.
			registerModelRoutingProvider(
				api.events,
				staticModelRouting({
					provider: "placeholder",
					id: "same-family",
					thinking: {
						fast: "minimal",
						light: "low",
						normal: "medium",
						frontier: "high",
					},
					defaultThinking: "medium",
				}),
			);
			const started = await tool("workflow_run").execute(
				"call-2",
				{ ref: "routed", input: {} },
				signal,
				undefined,
				context as never,
			);
			const { runId } = started.details as { runId: string };
			const waited = await tool("workflow_wait").execute(
				"call-3",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			expect(waited.details).toMatchObject({ status: "completed" });
			const record = JSON.parse(
				await readFile(
					path.join(
						workflowStateRoot(cwd, agentDir),
						"runs",
						runId,
						"service.json",
					),
					"utf8",
				),
			) as { modelRouting?: { router: string } };
			expect(record.modelRouting).toEqual({ router: "static-table" });
		} finally {
			await handlers.get("session_shutdown")?.({}, context);
		}
	});

	it("keeps state out of the project and keys it by project path", async () => {
		const { tools, handlers } = capture({ subagents: true });
		const tool = (name: string) => {
			const found = tools.find((candidate) => candidate.name === name);
			if (!found) throw new Error(`${name} missing`);
			return found;
		};
		const signal = new AbortController().signal;
		const contexts = [];
		for (const label of ["one", "two"]) {
			const cwd = await emptyProject();
			await mkdir(path.join(cwd, "workflows"), { recursive: true });
			await writeFile(
				path.join(cwd, "workflows", `keyed-${label}.workflow.ts`),
				`export default {
  schema: "pi-workflow-definition",
  meta: { name: "keyed-${label}", description: "Keyed fixture", version: 1, budget: { cost: 10, childRuntimeMs: 1000 }, timeoutMs: 600000, concurrency: 1 },
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false },
  run() { return { answer: "done" }; }
};
`,
			);
			contexts.push({
				cwd,
				label,
				context: {
					cwd,
					mode: "print",
					hasUI: false,
					isProjectTrusted: () => true,
					ui: { notify: vi.fn(), confirm: vi.fn(), setWidget: vi.fn() },
				},
			});
		}
		const [first, second] = contexts;
		if (!first || !second) throw new Error("fixtures missing");
		try {
			const started = await tool("workflow_run").execute(
				"call-1",
				{ ref: "keyed-one", input: {} },
				signal,
				undefined,
				first.context as never,
			);
			const { runId } = started.details as { runId: string };
			await tool("workflow_wait").execute(
				"call-2",
				{ runId },
				signal,
				undefined,
				first.context as never,
			);

			// The run is under the agent dir, keyed by the first project, and
			// nothing at all was written inside the project.
			const storeRoot = workflowStateRoot(first.cwd, agentDir);
			expect(storeRoot).toBe(
				path.join(
					agentDir,
					"workflow",
					`--${path.resolve(first.cwd).slice(1).replaceAll("/", "-")}--`,
				),
			);
			expect(await pathExists(path.join(storeRoot, "runs", runId))).toBe(true);
			expect(await pathExists(path.join(first.cwd, ".pi", "workflow"))).toBe(
				false,
			);
			expect(
				(await readdir(first.cwd)).filter((entry) => entry !== "workflows"),
			).toEqual([]);

			// The key is the project path: the same agent dir, a different cwd,
			// and the run is not there.
			const listedHere = await tool("workflow_runs").execute(
				"call-3",
				{},
				signal,
				undefined,
				first.context as never,
			);
			expect(
				(listedHere.details as { runs: { runId: string }[] }).runs.map(
					(run) => run.runId,
				),
			).toEqual([runId]);
			const listedThere = await tool("workflow_runs").execute(
				"call-4",
				{},
				signal,
				undefined,
				second.context as never,
			);
			expect((listedThere.details as { runs: unknown[] }).runs).toEqual([]);
			expect(workflowStateRoot(second.cwd, agentDir)).not.toBe(storeRoot);
		} finally {
			await handlers.get("session_shutdown")?.(
				{ reason: "quit" },
				second.context,
			);
		}
	});

	it("prunes terminal runs only after a confirm, and never on a dry run", async () => {
		const { tools, commands, handlers } = capture({ subagents: true });
		const command = commands.get("workflow");
		if (!command) throw new Error("/workflow missing");
		const tool = (name: string) => {
			const found = tools.find((candidate) => candidate.name === name);
			if (!found) throw new Error(`${name} missing`);
			return found;
		};
		const notify = vi.fn();
		const confirm = vi.fn<(title: string, body: string) => Promise<boolean>>();
		const cwd = await emptyProject();
		await mkdir(path.join(cwd, "workflows"), { recursive: true });
		await writeFile(
			path.join(cwd, "workflows", "ui-prune.workflow.ts"),
			`export default {
  schema: "pi-workflow-definition",
  meta: { name: "ui-prune", description: "Prune fixture", version: 1, budget: { cost: 10, childRuntimeMs: 1000 }, timeoutMs: 600000, concurrency: 1 },
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false },
  run() {
    return { answer: "done" };
  }
};
`,
		);
		const context = {
			cwd,
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui: { notify, confirm, setWidget: vi.fn() },
		};
		const signal = new AbortController().signal;
		const storeRoot = workflowStateRoot(cwd, agentDir);
		try {
			const started = await tool("workflow_run").execute(
				"call-1",
				{ ref: "ui-prune", input: {} },
				signal,
				undefined,
				context as never,
			);
			const { runId } = started.details as { runId: string };
			await tool("workflow_wait").execute(
				"call-2",
				{ runId },
				signal,
				undefined,
				context as never,
			);

			// The dry run is the default: it lists and asks nothing.
			await command.handler("prune", context);
			expect(confirm).not.toHaveBeenCalled();
			expect(notify.mock.calls.at(-1)?.[0]).toContain(
				"Prune (dry run): 1 terminal run(s) would move to",
			);
			expect(notify.mock.calls.at(-1)?.[1]).toBe("warning");
			expect(await pathExists(path.join(storeRoot, "runs", runId))).toBe(true);

			// An age bound keeps the run that just finished.
			await command.handler("prune --older-than 24h --apply", context);
			expect(confirm).not.toHaveBeenCalled();
			expect(notify.mock.calls.at(-1)?.[0]).toContain(
				"No terminal workflow run older than 1d to prune.",
			);
			expect(await pathExists(path.join(storeRoot, "runs", runId))).toBe(true);

			// A declined confirm moves nothing.
			confirm.mockResolvedValueOnce(false);
			await command.handler("prune --apply", context);
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(confirm.mock.calls[0]?.[0]).toBe(
				"Prune 1 terminal workflow run(s)?",
			);
			expect(confirm.mock.calls[0]?.[1]).toContain("Nothing is deleted");
			expect(notify).toHaveBeenLastCalledWith("Nothing pruned.", "info");
			expect(await pathExists(path.join(storeRoot, "runs", runId))).toBe(true);

			// Confirmed: the run leaves the store for trash and nothing is deleted.
			confirm.mockResolvedValueOnce(true);
			await command.handler("prune --apply", context);
			expect(notify.mock.calls.at(-1)?.[0]).toContain(
				"Pruned 1 terminal run(s) to",
			);
			expect(await pathExists(path.join(storeRoot, "runs", runId))).toBe(false);
			const [batch] = await readdir(path.join(storeRoot, "trash"));
			expect(
				await pathExists(
					path.join(storeRoot, "trash", batch ?? "", runId, "manifest.json"),
				),
			).toBe(true);
			expect(
				await pathExists(
					path.join(
						storeRoot,
						"trash",
						batch ?? "",
						runId,
						"run",
						"events.jsonl",
					),
				),
			).toBe(true);
			expect(
				await pathExists(
					path.join(storeRoot, "trash", batch ?? "", runId, "lease.json"),
				),
			).toBe(true);

			// The listing no longer sees it.
			const listed = await tool("workflow_runs").execute(
				"call-3",
				{},
				signal,
				undefined,
				context as never,
			);
			expect((listed.details as { runs: unknown[] }).runs).toEqual([]);

			// Print mode executes directly: there is nothing left to move.
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			await command.handler("prune --apply", {
				...context,
				mode: "print",
				hasUI: false,
			});
			expect(log).toHaveBeenLastCalledWith(
				expect.stringContaining("No terminal workflow run to prune."),
			);
			expect(confirm).toHaveBeenCalledTimes(2);
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	});
});

// ---------------------------------------------------------------------------
// The parked-run observer
// ---------------------------------------------------------------------------

const PARKED_RUN_ID = "workflow_parked00000000000000000000" as WorkflowRunId;
const PARKED_TASK_ID = "task_parked01" as WorkflowTaskId;

function parkedSummary(
	overrides: Partial<WorkflowRunSummary> = {},
): WorkflowRunSummary {
	return {
		runId: PARKED_RUN_ID,
		definitionName: "ui-decide",
		status: "waiting",
		createdAt: "2026-09-16T12:00:00.000Z",
		updatedAt: "2026-09-16T12:00:01.000Z",
		deadlineAt: "2026-09-16T13:00:00.000Z",
		depth: 0,
		lastSequence: 4,
		taskCounts: {},
		ownership: "owned",
		leasedElsewhere: false,
		availableActions: ["wait", "stop", "decide"],
		requiresAttention: false,
		pendingCheckpointCount: 1,
		...overrides,
	} as unknown as WorkflowRunSummary;
}

function parkedView(executionId = "execution-1"): WorkflowServiceRunView {
	return {
		runId: PARKED_RUN_ID,
		status: "waiting",
		definitionName: "ui-decide",
		createdAt: "2026-09-16T12:00:00.000Z",
		deadlineAt: "2026-09-16T13:00:00.000Z",
		depth: 0,
		tasks: [
			{
				id: PARKED_TASK_ID,
				namespace: ["review"],
				key: "approve",
				kind: "checkpoint",
				checkpoint: {
					prompt: "Approve the plan?",
					schema: { type: "boolean" },
					headless: "block",
				},
			},
		],
		pendingCheckpoints: [
			{
				taskId: PARKED_TASK_ID,
				namespace: ["review"],
				key: "approve",
				executionId,
				requestedAt: "2026-09-16T12:00:01.000Z",
				taskKey: "review/approve",
			},
		],
	} as unknown as WorkflowServiceRunView;
}

/**
 * A service that reports exactly what the observer's predicates read: the
 * `listRuns` page, the artifact-backed `status` view, and the observations
 * `subscribe` delivers.
 */
function observerHarness(
	options: {
		runs?: () => readonly WorkflowRunSummary[];
		view?: () => WorkflowServiceRunView;
	} = {},
) {
	const listeners: ((observation: unknown) => void)[] = [];
	const runs = options.runs ?? (() => [parkedSummary()]);
	const view = options.view ?? (() => parkedView());
	const service = {
		listRuns: vi.fn(async () => ({
			runs: [...runs()],
			total: runs().length,
			issues: [],
			issuesTruncated: 0,
			generatedAt: "2026-09-16T12:00:02.000Z",
		})),
		status: vi.fn(async () => view()),
		decide: vi.fn(async () => view()),
		subscribe: vi.fn((listener: (observation: unknown) => void) => {
			listeners.push(listener);
			return () => {
				listeners.splice(listeners.indexOf(listener), 1);
			};
		}),
	};
	let fire: (() => void) | undefined;
	const notify = vi.fn();
	const context = { hasUI: true, ui: { notify } };
	const collect = vi.fn<
		(
			ctx: unknown,
			task: unknown,
			run: unknown,
			options: unknown,
		) => Promise<undefined>
	>(async () => undefined);
	const observer = createParkedRunObserver({
		service: service as never,
		getContext: () => context as never,
		collect: collect as never,
		setTimer: (callback) => {
			fire = callback;
			return 1;
		},
		clearTimer: () => {
			fire = undefined;
		},
	});
	return {
		service,
		observer,
		collect,
		notify,
		context,
		listeners,
		park(status = "waiting") {
			for (const listener of [...listeners]) {
				listener({ runId: PARKED_RUN_ID, status, sequence: 5 });
			}
		},
		async tick() {
			fire?.();
			await observer.settled();
		},
	};
}

describe("parked run observer", () => {
	it("asks once per execution for an owned run the service offers decide on", async () => {
		const harness = observerHarness();
		harness.observer.start();
		await harness.observer.settled();
		expect(harness.collect).toHaveBeenCalledTimes(1);
		const [ctx, task, run] = harness.collect.mock.calls[0] ?? [];

		expect(ctx).toBe(harness.context);
		expect(task).toMatchObject({
			id: PARKED_TASK_ID,
			key: "approve",
			checkpoint: { prompt: "Approve the plan?" },
		});
		expect(run).toMatchObject({ runId: PARKED_RUN_ID });
		// A dismissal names the fallback and is final for this execution.
		expect(harness.notify).toHaveBeenCalledWith(
			"Checkpoint review/approve still waits. /workflow decide workflow_par… review/approve — or alt+w.",
			"info",
		);
		harness.park();
		await harness.tick();
		expect(harness.collect).toHaveBeenCalledTimes(1);
		harness.observer.stop();
	});

	it("asks again once the run parks on a new execution", async () => {
		let executionId = "execution-1";
		const harness = observerHarness({ view: () => parkedView(executionId) });
		harness.observer.start();
		await harness.observer.settled();
		executionId = "execution-2";
		harness.park();
		await harness.tick();
		expect(harness.collect).toHaveBeenCalledTimes(2);
		harness.observer.stop();
	});

	it("never asks for a run leased elsewhere or one without decide", async () => {
		for (const summary of [
			parkedSummary({ ownership: "leased-elsewhere", leasedElsewhere: true }),
			// A nested child is never offered `decide`.
			parkedSummary({ depth: 1, availableActions: ["wait", "stop"] }),
			parkedSummary({ pendingCheckpointCount: 0 }),
		]) {
			const harness = observerHarness({ runs: () => [summary] });
			harness.observer.start();
			await harness.observer.settled();
			expect(harness.collect).not.toHaveBeenCalled();
			harness.observer.stop();
		}
	});

	it("never asks without a dialog-capable session", async () => {
		const harness = observerHarness();
		harness.context.hasUI = false;
		harness.observer.start();
		await harness.observer.settled();
		expect(harness.collect).not.toHaveBeenCalled();
		expect(harness.service.listRuns).not.toHaveBeenCalled();
		harness.observer.stop();
	});

	it("defers while a foreign prompt is open and asks once it closes", async () => {
		const harness = observerHarness();
		harness.observer.notePromptStart();
		harness.observer.start();
		await harness.observer.settled();
		expect(harness.collect).not.toHaveBeenCalled();
		harness.observer.notePromptEnd();
		await harness.observer.settled();
		expect(harness.collect).toHaveBeenCalledTimes(1);
		harness.observer.stop();
	});

	it("stops when the session that owns the context is replaced", async () => {
		const harness = observerHarness();
		harness.observer.start();
		await harness.observer.settled();
		expect(harness.listeners).toHaveLength(1);
		harness.collect.mockClear();
		// An `ExtensionContext` throws once its session is replaced.
		Object.defineProperty(harness.context, "hasUI", {
			get() {
				throw new Error("session replaced");
			},
		});
		harness.park();
		await harness.tick();
		expect(harness.collect).not.toHaveBeenCalled();
		expect(harness.listeners).toHaveLength(0);
	});

	it("keeps the session alive when the service fails", async () => {
		const harness = observerHarness();
		harness.service.listRuns.mockRejectedValueOnce(new Error("unreadable"));
		harness.observer.start();
		await expect(harness.observer.settled()).resolves.toBeUndefined();
		expect(harness.collect).not.toHaveBeenCalled();
		harness.observer.stop();
	});
});

const PARKING_WORKFLOW = `export default {
  schema: "pi-workflow-definition",
  meta: { name: "ui-decide", description: "Checkpoint workflow", version: 1, budget: { cost: 1000, childRuntimeMs: 3600000 }, timeoutMs: 600000, concurrency: 1 },
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false },
  async run(ctx) {
    ctx.phase("review");
    const approve = ctx.checkpoint("approve", { schema: { type: "object", properties: { proceed: { type: "boolean" } }, required: ["proceed"], additionalProperties: false }, prompt: "Approve the plan?", headless: "block", timeoutMs: 60000 });
    const decision = await ctx.result(approve);
    return { answer: decision.proceed ? "approved" : "declined" };
  }
};
`;

async function parkingProject(): Promise<string> {
	const cwd = path.resolve(".pi", "test-extension", `parked-${randomUUID()}`);
	await mkdir(path.join(cwd, "workflows"), { recursive: true });
	await writeFile(
		path.join(cwd, "workflows", "ui-decide.workflow.ts"),
		PARKING_WORKFLOW,
	);
	return cwd;
}

function sessionUi() {
	return {
		notify: vi.fn(),
		select:
			vi.fn<
				(
					title: string,
					options: string[],
					opts?: { timeout?: number; signal?: AbortSignal },
				) => Promise<string | undefined>
			>(),
		confirm: vi.fn<(title: string, message: string) => Promise<boolean>>(
			async () => true,
		),
		input: vi.fn(async () => undefined),
		editor: vi.fn(async () => undefined),
		setWidget: vi.fn(),
	};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

describe("parked runs prompt the session user end to end", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function toolbox(tools: ToolDefinition[]) {
		return (name: string) => {
			const found = tools.find((candidate) => candidate.name === name);
			if (!found) throw new Error(`${name} missing`);
			return found;
		};
	}

	it("asks the parked checkpoint once and records the session decision", async () => {
		const { tools, handlers } = capture({ subagents: true });
		const tool = toolbox(tools);
		const ui = sessionUi();
		ui.select.mockResolvedValue("true — yes");
		const context = {
			cwd: await parkingProject(),
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui,
		};
		const signal = new AbortController().signal;
		try {
			await handlers.get("session_start")?.({ reason: "startup" }, context);
			const started = await tool("workflow_run").execute(
				"call-1",
				{ ref: "ui-decide", input: {} },
				signal,
				undefined,
				context as never,
			);
			const { runId } = started.details as { runId: string };

			// The park is observed and asked without any operator command.
			await vi.waitFor(() => expect(ui.select).toHaveBeenCalledTimes(1), {
				timeout: 10_000,
			});
			const [title, options, opts] = ui.select.mock.calls[0] ?? [];
			expect(title).toContain("Approve the plan?");
			expect(title).toContain("Checkpoint approve · run ");
			expect(title).toContain("Answer: { proceed: boolean }");
			expect(options).toEqual(["true — yes", "false — no"]);
			// The expiry renders as a live countdown on the dialog.
			expect((opts as { timeout: number }).timeout).toBeGreaterThan(0);
			expect((opts as { signal: AbortSignal }).signal).toBeInstanceOf(
				AbortSignal,
			);
			expect(ui.confirm).toHaveBeenCalledTimes(1);
			expect(ui.confirm.mock.calls[0]?.[0]).toBe("Decide approve?");

			// The answer is the recorded decision and the run continues from it.
			await vi.waitFor(
				async () => {
					const view = await tool("workflow_status").execute(
						"call-2",
						{ runId },
						signal,
						undefined,
						context as never,
					);
					expect(view.details).toMatchObject({ status: "completed" });
				},
				{ timeout: 10_000 },
			);
			const final = await tool("workflow_status").execute(
				"call-3",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			const view = final.details as {
				output?: unknown;
				tasks?: { key: string; checkpoint?: { decision?: unknown } }[];
			};
			expect(view.output).toEqual({ answer: "approved" });
			expect(
				view.tasks?.find((task) => task.key === "approve")?.checkpoint
					?.decision,
			).toMatchObject({
				source: "operator",
				decidedBy: "pi-session",
				value: { proceed: true },
			});
			// One execution, one prompt.
			await settle();
			expect(ui.select).toHaveBeenCalledTimes(1);
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	}, 30_000);

	it("records nothing when the prompt is dismissed and leaves the run parked", async () => {
		const { tools, handlers } = capture({ subagents: true });
		const tool = toolbox(tools);
		const ui = sessionUi();
		ui.select.mockResolvedValue(undefined);
		const context = {
			cwd: await parkingProject(),
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui,
		};
		const signal = new AbortController().signal;
		try {
			await handlers.get("session_start")?.({ reason: "startup" }, context);
			const started = await tool("workflow_run").execute(
				"call-1",
				{ ref: "ui-decide", input: {} },
				signal,
				undefined,
				context as never,
			);
			const { runId } = started.details as { runId: string };
			await vi.waitFor(() => expect(ui.select).toHaveBeenCalledTimes(1), {
				timeout: 10_000,
			});
			expect(ui.confirm).not.toHaveBeenCalled();
			expect(ui.notify).toHaveBeenCalledWith(
				expect.stringContaining("/workflow decide"),
				"info",
			);

			// The run stays parked and the same execution is never asked twice.
			const parked = await tool("workflow_wait").execute(
				"call-2",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			expect(parked.details).toMatchObject({
				status: "waiting",
				parked: true,
			});
			await settle();
			expect(ui.select).toHaveBeenCalledTimes(1);
			const view = await tool("workflow_status").execute(
				"call-3",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			const tasks = (
				view.details as {
					tasks?: { key: string; checkpoint?: { decision?: unknown } }[];
				}
			).tasks;
			expect(
				tasks?.find((task) => task.key === "approve")?.checkpoint?.decision,
			).toBeUndefined();
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	}, 30_000);

	it("answers /workflow decide without JSON through the same form", async () => {
		const { tools, commands, handlers } = capture({ subagents: true });
		const tool = toolbox(tools);
		const command = commands.get("workflow");
		if (!command) throw new Error("/workflow missing");
		const ui = sessionUi();
		ui.select.mockResolvedValue("true — yes");
		// An RPC session has dialogs but no widget and no observer, so the
		// command is the only thing that can ask.
		const context = {
			cwd: await parkingProject(),
			mode: "rpc",
			hasUI: true,
			isProjectTrusted: () => true,
			ui,
		};
		const signal = new AbortController().signal;
		try {
			await handlers.get("session_start")?.({ reason: "startup" }, context);
			const started = await tool("workflow_run").execute(
				"call-1",
				{ ref: "ui-decide", input: {} },
				signal,
				undefined,
				context as never,
			);
			const { runId } = started.details as { runId: string };
			await tool("workflow_wait").execute(
				"call-2",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			expect(ui.select).not.toHaveBeenCalled();

			await command.handler(`decide ${runId.slice(0, 14)} approve`, context);
			expect(ui.select).toHaveBeenCalledTimes(1);
			expect(ui.select.mock.calls[0]?.[0]).toContain("Approve the plan?");
			// The form confirms for itself; the fixed decide confirm is skipped.
			expect(ui.confirm).toHaveBeenCalledTimes(1);
			expect(ui.confirm.mock.calls[0]?.[0]).toBe("Decide approve?");
			expect(ui.notify.mock.calls.at(-1)?.[0]).toMatch(
				new RegExp(`^decide accepted for ${runId}: approve decided; run is `),
			);
			const view = await tool("workflow_status").execute(
				"call-3",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			const tasks = (
				view.details as {
					tasks?: { key: string; checkpoint?: { decision?: unknown } }[];
				}
			).tasks;
			expect(
				tasks?.find((task) => task.key === "approve")?.checkpoint?.decision,
			).toMatchObject({ decidedBy: "pi-session", value: { proceed: true } });
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	}, 30_000);

	it("never prompts in a session without dialogs", async () => {
		const { tools, handlers } = capture({ subagents: true });
		const tool = toolbox(tools);
		const ui = sessionUi();
		const context = {
			cwd: await parkingProject(),
			mode: "print",
			hasUI: false,
			isProjectTrusted: () => true,
			ui,
		};
		const signal = new AbortController().signal;
		try {
			await handlers.get("session_start")?.({ reason: "startup" }, context);
			const started = await tool("workflow_run").execute(
				"call-1",
				{ ref: "ui-decide", input: {} },
				signal,
				undefined,
				context as never,
			);
			const { runId } = started.details as { runId: string };
			const parked = await tool("workflow_wait").execute(
				"call-2",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			expect(parked.details).toMatchObject({
				status: "waiting",
				parked: true,
			});
			await settle();
			expect(ui.select).not.toHaveBeenCalled();
			expect(ui.confirm).not.toHaveBeenCalled();
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	}, 30_000);

	it("defers the dialog while another prompt holds the screen", async () => {
		const { tools, handlers } = capture({ subagents: true });
		const tool = toolbox(tools);
		const ui = sessionUi();
		ui.select.mockResolvedValue("true — yes");
		const context = {
			cwd: await parkingProject(),
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui,
		};
		const signal = new AbortController().signal;
		try {
			await handlers.get("session_start")?.({ reason: "startup" }, context);
			// Pi's own prompt is open: a dialog now would clobber it.
			await handlers.get("ui_prompt_start")?.(
				{ type: "ui_prompt_start", reason: "ui_prompt", kind: "input" },
				context,
			);
			const started = await tool("workflow_run").execute(
				"call-1",
				{ ref: "ui-decide", input: {} },
				signal,
				undefined,
				context as never,
			);
			const { runId } = started.details as { runId: string };
			const parked = await tool("workflow_wait").execute(
				"call-2",
				{ runId },
				signal,
				undefined,
				context as never,
			);
			expect(parked.details).toMatchObject({
				status: "waiting",
				parked: true,
			});
			await settle();
			expect(ui.select).not.toHaveBeenCalled();

			// The foreign prompt closed: the checkpoint is asked next.
			await handlers.get("ui_prompt_end")?.(
				{ type: "ui_prompt_end", reason: "ui_prompt", kind: "input" },
				context,
			);
			await vi.waitFor(() => expect(ui.select).toHaveBeenCalledTimes(1), {
				timeout: 10_000,
			});
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	}, 30_000);

	it("approves a dynamic proposal inline when confirmed on workflow_propose", async () => {
		const { tools, handlers } = capture();
		const propose = tools.find((tool) => tool.name === "workflow_propose");
		const validate = tools.find((tool) => tool.name === "workflow_validate");
		if (!propose || !validate) throw new Error("workflow tools missing");
		const confirm = vi.fn(async () => true);
		const cwd = await emptyProject();
		const context = {
			cwd,
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui: { notify: vi.fn(), confirm, setWidget: vi.fn() },
			sessionManager: { getSessionId: () => "session-inline" },
		};
		try {
			const source = `import { defineWorkflow } from "@vegardx/pi-workflow";

export default defineWorkflow({
	meta: { name: "inline-ok", description: "Inline approval fixture", version: 1, budget: { cost: 5, childRuntimeMs: 600000 }, timeoutMs: 600000, concurrency: 1, needs: { workspace: "read-only" } },
	inputSchema: { type: "object", properties: {}, additionalProperties: false },
	outputSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
	run() { return { ok: true }; },
});
`;
			const result = await propose.execute(
				"call-1",
				{ source },
				new AbortController().signal,
				undefined,
				context as never,
			);
			const view = result.details as {
				ref: string;
				runnable: boolean;
				decision?: { approver: { kind: string; via: string } };
			};
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(view.runnable).toBe(true);
			expect(view.decision?.approver).toMatchObject({
				kind: "human",
				via: "inline-confirm",
			});
			const checked = await validate.execute(
				"call-2",
				{ ref: view.ref, input: {} },
				new AbortController().signal,
				undefined,
				context as never,
			);
			expect((checked.details as { valid: boolean }).valid).toBe(true);
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	});

	it("auto-admits via host admission provider and fails safe to inline confirm on ask-human or error", async () => {
		const { api, tools, handlers } = capture({ subagents: true });
		const events = api.events;
		const propose = tools.find((tool) => tool.name === "workflow_propose");
		if (!propose) throw new Error("workflow_propose missing");
		const confirm = vi.fn(async () => true);
		const cwd = await emptyProject();
		const context = {
			cwd,
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui: { notify: vi.fn(), confirm, setWidget: vi.fn() },
			sessionManager: { getSessionId: () => "session-policy" },
		};
		const makeSource = (
			name: string,
		) => `import { defineWorkflow } from "@vegardx/pi-workflow";

export default defineWorkflow({
	meta: { name: "${name}", description: "Policy fixture", version: 1, budget: { cost: 5, childRuntimeMs: 600000 }, timeoutMs: 600000, concurrency: 1, needs: { workspace: "read-only" } },
	inputSchema: { type: "object", properties: {}, additionalProperties: false },
	outputSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
	run() { return { ok: true }; },
});
`;
		let release: (() => void) | undefined;
		try {
			// 1. Policy approves -> skips confirm dialog and records policy approver.
			release = registerDynamicSourceAdmissionProvider(events, {
				id: "test-policy",
				admit: async () => ({
					decision: "approve",
					via: "test-policy/classifier",
					reason: "low risk",
				}),
			});
			const approved = await propose.execute(
				"call-1",
				{ source: makeSource("policy-approve") },
				new AbortController().signal,
				undefined,
				context as never,
			);
			expect(confirm).not.toHaveBeenCalled();
			expect(approved.details).toMatchObject({
				runnable: true,
				decision: {
					decision: "approved",
					approver: { kind: "policy", via: "test-policy/classifier" },
				},
			});
			release();

			// 2. Policy throws -> fails safe to inline confirm dialog.
			release = registerDynamicSourceAdmissionProvider(events, {
				id: "broken-policy",
				admit: async () => {
					throw new Error("classifier down");
				},
			});
			const fallback = await propose.execute(
				"call-2",
				{ source: makeSource("policy-fallback") },
				new AbortController().signal,
				undefined,
				context as never,
			);
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(fallback.details).toMatchObject({
				runnable: true,
				decision: {
					decision: "approved",
					approver: { kind: "human", via: "inline-confirm" },
				},
			});
		} finally {
			release?.();
			await handlers.get("session_shutdown")?.({ reason: "quit" }, context);
		}
	});
});
