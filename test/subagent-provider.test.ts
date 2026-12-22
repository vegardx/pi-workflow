import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	createEventBus,
	type EventBus,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	DEFAULT_MAX_SLOTS,
	SUBAGENT_RUNTIME_CONTRACT,
	type SubagentClient,
	type SubagentService,
} from "@vegardx/pi-subagent";
import { registerSubagentServiceProvider } from "@vegardx/pi-subagent/service-provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createWorkflowSubagentProvider,
	SUBAGENT_ACQUISITION_FAILURE_MESSAGE,
	SUBAGENT_BINDING_FAILURE_MESSAGE,
	SUBAGENT_SETTINGS_FAILURE_MESSAGE,
} from "../src/subagent-provider.js";
import { useTempAgentDir } from "./fixtures/agent-dir.js";

// Every provider here reads pi-subagent's host settings from the agent
// directory; point it at a throwaway one rather than the developer's own.
beforeEach(async () => {
	await useTempAgentDir(
		path.resolve(".pi", "test-subagent-provider", randomUUID()),
	);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

/** An agent directory whose pi-subagent settings file holds `content`. */
async function agentDirWithSettings(content: string): Promise<string> {
	const agentDir = path.resolve(".pi", "test-subagent-provider", randomUUID());
	await mkdir(path.join(agentDir, "subagents"), { recursive: true });
	await writeFile(path.join(agentDir, "subagents", "settings.json"), content);
	return agentDir;
}

/** pi-subagent's store refusal, verbatim: a fixed message with no host path. */
const REVISION_REFUSAL =
	"run record uses contract revision 6; expected 7. Discard incompatible persisted state before continuing.";

function fixedMessageError(name: string, message: string): Error {
	const error = new Error(message);
	error.name = name;
	return error;
}

const context = {} as ExtensionContext;

function client(): SubagentClient {
	return {
		preflight: vi.fn(),
		launch: vi.fn(),
		findByOperation: vi.fn(),
		status: vi.fn(),
		listRuns: vi.fn(),
		logs: vi.fn(),
		wait: vi.fn(),
		interrupt: vi.fn(),
		steer: vi.fn(),
		followUp: vi.fn(),
		retry: vi.fn(),
		resume: vi.fn(),
		reconcile: vi.fn(),
		release: vi.fn(),
		abandon: vi.fn(),
		pin: vi.fn(),
		unpin: vi.fn(),
		exportArtifact: vi.fn(),
		exportHandoff: vi.fn(),
	} as unknown as SubagentClient;
}

function service(ownerClient = client()): SubagentService {
	return {
		forOwner: vi.fn(() => ownerClient),
		listRuns: vi.fn(),
		inspectRun: vi.fn(),
		runLogs: vi.fn(),
		subscribe: vi.fn(() => () => {}),
		getLiveState: vi.fn(),
		subscribeLive: vi.fn(() => () => {}),
		prune: vi.fn(),
		shutdown: vi.fn(),
	} as unknown as SubagentService;
}

function incompatibleEvents(): EventBus {
	return {
		on() {
			return () => {};
		},
		emit(_channel, value) {
			const request = value as { respond(provider: unknown): void };
			request.respond({
				contract: {
					...SUBAGENT_RUNTIME_CONTRACT,
					features: {
						...SUBAGENT_RUNTIME_CONTRACT.features,
						structuredOutput: false,
					},
				},
				acquire: async () => service(),
			});
		},
	};
}

describe("workflow subagent provider", () => {
	it("lazily acquires the exact shared service and binds run ownership", async () => {
		const events = createEventBus();
		const shared = service();
		const acquire = vi.fn(async () => shared);
		registerSubagentServiceProvider(events, SUBAGENT_RUNTIME_CONTRACT, acquire);
		const provider = createWorkflowSubagentProvider(events, context);

		expect(acquire).not.toHaveBeenCalled();
		const first = await provider.bind("workflow_first");
		const second = await provider.bind("workflow_second");

		expect(acquire).toHaveBeenCalledTimes(2);
		expect(shared.forOwner).toHaveBeenNthCalledWith(1, {
			id: "pi-workflow:workflow_first",
			workflowRunId: "workflow_first",
		});
		expect(shared.forOwner).toHaveBeenNthCalledWith(2, {
			id: "pi-workflow:workflow_second",
			workflowRunId: "workflow_second",
		});
		expect(first.ownerId).toBe("pi-workflow:workflow_first");
		expect(second.client).not.toBe(first.client);
		expect("service" in first).toBe(false);
		expect("shutdown" in first).toBe(false);
		expect("shutdown" in first.client).toBe(false);
		expect(shared.shutdown).not.toHaveBeenCalled();
	});

	it("fails before owner binding when the provider is missing", async () => {
		const provider = createWorkflowSubagentProvider(createEventBus(), context);
		await expect(provider.bind("workflow_missing")).rejects.toMatchObject({
			code: "missing",
		});
	});

	it("rejects duplicate and incompatible providers", async () => {
		const duplicateEvents = createEventBus();
		registerSubagentServiceProvider(
			duplicateEvents,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => service(),
		);
		registerSubagentServiceProvider(
			duplicateEvents,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => service(),
		);
		await expect(
			createWorkflowSubagentProvider(duplicateEvents, context).bind(
				"workflow_duplicate",
			),
		).rejects.toMatchObject({ code: "duplicate" });
		await expect(
			createWorkflowSubagentProvider(incompatibleEvents(), context).bind(
				"workflow_incompatible",
			),
		).rejects.toMatchObject({ code: "incompatible" });
	});

	it("removes undeclared authority from an overpowered owner client", async () => {
		const events = createEventBus();
		const shutdown = vi.fn();
		const overpowered = Object.assign(client(), { shutdown });
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => service(overpowered),
		);
		const binding = await createWorkflowSubagentProvider(events, context).bind(
			"workflow_restricted",
		);
		expect("shutdown" in binding.client).toBe(false);
		expect(shutdown).not.toHaveBeenCalled();
	});

	it("requires and exposes the handoff export capability", async () => {
		const revisionFiveEvents = createEventBus();
		const revisionFive = client() as unknown as Record<string, unknown>;
		delete revisionFive.exportHandoff;
		registerSubagentServiceProvider(
			revisionFiveEvents,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => service(revisionFive as unknown as SubagentClient),
		);
		await expect(
			createWorkflowSubagentProvider(revisionFiveEvents, context).bind(
				"workflow_nohandoff",
			),
		).rejects.toMatchObject({
			code: "incompatible",
			message: "The pi-subagent service returned an invalid owner client.",
		});

		const events = createEventBus();
		const owner = client();
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => service(owner),
		);
		const binding = await createWorkflowSubagentProvider(events, context).bind(
			"workflow_handoff",
		);
		expect(typeof binding.client.exportHandoff).toBe("function");
		await binding.client.exportHandoff("run_child", { maxBytes: 1 });
		expect(owner.exportHandoff).toHaveBeenCalledWith("run_child", {
			maxBytes: 1,
		});
	});

	it("rejects malformed services and owner clients", async () => {
		const badServiceEvents = createEventBus();
		registerSubagentServiceProvider(
			badServiceEvents,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => ({ forOwner: vi.fn() }) as unknown as SubagentService,
		);
		await expect(
			createWorkflowSubagentProvider(badServiceEvents, context).bind(
				"workflow_badservice",
			),
		).rejects.toMatchObject({ code: "incompatible" });

		const badClientEvents = createEventBus();
		registerSubagentServiceProvider(
			badClientEvents,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => service({ preflight: vi.fn() } as unknown as SubagentClient),
		);
		await expect(
			createWorkflowSubagentProvider(badClientEvents, context).bind(
				"workflow_badclient",
			),
		).rejects.toMatchObject({ code: "incompatible" });
	});

	it("rejects provider removal while acquisition is pending", async () => {
		const events = createEventBus();
		let resolveService: ((value: SubagentService) => void) | undefined;
		let started: (() => void) | undefined;
		const acquisitionStarted = new Promise<void>((resolve) => {
			started = resolve;
		});
		const pending = new Promise<SubagentService>((resolve) => {
			resolveService = resolve;
		});
		const unregister = registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => {
				started?.();
				return pending;
			},
		);
		const provider = createWorkflowSubagentProvider(events, context);
		const binding = provider.bind("workflow_pending");
		await acquisitionStarted;
		unregister();
		resolveService?.(service());
		await expect(binding).rejects.toMatchObject({ code: "missing" });
	});

	it("detects provider removal and compatible service replacement", async () => {
		const events = createEventBus();
		const firstService = service();
		const unregister = registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => firstService,
		);
		const provider = createWorkflowSubagentProvider(events, context);
		await provider.bind("workflow_initial");
		unregister();

		await expect(provider.bind("workflow_removed")).rejects.toMatchObject({
			code: "missing",
		});

		const secondService = service();
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => secondService,
		);
		await expect(provider.bind("workflow_replaced")).rejects.toMatchObject({
			code: "replaced",
		});
		expect(secondService.forOwner).not.toHaveBeenCalled();
	});

	it("classifies provider and owner-binding acquisition failures", async () => {
		const providerEvents = createEventBus();
		registerSubagentServiceProvider(
			providerEvents,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => {
				throw new Error("provider failed");
			},
		);
		await expect(
			createWorkflowSubagentProvider(providerEvents, context).bind(
				"workflow_providerfailure",
			),
		).rejects.toMatchObject({ code: "acquisition" });

		const ownerEvents = createEventBus();
		const shared = service();
		vi.mocked(shared.forOwner).mockImplementation(() => {
			throw new Error("owner failed");
		});
		registerSubagentServiceProvider(
			ownerEvents,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => shared,
		);
		await expect(
			createWorkflowSubagentProvider(ownerEvents, context).bind(
				"workflow_ownerfailure",
			),
		).rejects.toMatchObject({ code: "acquisition" });
	});

	it("carries a pi-subagent fixed message into the acquisition failure", async () => {
		const events = createEventBus();
		const refusal = fixedMessageError(
			"IncompatibleContractRevisionError",
			REVISION_REFUSAL,
		);
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => {
				throw refusal;
			},
		);

		const error = await createWorkflowSubagentProvider(events, context)
			.bind("workflow_staterevision")
			.catch((value: unknown) => value);

		expect(error).toMatchObject({ code: "acquisition" });
		expect((error as Error).message).toBe(
			`Failed to acquire the shared pi-subagent service: ${REVISION_REFUSAL}`,
		);
		expect((error as Error).cause).toBe(refusal);
	});

	it("carries a fixed message into the owner-binding failure", async () => {
		const events = createEventBus();
		const shared = service();
		const refusal = fixedMessageError(
			"RunLeaseFencedError",
			"run lease fenced: run_owner",
		);
		vi.mocked(shared.forOwner).mockImplementation(() => {
			throw refusal;
		});
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => shared,
		);

		const error = await createWorkflowSubagentProvider(events, context)
			.bind("workflow_ownerfenced")
			.catch((value: unknown) => value);

		expect((error as Error).message).toBe(
			`Failed to bind the subagent client to the workflow run: run lease fenced: run_owner`,
		);
	});

	it("keeps the fixed message when the cause is not a fixed one", async () => {
		const events = createEventBus();
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => {
				throw new Error("ENOENT: /Users/someone/.config/pi/agent/subagents");
			},
		);

		const error = await createWorkflowSubagentProvider(events, context)
			.bind("workflow_opaquefailure")
			.catch((value: unknown) => value);

		expect((error as Error).message).toBe(SUBAGENT_ACQUISITION_FAILURE_MESSAGE);
		expect(SUBAGENT_BINDING_FAILURE_MESSAGE).toBe(
			"Failed to bind the subagent client to the workflow run.",
		);
	});

	it("rejects invalid run identities before provider acquisition", async () => {
		const events = createEventBus();
		const acquire = vi.fn(async () => service());
		registerSubagentServiceProvider(events, SUBAGENT_RUNTIME_CONTRACT, acquire);
		const provider = createWorkflowSubagentProvider(events, context);

		await expect(provider.bind("invalid" as never)).rejects.toMatchObject({
			code: "validation",
		});
		expect(acquire).not.toHaveBeenCalled();
	});

	it("reports the host's VM slots from pi-subagent's settings", async () => {
		const events = createEventBus();
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => service(),
		);
		const agentDir = await agentDirWithSettings('{ "maxSlots": 3 }');

		const binding = await createWorkflowSubagentProvider(
			events,
			context,
			agentDir,
		).bind("workflow_slots");
		expect(binding.maxSlots).toBe(3);
	});

	it("reports pi-subagent's default slots when the host sets none", async () => {
		const events = createEventBus();
		registerSubagentServiceProvider(
			events,
			SUBAGENT_RUNTIME_CONTRACT,
			async () => service(),
		);

		const binding = await createWorkflowSubagentProvider(events, context).bind(
			"workflow_defaultslots",
		);
		expect(binding.maxSlots).toBe(DEFAULT_MAX_SLOTS);
	});

	it("refuses to bind when the host's settings are invalid, without naming the path", async () => {
		const events = createEventBus();
		const acquire = vi.fn(async () => service());
		registerSubagentServiceProvider(events, SUBAGENT_RUNTIME_CONTRACT, acquire);
		const agentDir = await agentDirWithSettings('{ "maxSlots": 64 }');

		const error = await createWorkflowSubagentProvider(
			events,
			context,
			agentDir,
		)
			.bind("workflow_badsettings")
			.then(
				() => undefined,
				(failure: unknown) => failure,
			);
		expect(error).toMatchObject({
			code: "incompatible",
			message: SUBAGENT_SETTINGS_FAILURE_MESSAGE,
		});
		expect(acquire).not.toHaveBeenCalled();
	});

	it("serializes concurrent initial bindings onto one pinned service", async () => {
		const events = createEventBus();
		const shared = service();
		const acquire = vi.fn(async () => shared);
		registerSubagentServiceProvider(events, SUBAGENT_RUNTIME_CONTRACT, acquire);
		const provider = createWorkflowSubagentProvider(events, context);

		const [first, second] = await Promise.all([
			provider.bind("workflow_concurrentone"),
			provider.bind("workflow_concurrenttwo"),
		]);
		expect(first.client).not.toBe(second.client);
		expect(acquire).toHaveBeenCalledTimes(2);
	});
});
