import type { WorkflowService } from "../service.js";
import type { WorkflowRunSummary } from "../service-views.js";
import { shortId } from "./format.js";
import type { SessionOffer } from "./parked-observer.js";

/**
 * Runs an earlier Pi session left unfinished, whether it quit or crashed, are
 * offered back to the user when the project is opened. Continuing spends money,
 * so nothing here drives a run before the user has chosen to.
 */

export const PAUSED_RUN_RESUME = "Resume";
export const PAUSED_RUN_LATER = "Not now";
export const PAUSED_RUN_STOP = "Stop it for good";

const RESUME_REASON = "Resumed by the user after the Pi session ended.";
const STOP_REASON = "Stopped by the user after the Pi session ended.";
const PAUSED_RUN_LIMIT = 20;

type PausedRunService = Pick<
	WorkflowService,
	"listRuns" | "wait" | "inspect" | "resume" | "stop"
>;

/** Unfinished, driven by nobody, and still within its deadline. */
function isPaused(run: WorkflowRunSummary, now: number): boolean {
	return (
		run.depth === 0 &&
		run.ownership === "inactive" &&
		Date.parse(run.deadlineAt) > now &&
		(run.availableActions.includes("wait") ||
			run.availableActions.includes("resume"))
	);
}

/**
 * Drives the run, then continues the agents the ended session interrupted.
 * They only turn out to be interrupted once the run is driven again, which is
 * why the resume follows a wait.
 */
export async function continuePausedRun(
	service: PausedRunService,
	run: WorkflowRunSummary,
): Promise<void> {
	if (!run.availableActions.includes("resume")) {
		await service.wait(run.runId);
		const { run: settled } = await service.inspect(run.runId);
		if (!settled.availableActions.includes("resume")) return;
	}
	await service.resume(run.runId, RESUME_REASON);
}

/** Asks about each run that was paused when the session opened, once. */
export function createPausedRunOffer(service: PausedRunService): SessionOffer {
	let remaining: WorkflowRunSummary[] | undefined;
	return async (ctx, dialog) => {
		remaining ??= (
			await service.listRuns({ limit: PAUSED_RUN_LIMIT })
		).runs.filter((run) => isPaused(run, Date.now()));
		const run = remaining.shift();
		if (!run) return false;
		const name = `${run.definitionName} (${shortId(run.runId)})`;
		const warn = (action: string) => (error: unknown) => {
			const reason = error instanceof Error ? error.message : "unknown error";
			try {
				ctx.ui.notify(
					`Workflow ${name} could not be ${action}: ${reason}`,
					"warning",
				);
			} catch {
				// The session this context belonged to is gone.
			}
		};
		const { completed, total } = run.taskCounts;
		const choice = await dialog((signal) =>
			ctx.ui.select(
				`Workflow ${name} is unfinished: ${completed} of ${total} tasks done. Resume it?`,
				[PAUSED_RUN_RESUME, PAUSED_RUN_LATER, PAUSED_RUN_STOP],
				{ signal },
			),
		);
		if (choice === PAUSED_RUN_RESUME) {
			// Not awaited: the run may take hours and the next offer should not.
			void continuePausedRun(service, run).catch(warn("resumed"));
		} else if (choice === PAUSED_RUN_STOP) {
			await service.stop(run.runId, STOP_REASON).catch(warn("stopped"));
		}
		return true;
	};
}
