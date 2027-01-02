import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { keepProgram } from "../src/llm/keyFromProgram.js";
import { keyFrom, keyProgram, warmKey } from "../src/credentials/keyProgram.js";
import { commandEnv, stripAmcSecrets, stripProviderKeys } from "../src/utils/providerKeys.js";

let root: string, workspace: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-program-")));
  workspace = join(root, "work");
  mkdirSync(workspace);
  vi.stubEnv("HOME", root);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

it("keeps password store sessions out of command and agent environments", () => {
  const env = { PATH: "/bin", OP_SESSION: "sample", "OP_SESSION_team-name": "sample", BW_SESSION: "sample", op_connect_token: "sample" };
  for (const filter of [stripAmcSecrets, stripProviderKeys, commandEnv]) expect(filter(env)).toEqual({ PATH: "/bin" });
});

function fixture(code: string) {
  const script = join(root, "fixture.cjs");
  writeFileSync(script, code);
  return keyProgram("own", [process.execPath, script], workspace);
}

it("applies the same output byte limit to background and foreground key reads", async () => {
  const program = fixture('process.stdout.write("sample\\n" + "界".repeat(24000))');
  await expect(warmKey(program, workspace)).rejects.toThrow(/gave no key/);
  const foreground = { ...program, argv: [...program.argv, "foreground"] };
  expect(() => keyFrom(foreground, workspace)).toThrow(/gave no key/);
});

it("returns only the first line and reports a failed program without its output", async () => {
  const program = fixture('process.stdout.write("sample\\nsecond")');
  expect(await warmKey(program, workspace)).toBe("sample");
  writeFileSync(program.argv[1]!, 'process.stderr.write("sample"); process.exit(7)');
  await expect(warmKey(program, workspace)).rejects.toThrow(/^\S+ gave no key and ended with code 7\. Unlock it, and look whether the name is right, then try again\.$/);
});

it("checks authority at save time and keeps the first of two concurrent choices", async () => {
  const ref = credentialRef("FIXTURE_ENTRY");
  const store = new LocalCredentialsService({ watch: false, includeDotenv: false, homeDir: root, workspace,
    env: { AMC_VAULT_PASSPHRASE: "credential-fixture-only" } });
  const program = fixture('process.stdout.write("sample")');
  try {
    const check = vi.fn(() => { throw new Error("sign-in ended"); });
    await expect(keepProgram(store, workspace, ref, program, undefined, check)).rejects.toThrow("sign-in ended");
    expect(check).toHaveBeenCalledOnce();
    expect(store.stored(ref)).toBeNull();
    const choices = ["one", "two"].map(name => ({ ...program, argv: [...program.argv, name] }));
    const replies = await Promise.allSettled(choices.map(choice => keepProgram(store, workspace, ref, choice)));
    expect(replies.map(reply => reply.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(replies.find(reply => reply.status === "rejected")).toMatchObject({ reason: expect.objectContaining({ message: expect.stringContaining("Somebody changed") }) });
    expect(store.program(ref)).toEqual(choices[replies.findIndex(reply => reply.status === "fulfilled")]);
    expect(store.stored(ref)).not.toContain("sample");
  } finally { await store.close(); }
});
