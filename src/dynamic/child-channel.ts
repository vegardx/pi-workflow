import { readSync, writeSync } from "node:fs";
import { Socket } from "node:net";

/*
 * The child's end of the channels `isolated-process.ts` documents.
 */

const REPLY_FD = 0;
const OUTPUT_FD = 1;
const ASYNC_CHANNEL_FD = 3;
const LINE_FEED = 0x0a;

export interface ChildChannel {
	post(message: unknown): void;
	/** Blocks this process until the host answers. */
	receiveReply(): unknown;
	/** Replaces the handler of asynchronous host messages. */
	onMessage(handler: (message: unknown) => void): void;
}

function createLineSplitter(emit: (message: unknown) => void) {
	let chunks: Buffer[] = [];
	return (chunk: Buffer): void => {
		let rest = chunk;
		for (;;) {
			const end = rest.indexOf(LINE_FEED);
			if (end === -1) {
				// The caller may reuse its buffer.
				chunks.push(Buffer.from(rest));
				return;
			}
			chunks.push(rest.subarray(0, end));
			const line = Buffer.concat(chunks).toString("utf8");
			chunks = [];
			rest = rest.subarray(end + 1);
			emit(JSON.parse(line));
		}
	};
}

export function openChildChannel(): ChildChannel {
	const replies: unknown[] = [];
	const takeReplies = createLineSplitter((message) => replies.push(message));
	const buffer = Buffer.allocUnsafe(64 * 1024);

	let handler: (message: unknown) => void = () => undefined;
	const socket = new Socket({ fd: ASYNC_CHANNEL_FD, readable: true });
	socket.on(
		"data",
		createLineSplitter((message) => handler(message)),
	);
	// A host that is gone leaves nothing to work for.
	socket.on("close", () => process.exit(0));
	socket.on("error", () => process.exit(0));

	return {
		post(message) {
			const bytes = Buffer.from(`${JSON.stringify(message)}\n`, "utf8");
			for (let offset = 0; offset < bytes.byteLength; ) {
				offset += writeSync(OUTPUT_FD, bytes, offset);
			}
		},
		receiveReply() {
			while (replies.length === 0) {
				const read = readSync(REPLY_FD, buffer);
				if (read === 0) process.exit(0);
				takeReplies(buffer.subarray(0, read));
			}
			return replies.shift();
		},
		onMessage(next) {
			handler = next;
		},
	};
}
