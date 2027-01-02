import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";

test("a sign-in supports locked modification only, including removal", async () => {
  const env = { ...process.env, AMC_VAULT_PASSPHRASE: randomUUID() };
  const store = new LocalCredentialsService({ env, path: process.env.AMC_HOME + "/store", projectDir: null, workspace: null, includeDotenv: false, watch: false });
  const ref = credentialRef("AMC_CHATGPT_SIGN_IN_" + "a".repeat(32)), other = credentialRef("OTHER_KEY");
  const value = randomUUID(), otherValue = randomUUID();
  try {
    await store.set(other, otherValue);
    await store.modify(ref, async () => ({ value, result: true }));
    expect(store.resolve(ref) === null).toBe(true);
    expect(store.names()).not.toContain(ref);
    expect(store.describe(ref).configured).toBe(false);
    await expect(store.set(ref, randomUUID())).rejects.toThrow(/reserved/);
    expect(readFileSync(store.paths.file).includes(value)).toBe(false);
    expect(await store.modify(ref, async current => ({ value: null, result: current === value }))).toBe(true);
    expect(await store.modify(ref, async current => ({ result: current === null }))).toBe(true);
    expect(store.resolve(other) === otherValue).toBe(true);
  } finally { await store.close(); }
});
