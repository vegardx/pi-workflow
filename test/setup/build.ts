import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Dynamic workflows run the compiled worker even from a source checkout, so a
 * stale `dist` would test yesterday's code.
 */
export default function build(): void {
	const root = fileURLToPath(new URL("../../", import.meta.url));
	execFileSync(
		process.execPath,
		["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"],
		{ cwd: root, stdio: "inherit" },
	);
}
