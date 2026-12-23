import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearPiDigestCache } from "../src/adapters/pi/piInstall.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { defaultToolsConfig, type ToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { HOOK_PROGRAMS } from "./helpers/hookPrograms.js";
import { removeFixtureWorkspaces } from "./helpers/piHookFixtures.js";

/**
 * Another program's search reads the content of every file it finds, but AMC only sees the folder where it starts. So a
 * path rule for `.env` cannot hold it back, and AMC allows such a search only where an owner's tool list offers `grep`.
 */
afterEach(() => { removeFixtureWorkspaces(); clearPiDigestCache(); });

describe.each(Object.entries(HOOK_PROGRAMS))("a search by %s", (_name, program) => {
  it("reads no content where the signed tool list does not offer grep; names and single files stay open", () => {
    const workspace = realpathSync.native(program.workspace()), folder = join(workspace, "workspace", "app");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, ".env"), "KEY=not-a-real-one\n");
    writeFileSync(join(folder, "notes.txt"), "plain\n");
    const decide = (call: Parameters<typeof program.ask>[1]) => program.ask(workspace, call);
    const { tools } = defaultToolsConfig();
    const withGrep: ToolsConfig = { tools: { ...tools, allowedTools: [...startingToolsConfig().tools.allowedTools, tools.allowedTools.find((tool) => tool.name === "grep")!] } };

    initToolsConfig(workspace, startingToolsConfig());
    expect(decide(program.search(folder))).toMatchObject({ decision: "deny", reason: expect.stringContaining("The signed tool list does not offer grep.") });
    for (const call of [...program.names(folder), program.read(join(folder, "notes.txt"))]) expect(decide(call), call[0]).toMatchObject({ decision: "allow" });
    expect(decide(program.read(join(folder, ".env"))).decision).not.toBe("allow");

    initToolsConfig(workspace, withGrep);
    expect(decide(program.search(folder))).toMatchObject({ decision: "allow" });
  }, 60_000);
});
