import { describe, expect, it, vi } from "vitest";
import {
	createPausedRunOffer,
	PAUSED_RUN_LATER,
	PAUSED_RUN_RESUME,
	PAUSED_RUN_STOP,
} from "../src/ui/paused-runs.js";

const HOUR = 3_600_000;

function run(id: string, overrides: Record<string, unknown> = {}) {
	return {
		runId: `workflow_${id}`,
		definitionName: id,
		depth: 0,
		ownership: "inactive",
		deadlineAt: new Date(Date.now() + HOUR).toISOString(),
		availableActions: ["stop", "wait", "reconcile"],
		taskCounts: { completed: 2, total: 5 },
		...overrides,
	};
}

async function offer(
	runs: ReturnType<typeof run>[],
	choice: string | undefined,
	settledActions: string[] = ["resume"],
) {
	const service = {
		listRuns: vi.fn(async () => ({ runs })),
		wait: vi.fn(async () => ({})),
		inspect: vi.fn(async () => ({ run: { availableActions: settledActions } })),
		resume: vi.fn(async () => ({})),
		stop: vi.fn(async () => ({})),
	};
	const ui = { select: vi.fn(async () => choice), notify: vi.fn() };
	const next = createPausedRunOffer(service as never);
	const open = (dialog: (signal: AbortSignal) => Promise<unknown>) =>
		dialog(new AbortController().signal);
	while (await next({ ui, hasUI: true } as never, open as never)) {}
	await new Promise((resolve) => setImmediate(resolve));
	return { service, ui };
}

describe("paused run offer", () => {
	it("drives nothing until the user chooses to resume", async () => {
		for (const choice of [PAUSED_RUN_LATER, undefined]) {
			const { service, ui } = await offer([run("one"), run("two")], choice);
			expect(ui.select).toHaveBeenCalledTimes(2);
			expect(service.wait).not.toHaveBeenCalled();
			expect(service.resume).not.toHaveBeenCalled();
			expect(service.stop).not.toHaveBeenCalled();
		}
	});

	it("resumes the agents that turn out to be interrupted", async () => {
		const { service } = await offer([run("one")], PAUSED_RUN_RESUME);
		expect(service.wait).toHaveBeenCalledOnce();
		expect(service.resume).toHaveBeenCalledOnce();
	});

	it("leaves a run alone that finished once it was driven again", async () => {
		const { service } = await offer([run("one")], PAUSED_RUN_RESUME, []);
		expect(service.wait).toHaveBeenCalledOnce();
		expect(service.resume).not.toHaveBeenCalled();
	});

	it("resumes an already interrupted run directly", async () => {
		const { service } = await offer(
			[run("one", { availableActions: ["invalidate", "resume"] })],
			PAUSED_RUN_RESUME,
		);
		expect(service.wait).not.toHaveBeenCalled();
		expect(service.resume).toHaveBeenCalledOnce();
	});

	it("stops a run the user gives up on", async () => {
		const { service } = await offer([run("one")], PAUSED_RUN_STOP);
		expect(service.stop).toHaveBeenCalledOnce();
	});

	it("does not offer runs that are finished, owned, nested, or out of time", async () => {
		const { ui } = await offer(
			[
				run("finished", { availableActions: [] }),
				run("owned", { ownership: "owned" }),
				run("elsewhere", { ownership: "leased-elsewhere" }),
				run("nested", { depth: 1 }),
				run("expired", { deadlineAt: new Date(0).toISOString() }),
			],
			PAUSED_RUN_RESUME,
		);
		expect(ui.select).not.toHaveBeenCalled();
	});
});
