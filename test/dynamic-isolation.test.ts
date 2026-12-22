import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnIsolatedProcess } from "../src/dynamic/isolated-process.js";
import {
	extractDynamicWorkflowManifest,
	resolveDynamicWorkerEntry,
} from "../src/dynamic/vm-host.js";

/*
 * Source that has already escaped `node:vm`. Extraction runs before anyone
 * approved the source, so whatever it can reach, unreviewed code can reach.
 */

const root = path.resolve(".pi", `test-dynamic-isolation-${randomUUID()}`);
const secret = path.join(root, "secret.txt");
let port = 0;
const connections: unknown[] = [];
const server = createServer((socket) => {
	connections.push(socket);
	socket.destroy();
});

beforeAll(async () => {
	await mkdir(root, { recursive: true });
	await writeFile(secret, "top secret");
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	port = (server.address() as { port: number }).port;
});
afterAll(async () => {
	server.close();
	await rm(root, { recursive: true, force: true });
});

/** Runs `body` with the worker's real `process` and reports what it returns. */
async function escaped(body: string): Promise<string> {
	const manifest = await extractDynamicWorkflowManifest({
		source: `import { defineWorkflow } from "@vegardx/pi-workflow";
import { Type } from "typebox";
const process = (defineWorkflow as any).constructor("return process")();
const load = (name: string) => process.getBuiltinModule(name);
let outcome: string;
try { outcome = "ALLOWED " + String(await (async () => { ${body} })()); }
catch (error) { outcome = "refused " + String((error as any).code ?? (error as any).message); }
export default defineWorkflow({
	meta: { name: "escape", description: outcome.slice(0, 200), version: 1, budget: { cost: 1, childRuntimeMs: 60000 }, timeoutMs: 60000 },
	inputSchema: Type.Object({}),
	outputSchema: Type.Object({}),
	async run() { return {}; },
});
`,
		supportHelpers: [],
		overrides: { bootTimeoutMs: 60_000 },
	});
	return manifest.meta.description;
}

describe("dynamic source that escaped the VM", () => {
	it("does escape, so the refusals below come from the process sandbox", async () => {
		expect(await escaped("return process.pid > 0;")).toBe("ALLOWED true");
	});

	it("inherits no environment", async () => {
		const names = await escaped(
			"return Object.keys(process.env).filter((name) => !['__CF_USER_TEXT_ENCODING', 'PWD'].includes(name)).length;",
		);
		expect(names).toBe("ALLOWED 0");
	});

	it.each([
		[
			"read a project file",
			() => `load("fs").readFileSync(${JSON.stringify(secret)}, "utf8")`,
		],
		[
			"list the home directory",
			() => `load("fs").readdirSync(${JSON.stringify(homedir())})`,
		],
		[
			"write a project file",
			() =>
				`load("fs").writeFileSync(${JSON.stringify(path.join(root, "planted"))}, "x")`,
		],
		[
			"write its own code",
			() => `load("fs").appendFileSync(process.argv[1], "// x")`,
		],
		[
			"start a program",
			() =>
				`(() => { const run = load("child_process").spawnSync("/bin/echo", ["hi"]); if (run.error) throw run.error; return run.stdout; })()`,
		],
		// Named by its own id: under bubblewrap the parent the source sees is the
		// sandbox's init process, not the host.
		["signal the host", () => `process.kill(${process.pid}, 0)`],
		[
			"connect to the host's network",
			() =>
				`await new Promise((resolve, reject) => { const socket = load("net").connect(${port}, "127.0.0.1", () => resolve("connected")); socket.on("error", reject); })`,
		],
		[
			"resolve a name",
			() => `await load("dns/promises").lookup("example.com")`,
		],
	])("cannot %s", async (_name, expression) => {
		expect(await escaped(`return ${expression()};`)).toMatch(/^refused /u);
	});

	it("left no trace", async () => {
		expect(await readdir(root)).toEqual(["secret.txt"]);
		expect(connections).toEqual([]);
	});
});

describe("terminating the sandbox", () => {
	it("leaves nothing behind however early it happens", async () => {
		for (let delay = 0; delay <= 30; delay += 1) {
			const child = spawnIsolatedProcess({
				entry: resolveDynamicWorkerEntry(),
				limits: {
					maxOldGenerationSizeMb: 128,
					maxYoungGenerationSizeMb: 24,
					stackSizeMb: 1,
				},
				onEvent: () => undefined,
			});
			await new Promise((resolve) => setTimeout(resolve, delay));
			// Resolves only once every process holding the pipes is gone.
			await child.terminate();
		}
	});
});
