import type { EventBus } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";
import type { DynamicWorkflowProposalViewSchema } from "../service-views.js";

type DynamicWorkflowProposalView = Static<
	typeof DynamicWorkflowProposalViewSchema
>;

/**
 * The dynamic-source admission provider: how a host hands this runtime a
 * mode-aware / decision-model policy over Pi's event bus so safe dynamic
 * workflows can be admitted without requiring a manual confirmation, while
 * everything else falls back to the inline human confirm dialog.
 *
 * Mirrors `model-routing-provider.ts`: one request channel, a synchronous
 * emit-and-collect handshake, zero answers = no provider (fall back to human
 * confirm), more than one = host misconfiguration.
 */
export const DYNAMIC_SOURCE_ADMISSION_REQUEST_CHANNEL =
	"@vegardx/pi-workflow/dynamic-source-admission/request/v1";

export const DYNAMIC_SOURCE_ADMISSION_REQUEST_SCHEMA =
	"pi-workflow-dynamic-source-admission-request-v1";

export interface DynamicSourceAdmissionRequest {
	readonly proposal: DynamicWorkflowProposalView;
	readonly source: string;
}

export type DynamicSourceAdmissionDecision =
	| {
			readonly decision: "approve";
			readonly via: string;
			readonly reason?: string;
	  }
	| {
			readonly decision: "ask-human";
			readonly reason?: string;
	  }
	| {
			readonly decision: "reject";
			readonly via: string;
			readonly reason?: string;
	  };

export interface DynamicSourceAdmissionPort {
	readonly id: string;
	admit(
		request: DynamicSourceAdmissionRequest,
	): Promise<DynamicSourceAdmissionDecision> | DynamicSourceAdmissionDecision;
}

type DynamicSourceAdmissionBusRequest = {
	schema: typeof DYNAMIC_SOURCE_ADMISSION_REQUEST_SCHEMA;
	respond(port: DynamicSourceAdmissionPort | undefined): void;
};

export class DynamicSourceAdmissionProviderError extends Error {
	constructor(
		readonly code: "duplicate" | "invalid",
		message: string,
	) {
		super(message);
		this.name = "DynamicSourceAdmissionProviderError";
	}
}

function isAdmissionBusRequest(
	value: unknown,
): value is DynamicSourceAdmissionBusRequest {
	if (typeof value !== "object" || value === null) return false;
	const request = value as Partial<DynamicSourceAdmissionBusRequest>;
	return (
		request.schema === DYNAMIC_SOURCE_ADMISSION_REQUEST_SCHEMA &&
		typeof request.respond === "function"
	);
}

function isAdmissionPort(value: unknown): value is DynamicSourceAdmissionPort {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Partial<DynamicSourceAdmissionPort>;
	return (
		typeof candidate.id === "string" &&
		candidate.id.trim().length > 0 &&
		candidate.id.length <= 128 &&
		typeof candidate.admit === "function"
	);
}

/** Validate a decision returned by a host admission provider. */
export function isDynamicSourceAdmissionDecision(
	value: unknown,
): value is DynamicSourceAdmissionDecision {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	if (record.reason !== undefined && typeof record.reason !== "string") {
		return false;
	}
	if (record.decision === "ask-human") return true;
	if (record.decision === "approve" || record.decision === "reject") {
		return (
			typeof record.via === "string" &&
			record.via.trim().length > 0 &&
			record.via.length <= 128
		);
	}
	return false;
}

function collect(
	events: EventBus,
): Array<DynamicSourceAdmissionPort | undefined> {
	const answers: Array<DynamicSourceAdmissionPort | undefined> = [];
	const request: DynamicSourceAdmissionBusRequest = {
		schema: DYNAMIC_SOURCE_ADMISSION_REQUEST_SCHEMA,
		respond(port) {
			answers.push(port);
		},
	};
	events.emit(DYNAMIC_SOURCE_ADMISSION_REQUEST_CHANNEL, request);
	return answers;
}

/**
 * Register the single host dynamic-source admission provider on Pi's event bus.
 * A second registration is refused so admission never depends on listener order.
 */
export function registerDynamicSourceAdmissionProvider(
	events: EventBus,
	port: DynamicSourceAdmissionPort,
): () => void {
	if (!isAdmissionPort(port)) {
		throw new DynamicSourceAdmissionProviderError(
			"invalid",
			"Dynamic source admission provider must be an object with non-empty id and admit(request).",
		);
	}
	if (collect(events).length > 0) {
		throw new DynamicSourceAdmissionProviderError(
			"duplicate",
			"A pi-workflow dynamic source admission provider is already registered.",
		);
	}
	return events.on(DYNAMIC_SOURCE_ADMISSION_REQUEST_CHANNEL, (value) => {
		if (isAdmissionBusRequest(value)) value.respond(port);
	});
}

/** Resolve the host dynamic-source admission provider, or undefined if none. */
export function resolveDynamicSourceAdmission(
	events: EventBus,
): DynamicSourceAdmissionPort | undefined {
	const answers = collect(events);
	if (answers.length === 0) return undefined;
	if (answers.length > 1) {
		throw new DynamicSourceAdmissionProviderError(
			"duplicate",
			"Multiple pi-workflow dynamic source admission providers responded.",
		);
	}
	const answer = answers[0];
	if (answer === undefined) return undefined;
	if (!isAdmissionPort(answer)) {
		throw new DynamicSourceAdmissionProviderError(
			"invalid",
			"Dynamic source admission provider answered with an invalid port.",
		);
	}
	return answer;
}
