import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const AGENTS = path.resolve("workflows", "agents");
const SKILL = path.resolve("skills", "workflow-authoring", "SKILL.md");

function listed(source: string, key: string): readonly string[] {
	const match = new RegExp(`^${key}: \\[([^\\]]*)\\]$`, "m").exec(source);
	if (!match) throw new Error(`agent definition has no inline ${key} list`);
	return (match[1] ?? "").split(",").map((name) => name.trim());
}

function quoted(cell: string): readonly string[] {
	return [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");
}

describe("the authoring skill's shipped agent table", () => {
	it("states the tools and workspace of every agent definition", async () => {
		const defined = new Map<string, string>();
		for (const file of await readdir(AGENTS)) {
			const source = await readFile(path.join(AGENTS, file), "utf8");
			defined.set(
				path.basename(file, ".md"),
				JSON.stringify([
					listed(source, "tools"),
					listed(source, "workspaceModes"),
				]),
			);
		}
		const skill = await readFile(SKILL, "utf8");
		const table = skill.split("| Agent | Tools | Workspace |")[1];
		const documented = new Map<string, string>();
		for (const row of (table ?? "").split("\n").slice(2)) {
			if (!row.startsWith("|")) break;
			const [, agents = "", tools = "", workspace = ""] = row.split("|");
			for (const agent of quoted(agents)) {
				documented.set(
					agent,
					JSON.stringify([quoted(tools), quoted(workspace)]),
				);
			}
		}
		expect(documented).toEqual(defined);
	});
});
