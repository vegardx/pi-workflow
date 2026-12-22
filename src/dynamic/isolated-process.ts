import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Duplex, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { MAX_DYNAMIC_RPC_MESSAGE_BYTES } from "./constants.js";

/*
 * The process dynamic workflow source runs in.
 *
 * `node:vm` is not a security boundary, and neither is Node's permission
 * model: it leaves the network open. The boundary is the operating system's.
 * Source that escapes the VM finds a process that cannot open a socket, start
 * a program, signal another process, write a file, or read anything beyond the
 * runtime's own code. Where no such sandbox exists nothing is started.
 *
 * Channels, all newline-delimited JSON:
 *   stdin   host -> child  the reply a blocked `call` is waiting for
 *   stdout  child -> host  every child message
 *   fd 3    host -> child  boot data, `start`, `abort`, and barrier replies
 */

export const ASYNC_CHANNEL_FD = 3;

const SEATBELT = "/usr/bin/sandbox-exec";
const BUBBLEWRAP_CANDIDATES = [
	"/usr/bin/bwrap",
	"/bin/bwrap",
	"/usr/local/bin/bwrap",
];
/** Everything `worker.ts` imports from outside the package. */
const WORKER_DEPENDENCIES = [
	"@babel/parser",
	"ajv",
	"ajv-formats",
	"amaro",
	"typebox",
];
const MAX_STDERR_CHARS = 4096;

export const MSG_ISOLATION_UNAVAILABLE =
	"Dynamic workflows need an operating-system sandbox: sandbox-exec on macOS or bubblewrap (bwrap) on Linux.";

export class DynamicIsolationUnavailableError extends Error {
	constructor(message = MSG_ISOLATION_UNAVAILABLE) {
		super(message);
		this.name = "DynamicIsolationUnavailableError";
	}
}

export interface DynamicProcessLimits {
	readonly maxOldGenerationSizeMb: number;
	readonly maxYoungGenerationSizeMb: number;
	readonly stackSizeMb: number;
}

function ancestorsOf(target: string): string[] {
	const ancestors: string[] = [];
	for (let current = path.dirname(target); ; current = path.dirname(current)) {
		ancestors.push(current);
		if (current === path.dirname(current)) return ancestors;
	}
}

/** The `node_modules` directory a dependency really lives in. */
function dependencyRoot(packageRoot: string, dependency: string): string {
	for (const directory of [packageRoot, ...ancestorsOf(packageRoot)]) {
		const candidate = path.join(directory, "node_modules", dependency);
		if (!existsSync(candidate)) continue;
		const real = realpathSync(candidate);
		return real.slice(0, real.length - dependency.length - 1);
	}
	throw new DynamicIsolationUnavailableError(
		`Dynamic workflow worker dependency ${dependency} is not installed.`,
	);
}

/** What the child may read: the runtime's own compiled code and its imports. */
function readableRoots(entry: string, packageRoot: string): string[] {
	return [
		...new Set([
			path.dirname(entry),
			path.join(packageRoot, "dist"),
			path.join(packageRoot, "package.json"),
			...WORKER_DEPENDENCIES.map((dependency) =>
				dependencyRoot(packageRoot, dependency),
			),
		]),
	];
}

function seatbeltString(value: string): string {
	return `"${value.replace(/[\\"]/gu, "\\$&")}"`;
}

function seatbeltProfile(node: string, readable: readonly string[]): string {
	const literal = (value: string) => `(literal ${seatbeltString(value)})`;
	const subpath = (value: string) => `(subpath ${seatbeltString(value)})`;
	// Node resolves the real path of what it loads, which looks up each parent.
	const parents = new Set([node, ...readable].flatMap(ancestorsOf));
	return [
		"(version 1)",
		"(deny default)",
		`(allow process-exec ${literal(node)})`,
		`(allow file-read* ${["/", node, "/dev/null", "/dev/random", "/dev/urandom"].map(literal).join(" ")} ${["/usr/lib", "/System/Library", ...readable].map(subpath).join(" ")})`,
		`(allow file-read-metadata ${[...parents].map(literal).join(" ")})`,
		`(allow file-write-data ${literal("/dev/null")})`,
		"(allow sysctl-read)",
		"(allow signal (target self))",
	].join("\n");
}

function bubblewrapArguments(
	node: string,
	readable: readonly string[],
): string[] {
	const bind = (value: string) => ["--ro-bind", value, value];
	const system = ["/usr", "/lib", "/lib64", "/bin", "/etc/ld.so.cache"];
	return [
		"--unshare-all",
		"--die-with-parent",
		"--cap-drop",
		"ALL",
		...system.flatMap((value) => ["--ro-bind-try", value, value]),
		"--proc",
		"/proc",
		"--dev",
		"/dev",
		...[node, ...readable].flatMap(bind),
		"--chdir",
		"/",
	];
}

/** The command that runs `node` with `nodeArguments` inside the sandbox. */
function isolatedCommand(
	node: string,
	nodeArguments: readonly string[],
	readable: readonly string[],
): { readonly file: string; readonly args: readonly string[] } {
	if (process.platform === "darwin" && existsSync(SEATBELT)) {
		return {
			file: SEATBELT,
			args: ["-p", seatbeltProfile(node, readable), node, ...nodeArguments],
		};
	}
	if (process.platform === "linux") {
		const bubblewrap = BUBBLEWRAP_CANDIDATES.find((file) => existsSync(file));
		if (bubblewrap !== undefined) {
			return {
				file: bubblewrap,
				args: [
					...bubblewrapArguments(node, readable),
					"--",
					node,
					...nodeArguments,
				],
			};
		}
	}
	throw new DynamicIsolationUnavailableError();
}

export type IsolatedProcessEvent =
	| { readonly type: "message"; readonly message: unknown }
	| { readonly type: "invalid" }
	| { readonly type: "oversized" }
	| { readonly type: "memory"; readonly cause: Error }
	| { readonly type: "crash"; readonly cause: Error }
	| { readonly type: "exit"; readonly code: number };

export interface IsolatedProcess {
	readonly processId: number;
	/** Sends on the asynchronous channel. */
	post(message: unknown): void;
	/** Answers the `call` the child is blocked on. */
	answer(message: unknown): void;
	/** Kills the process and resolves once it is gone. */
	terminate(): Promise<void>;
}

/**
 * Splits the child's output into messages. The child is not trusted, so a line
 * is bounded before it is buffered and a `__proto__` key, which would become a
 * prototype when the host copies the value, makes the message invalid.
 */
function createLineReader(
	emit: (event: IsolatedProcessEvent) => void,
): (chunk: Buffer) => void {
	let chunks: Buffer[] = [];
	let buffered = 0;
	return (chunk) => {
		let rest = chunk;
		for (;;) {
			const end = rest.indexOf(0x0a);
			const part = end === -1 ? rest : rest.subarray(0, end);
			buffered += part.byteLength;
			if (buffered > MAX_DYNAMIC_RPC_MESSAGE_BYTES) {
				chunks = [];
				emit({ type: "oversized" });
				return;
			}
			chunks.push(part);
			if (end === -1) return;
			const line = Buffer.concat(chunks).toString("utf8");
			chunks = [];
			buffered = 0;
			rest = rest.subarray(end + 1);
			let message: unknown;
			try {
				message = JSON.parse(line, (key, value: unknown) => {
					if (key === "__proto__") throw new Error("reserved key");
					return value;
				});
			} catch {
				emit({ type: "invalid" });
				continue;
			}
			emit({ type: "message", message });
		}
	};
}

function classifyExit(
	code: number | null,
	signal: NodeJS.Signals | null,
	stderr: string,
	outOfMemory: boolean,
): IsolatedProcessEvent {
	const cause = new Error(stderr.trim() || `signal ${signal ?? "none"}`);
	if (outOfMemory) return { type: "memory", cause };
	// Node exits with 1 on an uncaught error; anything else it chose itself.
	if (code === null || code === 1) return { type: "crash", cause };
	return { type: "exit", code };
}

/** Kills children that outlive a normal exit of the host. */
const live = new Set<ChildProcess>();
function killLive(): void {
	for (const child of live) killGroup(child);
}

/**
 * Bubblewrap forks before the inner processes ask to die with the outer one.
 * Killed in between, it leaves one behind that holds the pipes open. `detached`
 * gives them all one session without a terminal, which is also why bubblewrap
 * is not asked for a new session: that would take the inner ones out of reach.
 */
function killGroup(child: ChildProcess): void {
	if (child.pid === undefined) return;
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {
		child.kill("SIGKILL");
	}
}

export function spawnIsolatedProcess(options: {
	/** Compiled JavaScript: nothing inside the sandbox can transpile. */
	readonly entry: URL;
	readonly limits: DynamicProcessLimits;
	readonly onEvent: (event: IsolatedProcessEvent) => void;
}): IsolatedProcess {
	const { limits, onEvent } = options;
	const node = realpathSync(process.execPath);
	const entry = realpathSync(fileURLToPath(options.entry));
	const packageRoot = realpathSync(
		fileURLToPath(new URL("../../", import.meta.url)),
	);
	const readable = readableRoots(entry, packageRoot);
	const command = isolatedCommand(
		node,
		[
			"--permission",
			...readable.map((root) => `--allow-fs-read=${root}`),
			`--max-old-space-size=${limits.maxOldGenerationSizeMb}`,
			// V8's young generation is three semi-spaces.
			`--max-semi-space-size=${Math.max(1, Math.floor(limits.maxYoungGenerationSizeMb / 3))}`,
			`--stack-size=${limits.stackSizeMb * 1024}`,
			entry,
		],
		readable,
	);
	const child = spawn(command.file, command.args, {
		cwd: "/",
		env: {},
		stdio: ["pipe", "pipe", "pipe", "pipe"],
		detached: true,
	});
	if (live.size === 0) process.once("exit", killLive);
	live.add(child);

	const replies = child.stdin as Writable;
	const asynchronous = child.stdio[ASYNC_CHANNEL_FD] as Duplex;
	// A dead child breaks its pipes; its exit is what gets reported.
	for (const stream of [replies, asynchronous, child.stdout, child.stderr]) {
		stream?.on("error", () => undefined);
	}
	let stderr = "";
	let outOfMemory = false;
	child.stderr?.setEncoding("utf8").on("data", (text: string) => {
		stderr += text;
		// Looked for before trimming: V8 prints a long stack trace after it.
		outOfMemory ||= stderr.includes("JavaScript heap out of memory");
		stderr = stderr.slice(-MAX_STDERR_CHARS);
	});
	child.stdout?.on("data", createLineReader(onEvent));

	const closed = new Promise<void>((resolve) => {
		const gone = (event: IsolatedProcessEvent): void => {
			if (!live.delete(child)) return;
			if (live.size === 0) process.off("exit", killLive);
			onEvent(event);
			resolve();
		};
		child.once("error", (cause) => {
			if (child.pid === undefined) gone({ type: "crash", cause });
		});
		// `close`, not `exit`: the last message may still be in the pipe.
		child.once("close", (code, signal) =>
			gone(classifyExit(code, signal, stderr, outOfMemory)),
		);
	});
	const send = (stream: Writable, message: unknown): void => {
		if (stream.writable) stream.write(`${JSON.stringify(message)}\n`);
	};
	return {
		processId: child.pid ?? -1,
		post: (message) => send(asynchronous, message),
		answer: (message) => send(replies, message),
		terminate() {
			if (live.has(child)) killGroup(child);
			return closed;
		},
	};
}
