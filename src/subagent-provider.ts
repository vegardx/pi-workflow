import {
	type EventBus,
	type ExtensionContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import {
	createSubagentRuntimeContract,
	readSubagentSettings,
	type SubagentClient,
	type SubagentRuntimeContract,
	type SubagentService,
} from "@vegardx/pi-subagent";
import {
	acquireSubagentService,
	SubagentServiceProviderError,
} from "@vegardx/pi-subagent/service-provider";
import { Value } from "typebox/value";
import {
	isCompatibleSubagentContract,
	type WorkflowRunId,
	WorkflowRunIdSchema,
} from "./contracts.js";
import { withSanitizedCause } from "./sanitized-cause.js";

type CompleteMethodList<T, TMethods extends readonly (keyof T)[]> =
	Exclude<keyof T, TMethods[number]> extends never ? TMethods : never;

const SERVICE_METHOD_NAMES = [
	"forOwner",
	"listRuns",
	"inspectRun",
	"runLogs",
	"subscribe",
	"getLiveState",
	"subscribeLive",
	"prune",
	"shutdown",
] as const satisfies readonly (keyof SubagentService)[];
const SERVICE_METHODS: CompleteMethodList<
	SubagentService,
	typeof SERVICE_METHOD_NAMES
> = SERVICE_METHOD_NAMES;

const CLIENT_METHOD_NAMES = [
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
] as const satisfies readonly (keyof SubagentClient)[];
const CLIENT_METHODS: CompleteMethodList<
	SubagentClient,
	typeof CLIENT_METHOD_NAMES
> = CLIENT_METHOD_NAMES;

function hasMethods<T extends object>(
	value: unknown,
	methods: readonly (keyof T)[],
): value is T {
	if (typeof value !== "object" || value === null) return false;
	try {
		return methods.every(
			(method) => typeof value[method as keyof object] === "function",
		);
	} catch {
		return false;
	}
}

function restrictClient(client: SubagentClient): SubagentClient {
	return Object.freeze({
		preflight: client.preflight.bind(client),
		launch: client.launch.bind(client),
		findByOperation: client.findByOperation.bind(client),
		status: client.status.bind(client),
		listRuns: client.listRuns.bind(client),
		logs: client.logs.bind(client),
		wait: client.wait.bind(client),
		interrupt: client.interrupt.bind(client),
		steer: client.steer.bind(client),
		followUp: client.followUp.bind(client),
		retry: client.retry.bind(client),
		resume: client.resume.bind(client),
		reconcile: client.reconcile.bind(client),
		release: client.release.bind(client),
		abandon: client.abandon.bind(client),
		pin: client.pin.bind(client),
		unpin: client.unpin.bind(client),
		exportArtifact: client.exportArtifact.bind(client),
		exportHandoff: client.exportHandoff.bind(client),
	});
}

export type WorkflowSubagentProviderErrorCode =
	| "missing"
	| "duplicate"
	| "incompatible"
	| "validation"
	| "acquisition"
	| "replaced";

export class WorkflowSubagentProviderError extends Error {
	constructor(
		readonly code: WorkflowSubagentProviderErrorCode,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "WorkflowSubagentProviderError";
	}
}

/**
 * The fixed prefix every acquisition failure keeps. pi-subagent builds its
 * errors from literals, so when one of them is the cause its own message is
 * appended here: this wrapper alone says only that something failed, which is
 * the whole reason an obsolete record in the shared store once read as a
 * missing runtime.
 */
export const SUBAGENT_ACQUISITION_FAILURE_MESSAGE =
	"Failed to acquire the shared pi-subagent service.";

/** The fixed prefix every owner-binding failure keeps. */
export const SUBAGENT_BINDING_FAILURE_MESSAGE =
	"Failed to bind the subagent client to the workflow run.";

/**
 * The settings file names a host path, so its own message never crosses the
 * seam; pi-subagent refuses to load on the same file and names the path there.
 */
export const SUBAGENT_SETTINGS_FAILURE_MESSAGE =
	"The pi-subagent host settings could not be read.";

export interface WorkflowSubagentBinding {
	readonly workflowRunId: WorkflowRunId;
	readonly ownerId: string;
	readonly client: SubagentClient;
	/**
	 * The host's concurrent VM slots, shared by every seat and every run on
	 * this host (pi-subagent's `capacity.maxSlots`). A run's concurrency is
	 * clamped to it at creation.
	 */
	readonly maxSlots: number;
}

export interface WorkflowSubagentProvider {
	bind(workflowRunId: WorkflowRunId): Promise<WorkflowSubagentBinding>;
}

function ownerId(workflowRunId: WorkflowRunId): string {
	return `pi-workflow:${workflowRunId}`;
}

/**
 * pi-subagent publishes `capacity.maxSlots` only on its provider record, which
 * `acquireSubagentService` does not return, so the contract is rebuilt here
 * with pi-subagent's own reader from the same settings file the runtime read
 * at load.
 */
function hostSubagentContract(agentDir: string): SubagentRuntimeContract {
	try {
		return createSubagentRuntimeContract(readSubagentSettings(agentDir));
	} catch (error) {
		throw new WorkflowSubagentProviderError(
			"incompatible",
			SUBAGENT_SETTINGS_FAILURE_MESSAGE,
			{ cause: error },
		);
	}
}

export function createWorkflowSubagentProvider(
	events: EventBus,
	context: ExtensionContext,
	agentDir: string = getAgentDir(),
): WorkflowSubagentProvider {
	let pinnedService: SubagentService | undefined;
	let tail = Promise.resolve();

	async function bindCurrent(
		workflowRunId: WorkflowRunId,
	): Promise<WorkflowSubagentBinding> {
		if (!Value.Check(WorkflowRunIdSchema, workflowRunId)) {
			throw new WorkflowSubagentProviderError(
				"validation",
				"Invalid workflow run identity for subagent owner binding.",
			);
		}
		const contract = hostSubagentContract(agentDir);
		if (!isCompatibleSubagentContract(contract)) {
			throw new WorkflowSubagentProviderError(
				"incompatible",
				"The installed pi-subagent runtime contract is incompatible.",
			);
		}

		let service: SubagentService;
		try {
			service = await acquireSubagentService(events, context);
		} catch (error) {
			if (error instanceof SubagentServiceProviderError) {
				throw new WorkflowSubagentProviderError(error.code, error.message, {
					cause: error,
				});
			}
			throw new WorkflowSubagentProviderError(
				"acquisition",
				withSanitizedCause(SUBAGENT_ACQUISITION_FAILURE_MESSAGE, error),
				{ cause: error },
			);
		}
		if (!hasMethods<SubagentService>(service, SERVICE_METHODS)) {
			throw new WorkflowSubagentProviderError(
				"incompatible",
				"The pi-subagent provider returned an invalid service.",
			);
		}
		if (pinnedService && service !== pinnedService) {
			throw new WorkflowSubagentProviderError(
				"replaced",
				"The shared pi-subagent service changed during this workflow runtime.",
			);
		}
		pinnedService = service;

		const registration = Object.freeze({
			id: ownerId(workflowRunId),
			workflowRunId,
		});
		let client: SubagentClient;
		try {
			client = service.forOwner(registration);
		} catch (error) {
			throw new WorkflowSubagentProviderError(
				"acquisition",
				withSanitizedCause(SUBAGENT_BINDING_FAILURE_MESSAGE, error),
				{ cause: error },
			);
		}
		if (!hasMethods<SubagentClient>(client, CLIENT_METHODS)) {
			throw new WorkflowSubagentProviderError(
				"incompatible",
				"The pi-subagent service returned an invalid owner client.",
			);
		}
		let restrictedClient: SubagentClient;
		try {
			restrictedClient = restrictClient(client);
		} catch (error) {
			throw new WorkflowSubagentProviderError(
				"incompatible",
				"The pi-subagent owner client could not be capability-restricted.",
				{ cause: error },
			);
		}
		return Object.freeze({
			workflowRunId,
			ownerId: registration.id,
			client: restrictedClient,
			maxSlots: contract.capacity.maxSlots,
		});
	}

	return Object.freeze({
		bind(workflowRunId: WorkflowRunId) {
			const result = tail.then(() => bindCurrent(workflowRunId));
			tail = result.then(
				() => undefined,
				() => undefined,
			);
			return result;
		},
	});
}
