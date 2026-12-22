import { readSync, writeSync } from "node:fs";

/**
 * A worker that misbehaves on purpose (spec 11.4 "protocol"). The host boots
 * it through `overrides.workerEntry`; the scenario travels as the boot data's
 * `source`, which the real worker would transform. Every scenario (unless told
 * otherwise) posts a valid `ready` first, so what follows is the only
 * violation the host sees. Plain JavaScript because nothing inside the sandbox
 * can transpile.
 */
const MAX_DYNAMIC_RPC_MESSAGE_BYTES = 17 * 1024 * 1024;

const buffer = Buffer.alloc(1024 * 1024);
let received = "";
while (!received.includes("\n")) {
	received += buffer.toString("utf8", 0, readSync(3, buffer));
}
const scenario = JSON.parse(received.slice(0, received.indexOf("\n"))).data
	.source;

const manifest = {
	meta: {
		name: "rogue",
		description: "Misbehaving worker",
		version: 1,
		budget: { cost: 1, childRuntimeMs: 60_000 },
		timeoutMs: 60_000,
		concurrency: 1,
	},
	inputSchema: { type: "object", additionalProperties: false },
	outputSchema: { type: "object", additionalProperties: false },
};
const runId = "workflow_rogue0001";
const taskRef = { runId, taskId: "task_unknown" };
const artifactRef = {
	runId,
	producerTaskId: "task_unknown",
	output: "result",
};

function writeLine(line) {
	const bytes = Buffer.from(`${line}\n`);
	for (let offset = 0; offset < bytes.byteLength; ) {
		offset += writeSync(1, bytes, offset);
	}
}
const post = (message) => writeLine(JSON.stringify(message));

// Stay alive so the host observes the violation, not an exit.
setInterval(() => undefined, 1_000);

const beforeReady = {
	"no-ready": () => undefined,
	"before-ready": () =>
		post({ type: "call", id: 1, method: "log", args: ["early"] }),
};
const afterReady = {
	"double-ready": () => post({ type: "ready", manifest }),
	"invalid-message": () => post({ type: "bogus" }),
	"not-json": () => writeLine("{nope"),
	"prototype-key": () =>
		writeLine(
			'{"type":"done","result":{"kind":"value","value":{"__proto__":{}}}}',
		),
	oversized: () =>
		post({
			type: "done",
			result: {
				kind: "value",
				value: "x".repeat(MAX_DYNAMIC_RPC_MESSAGE_BYTES),
			},
		}),
	"endless-line": () => {
		for (;;) writeSync(1, "x".repeat(65_536));
	},
	"too-many": () => {
		// `ready` was message 1; awaits with contiguous ids fill the budget and
		// the first one past it trips the count bound.
		for (let id = 1; id <= 65_536; id += 1) {
			post({ type: "await", id, method: "results", handles: [] });
		}
	},
	"non-contiguous": () =>
		post({ type: "await", id: 5, method: "results", handles: [] }),
	"unknown-return-task": () =>
		post({ type: "done", result: { kind: "task", ref: taskRef } }),
	"unknown-return-artifact": () =>
		post({ type: "done", result: { kind: "artifact", ref: artifactRef } }),
	hang: () => undefined,
	exit: () => process.exit(3),
	throw: () =>
		setImmediate(() => {
			throw new Error("kaboom");
		}),
};

if (Object.hasOwn(beforeReady, scenario)) beforeReady[scenario]();
else {
	post({ type: "ready", manifest });
	afterReady[scenario]();
}
