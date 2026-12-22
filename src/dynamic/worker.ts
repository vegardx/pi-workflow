import { Value } from "typebox/value";
import { type ChildChannel, openChildChannel } from "./child-channel.js";
import {
	DYNAMIC_ABORT_ERROR_NAME,
	DYNAMIC_BOOT_ERROR_NAME,
} from "./execution-error.js";
import {
	DynamicAbortMessageSchema,
	DynamicBootMessageSchema,
	type DynamicStartMessage,
	DynamicStartMessageSchema,
	type DynamicVmError,
	type DynamicVmMessage,
	type DynamicWorkerData,
	toDynamicVmError,
} from "./rpc.js";
import {
	createDynamicModules,
	createDynamicVmContext,
	createVmWorkflowContext,
	dynamicManifestOf,
	evaluateDynamicSource,
	normalizeDynamicDefinition,
} from "./shim.js";
import { transformDynamicSource } from "./transformer.js";
import { assertDynamicTransformerVersion } from "./transformer-identity.js";

/*
 * Worker entry (spec 7.3): the only code `isolated-process.ts` starts. Both
 * modes boot identically up to `ready`; manifest mode then exits, run mode
 * hands the asynchronous channel to the shim session. Every failure before
 * `ready` is reported as one `failed` message and the process exits, so the
 * host never waits on a silent worker beyond its boot watchdog.
 */

export const MSG_WORKER_DATA_INVALID =
	"Dynamic workflow worker data is invalid.";
export const MSG_WORKER_NO_START =
	"Dynamic workflow worker did not receive start.";

function bootError(message: string): DynamicVmError {
	return { name: DYNAMIC_BOOT_ERROR_NAME, message };
}

/** Reports one `failed` message, then ends the process. */
function failAndExit(
	channel: ChildChannel,
	error: DynamicVmError,
	code: number,
): never {
	channel.post({ type: "failed", error } satisfies DynamicVmMessage);
	process.exit(code);
}

/**
 * Boot inbox: queues what the host sends while the worker transforms and
 * evaluates. An `abort` (spec 6.4) at any point before `ready` ends the
 * process cleanly with a `failed` the host maps to stage "abort"; messages
 * beyond the boot data and `start` are out of protocol and ignored.
 */
function bootInbox(channel: ChildChannel): () => Promise<unknown> {
	const queue: unknown[] = [];
	let waiting: ((message: unknown) => void) | undefined;
	channel.onMessage((message) => {
		if (Value.Check(DynamicAbortMessageSchema, message)) {
			failAndExit(
				channel,
				{ name: DYNAMIC_ABORT_ERROR_NAME, message: message.reason },
				0,
			);
		}
		if (waiting) {
			waiting(message);
			waiting = undefined;
		} else queue.push(message);
	});
	return () =>
		queue.length > 0
			? Promise.resolve(queue.shift())
			: new Promise((resolve) => {
					waiting = resolve;
				});
}

async function main(port: ChildChannel): Promise<void> {
	const post = (message: DynamicVmMessage): void => port.post(message);

	// 1. Transformer pin and boot data shape.
	try {
		assertDynamicTransformerVersion();
	} catch (error) {
		failAndExit(port, bootError(toDynamicVmError(error).message), 1);
	}
	const next = bootInbox(port);
	const boot = await next();
	if (!Value.Check(DynamicBootMessageSchema, boot)) {
		failAndExit(port, bootError(MSG_WORKER_DATA_INVALID), 1);
	}
	const data: DynamicWorkerData = boot.data;

	// 2. `start` follows in both modes; an `abort` before `ready` ends the
	// process from the inbox.
	const first = await next();
	if (!Value.Check(DynamicStartMessageSchema, first)) {
		failAndExit(port, bootError(MSG_WORKER_NO_START), 1);
	}
	const start: DynamicStartMessage = first;

	// 3. Transform under the worker's resource limits (D1).
	let code: string;
	try {
		code = transformDynamicSource({
			source: data.source,
			filename: data.filename,
			supportModuleSpecifiers: data.supportHelpers.map(
				(helper) => helper.moduleSpecifier,
			),
		}).code;
	} catch (error) {
		failAndExit(port, toDynamicVmError(error), 1);
	}

	// 4-6. Module table, sealed context, evaluation, normalisation.
	let definition: ReturnType<typeof normalizeDynamicDefinition>;
	try {
		const modules = createDynamicModules(data.supportHelpers);
		const context = createDynamicVmContext({
			filename: data.filename,
			epochMs: start.epochMs,
			seed: start.seed,
		});
		const loaded = await evaluateDynamicSource({
			context,
			code,
			filename: data.filename,
			modules,
		});
		definition = normalizeDynamicDefinition(loaded);
	} catch (error) {
		failAndExit(port, toDynamicVmError(error), 1);
	}

	// 7. Manifest.
	post({ type: "ready", manifest: dynamicManifestOf(definition) });
	if (data.mode === "manifest") process.exit(0);

	// 8. Run: the shim owns the asynchronous channel from here on.
	const session = createVmWorkflowContext(start, port);
	port.onMessage(session.deliver);
	void session.run(definition);
}

const channel = openChildChannel();
main(channel).catch((error: unknown) => {
	failAndExit(channel, toDynamicVmError(error), 1);
});
