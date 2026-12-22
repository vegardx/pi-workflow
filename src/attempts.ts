import type { RunStatus as SubagentRunStatus } from "@vegardx/pi-subagent";
import type { TaskExecutionProjection } from "./events.js";

export interface CurrentSubagentAttempt {
	readonly subagentAttemptId: string;
	readonly status: SubagentRunStatus;
}

export function currentSubagentAttempt(
	projection: TaskExecutionProjection,
): CurrentSubagentAttempt | undefined {
	for (const attempt of [...(projection.attempts ?? [])].reverse()) {
		if (
			attempt.receiptSequence !== undefined &&
			attempt.subagentAttemptId !== undefined &&
			attempt.status !== undefined
		) {
			return {
				subagentAttemptId: attempt.subagentAttemptId,
				status: attempt.status,
			};
		}
	}
	const receipt = projection.launchReceipt;
	if (!receipt) return undefined;
	return {
		subagentAttemptId: receipt.subagentAttemptId,
		status: receipt.status,
	};
}

export function currentSubagentAttemptId(
	projection: TaskExecutionProjection,
): string | undefined {
	return currentSubagentAttempt(projection)?.subagentAttemptId;
}

export interface SettledAgentUsage {
	readonly cost: number;
	readonly totalTokens: number;
	readonly runtimeMs: number;
	readonly usageComplete: boolean;
	/**
	 * Whether every incomplete settlement is an interruption a person resumed.
	 * Its recorded usage lacks at most the model response that was cut off.
	 */
	readonly gapsResumed: boolean;
}

function resumedByOperator(
	projection: TaskExecutionProjection,
	evidence: { readonly status: string; readonly attemptOrdinal: number },
): boolean {
	return (
		evidence.status === "interrupted" &&
		(projection.attempts ?? []).some(
			(attempt) =>
				attempt.origin === "operator" &&
				attempt.kind === "resume" &&
				attempt.receiptSequence !== undefined &&
				attempt.ordinal === evidence.attemptOrdinal + 1,
		)
	);
}

export function settledAgentUsage(
	projection: TaskExecutionProjection,
): SettledAgentUsage {
	const settlements = [
		...(projection.priorSettlements ?? []),
		...(projection.settlement ? [projection.settlement] : []),
	];
	let cost = 0;
	let totalTokens = 0;
	let runtimeMs = 0;
	let usageComplete = true;
	let gapsResumed = true;
	for (const settlement of settlements) {
		cost += settlement.evidence.usage.cost;
		totalTokens += settlement.evidence.usage.totalTokens;
		runtimeMs += settlement.evidence.runtimeMs;
		usageComplete &&= settlement.evidence.usageComplete;
		gapsResumed &&=
			settlement.evidence.usageComplete ||
			resumedByOperator(projection, settlement.evidence);
	}
	return { cost, totalTokens, runtimeMs, usageComplete, gapsResumed };
}
