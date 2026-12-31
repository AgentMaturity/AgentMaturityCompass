import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeMcpSignIns } from "../src/setup/nativeMcpConfig.js";
import { nativeMcpOAuthGrantRef } from "../src/mcp/oauth/tokenStore.js";
import { openCredentialDocument } from "../src/credentials/credentialsVault.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { asStored } from "../src/credentials/keyProgram.js";
import { EmptyCredentialValueError, ShadowedWriteError } from "../src/credentials/credentialsErrors.js";
import { CredentialsFileParseError } from "../src/credentials/credentialsStoreErrors.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { ControlFileLockError } from "../src/lifecycle/controlFileLock.js";
import { ensureSigningKeys } from "../src/crypto/keys.js";
import { folderContentVerdict, noteFolderInitialisedWithoutConsent, projectEnvAdmitted, skippedProjectEnvWords, TRUST_WORKSPACE_ENV } from "../src/security/workspaceTrust.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/**
 * P3.0 stage 2 — the layered store's mechanics.
 *
 * The secrecy rules live in credentialsStoreSecrecy.test.ts. This file covers
 * the behaviours that make the seam's promises true rather than merely stated:
 * precedence, restart-free rotation, and a write path that does not lose,
 * corrupt, or half-apply the file it edits.
 */

// The real fs.watch, recorded per call with the directory it watches, so a test
// can check what is watched and, on macOS only, deliver a change event the OS
// owed and did not send. FSEvents drops or delays some (none within 1 s on a
// probe here), which made the recovery wait below a host-dependent flake.
const fsWatchers = vi.hoisted(() => [] as Array<{ path: string; watcher: import("node:fs").FSWatcher }>);
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const watch = ((...args: Parameters<typeof fs.watch>) => {
    const watcher = fs.watch(...args);
    fsWatchers.push({ path: String(args[0]), watcher });
    return watcher;
  }) as typeof fs.watch;
  return { ...fs, watch };
});

const KEY = credentialRef("AMC_TEST_API_KEY");
const NAME = "AMC_TEST_API_KEY";
const OTHER = credentialRef("AMC_TEST_OTHER_KEY");

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out waiting for the store to observe an external change");
}

describe("credentials store — precedence, rotation and the write path", () => {
  let home: string;
  let file: string;
  let projectDir: string;
  let userEnvFile: string;
  let open: (env?: NodeJS.ProcessEnv, overrides?: { watch?: boolean; lockTimeoutMs?: number }) => LocalCredentialsService;
  let opened: LocalCredentialsService[];

  beforeEach(() => {
    fsWatchers.length = 0;
    home = mkdtempSync(join(tmpdir(), "amc-credentials-"));
    file = join(home, ".credentials.yaml");
    projectDir = join(home, "project");
    userEnvFile = join(home, "user.env");
    mkdirSync(projectDir, { recursive: true });
    opened = [];
    open = (env = {}, overrides = {}) => {
      const service = new LocalCredentialsService({
        path: file,
        env: Object.assign(env, { AMC_VAULT_PASSPHRASE: "store-disposable-secret" }),
        watch: overrides.watch ?? false,
        debounceMs: 10,
        lockTimeoutMs: overrides.lockTimeoutMs,
        projectDir,
        userEnvPath: userEnvFile,
        // HL-24: the check every AMC caller passes; a folder is untrusted until a test trusts it.
        projectEnvAdmitted
      });
      opened.push(service);
      return service;
    };
  });

  afterEach(async () => {
    for (const service of opened) await service.close();
    rmSync(home, { recursive: true, force: true });
  });

  it("checks the current value under the write lock and continues after a refusal", async () => {
    const first = open(), other = open(), program = { from: "own", argv: ["/bin/echo", "answer"] } as const;
    await other.set(KEY, "second");
    const check = vi.fn(() => { throw new Error("authority ended"); });
    await expect(first.setProgram(KEY, program, check)).rejects.toThrow("authority ended");
    expect(check).toHaveBeenCalledWith("second");
    expect(open().resolve(KEY)).toBe("second");
    await first.setProgram(KEY, program);
    expect(open().program(KEY)).toEqual(program);
  });

  it("uses the project or explicit workspace to check a saved program", async () => {
    const path = join(projectDir, "ask");
    writeFileSync(path, "#!/bin/sh\necho fixture\n", { mode: 0o700 });
    const first = open();
    await first.setProgram(KEY, { from: "own", argv: [path] });
    expect(() => first.resolve(KEY)).toThrow(/folder where your AIs work/);
    const reader = (workspace: string | null) => {
      const store = new LocalCredentialsService({ path: file, projectDir: null, workspace, env: { AMC_VAULT_PASSPHRASE: "store-disposable-secret" }, watch: false });
      opened.push(store);
      return store;
    };
    expect(() => reader(projectDir).resolve(KEY)).toThrow(/folder where your AIs work/);
    expect(reader(null).resolve(KEY)).toBe("fixture");
  });

  it("checks the workspace before a tool service reads a sign-in from a password program", async () => {
    const issuer = "https://issuer.invalid", resource = "https://tools.invalid", path = join(projectDir, "reader");
    const marker = join(home, "started");
    writeFileSync(path, `#!/bin/sh\ntouch "${marker}"\necho fixture\n`, { mode: 0o700 });
    await open().setProgram(nativeMcpOAuthGrantRef(issuer, resource), { from: "own", argv: [path] });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "store-disposable-secret");
    try {
      const store = nativeMcpSignIns({ workspace: projectDir, credentialsFile: file, credentialsHome: home });
      await expect(store.load(issuer, resource)).rejects.toThrow(/folder where your AIs work/);
      expect(() => statSync(marker)).toThrow(/ENOENT/);
    } finally { vi.unstubAllEnvs(); }
  });

  it("reserves the store key name and refuses a pasted password program as a key", async () => {
    const service = open(), reserved = credentialRef("AMC_CREDENTIALS_STORE_KEY");
    await expect(service.set(reserved, "fixture")).rejects.toThrow(/reserved/);
    await expect(service.unset(reserved)).rejects.toThrow(/reserved/);
    const text = asStored({ from: "own", argv: ["/bin/echo", "fixture"] });
    await expect(service.set(KEY, ` ${text}\n`)).rejects.toThrow("This is not a key.");
    expect(() => statSync(file)).toThrow(/ENOENT/);
  });

  it("keeps password store names out of all layers and lets a person remove a saved entry", async () => {
    const names = ["BW_SESSION", "BW_CLIENTSECRET", "BW_PASSWORD", "BW_CLIENTID", "OP_SESSION", "OP_SESSION_user", "OP_SERVICE_ACCOUNT_TOKEN", "OP_CONNECT_TOKEN"];
    const env = Object.fromEntries(names.map(name => [name, "inherited"]));
    trustFolderForTest(projectDir);
    writeFileSync(file, names.map(name => name + ": saved").join("\n"), { mode: 0o600 });
    for (const path of [userEnvFile, join(projectDir, ".env")]) writeFileSync(path, names.map(name => name + "=from-dotenv").join("\n"));
    const service = open(env);
    for (const name of names) {
      const ref = credentialRef(name);
      expect(service.resolve(ref)).toBeNull();
      expect(service.describe(ref).configured).toBe(false);
      expect(service.keepsUnused(ref)).toBe(true);
      await expect(service.set(ref, "value")).rejects.toThrow("--env-ref " + name + "=MY_" + name);
      await expect(service.setProgram(ref, { from: "own", argv: ["/bin/echo"] })).rejects.toThrow(/opens a password store/);
      await expect(service.modify(ref, async () => ({ result: "unused" }))).rejects.toThrow(/opens a password store/);
    }
    const ref = credentialRef("BW_SESSION");
    expect(await service.unset(ref)).toBe(true);
    expect(open().keepsUnused(ref)).toBe(false);
  });

  describe("precedence — the inherited environment wins and is read-only", () => {
    it("ranks env over file over project .env over user .env", () => {
      trustFolderForTest(projectDir);
      writeFileSync(file, `${NAME}: "from-file"\n`, { mode: 0o600 });
      writeFileSync(join(projectDir, ".env"), `${NAME}=from-project\n`, { mode: 0o600 });
      writeFileSync(userEnvFile, `${NAME}=from-user\n`, { mode: 0o600 });

      expect(open({ [NAME]: "from-env" }).resolve(KEY)).toBe("from-env");
      expect(open({}).resolve(KEY)).toBe("from-file");

      rmSync(file);
      expect(open({}).resolve(KEY)).toBe("from-project");

      rmSync(join(projectDir, ".env"));
      expect(open({}).resolve(KEY)).toBe("from-user");

      rmSync(userEnvFile);
      expect(open({}).resolve(KEY)).toBeNull();
    });

    it("ignores a project .env in a folder this machine has not trusted", () => {
      writeFileSync(join(projectDir, ".env"), `${NAME}=from-project\n`, { mode: 0o600 });
      writeFileSync(userEnvFile, `${NAME}=from-user\n`, { mode: 0o600 });
      const service = open({});
      expect(service.resolve(KEY)).toBe("from-user");
      expect(service.describe(KEY).source).toBe("user-env");
      expect(service.projectEnvSkipped).toBe("not-admitted");
      // Trust granted later is picked up on the next reload, with no reopen.
      trustFolderForTest(projectDir);
      service.reload();
      expect(service.resolve(KEY)).toBe("from-project");
      expect(service.describe(KEY).source).toBe("project-env");
      expect(service.projectEnvSkipped).toBeNull();
    });

    describe("HL-24: the caller's folder-trust check decides, and every way it can fail reads nothing", () => {
      const withCheck = (check?: (dir: string) => boolean, includeDotenv?: boolean) => {
        const service = new LocalCredentialsService({ path: file, env: {}, watch: false, projectDir, userEnvPath: userEnvFile,
          ...(check === undefined ? {} : { projectEnvAdmitted: check }), ...(includeDotenv === undefined ? {} : { includeDotenv }) });
        opened.push(service);
        return service;
      };
      beforeEach(() => {
        writeFileSync(join(projectDir, ".env"), `${NAME}=from-project\n`, { mode: 0o600 });
        writeFileSync(userEnvFile, `${NAME}=from-user\n`, { mode: 0o600 });
      });

      it("no check supplied: the project layer is empty, and the store says why", () => {
        const service = withCheck();
        expect(service.resolve(KEY)).toBe("from-user");
        expect(service.projectEnvSkipped).toBe("no-check");
        // Trusting the folder would not help here, so these words do not tell a person to.
        expect(skippedProjectEnvWords(service)).toBe(`A .env file exists in this folder (${join(projectDir, ".env")}) but AMC did not read it: `
          + "the program that opened AMC's credential store gave it no folder-trust check, so it reads no project .env");
      });

      it("the check says no: empty", () => {
        const service = withCheck(() => false);
        expect(service.resolve(KEY)).toBe("from-user");
        expect(service.projectEnvSkipped).toBe("not-admitted");
      });

      it("the check throws: empty, and opening and reloading do not throw because of it", () => {
        const service = withCheck(() => { throw new Error("trust store unreadable"); });
        expect(service.resolve(KEY)).toBe("from-user");
        expect(service.projectEnvSkipped).toBe("not-admitted");
        expect(() => service.reload()).not.toThrow();
      });

      it("the check admits: the layer is read, and the check is asked about the .env's own folder on every load", () => {
        const asked: string[] = [];
        const service = withCheck(dir => { asked.push(dir); return true; });
        expect(service.resolve(KEY)).toBe("from-project");
        expect(service.projectEnvSkipped).toBeNull();
        service.reload();
        expect(asked).toEqual([projectDir, projectDir]);
      });

      it("false, then true, then reload() reads it: the verdict is never cached", () => {
        let admitted = false;
        const service = withCheck(() => admitted);
        expect(service.resolve(KEY)).toBe("from-user");
        admitted = true;
        expect(service.resolve(KEY)).toBe("from-user");
        service.reload();
        expect(service.resolve(KEY)).toBe("from-project");
      });

      it("records no reason when the dotenv layers are off or there is no project .env", () => {
        expect(withCheck(() => false, false).projectEnvSkipped).toBeNull();
        rmSync(join(projectDir, ".env"));
        expect(withCheck(() => false).projectEnvSkipped).toBeNull();
      });

      it("a trusted folder named through a symlink is judged by its real path, and so is an untrusted one", () => {
        const link = join(home, "linked-project");
        symlinkSync(projectDir, link);
        const through = (): LocalCredentialsService => {
          const service = new LocalCredentialsService({ path: file, env: {}, watch: false, projectDir: link, userEnvPath: userEnvFile, projectEnvAdmitted });
          opened.push(service);
          return service;
        };
        expect(through().resolve(KEY)).toBe("from-user");
        trustFolderForTest(projectDir);
        expect(through().resolve(KEY)).toBe("from-project");
      });

      describe("a headless host's AMC_TRUST_WORKSPACE=1 counts for the .env as it does for the folder's other files", () => {
        // A first run on a headless host: keys made, the folder listed as initialised without consent, nothing recorded.
        beforeEach(() => {
          clearAgentMarkersForTest();
          ensureSigningKeys(projectDir);
          noteFolderInitialisedWithoutConsent(projectDir);
        });
        afterEach(() => { vi.unstubAllEnvs(); });

        it("with the variable: the first load reads the .env and records the consent", () => {
          vi.stubEnv(TRUST_WORKSPACE_ENV, "1");
          expect(folderContentVerdict(projectDir).loaded).toBe(false);
          const service = open({});
          expect(service.resolve(KEY)).toBe("from-project");
          expect(service.projectEnvSkipped).toBeNull();
          expect(folderContentVerdict(projectDir)).toEqual({ loaded: true, reason: "consented" });
        });

        it("without the variable: not read", () => {
          vi.stubEnv(TRUST_WORKSPACE_ENV, "");
          const service = open({});
          expect(service.resolve(KEY)).toBe("from-user");
          expect(service.projectEnvSkipped).toBe("not-admitted");
          expect(folderContentVerdict(projectDir).loaded).toBe(false);
        });

        it("with the variable in an agent's process: not read, nothing recorded", () => {
          vi.stubEnv(TRUST_WORKSPACE_ENV, "1");
          vi.stubEnv("CLAUDECODE", "1");
          const service = open({});
          expect(service.resolve(KEY)).toBe("from-user");
          expect(service.projectEnvSkipped).toBe("not-admitted");
          expect(folderContentVerdict(projectDir).loaded).toBe(false);
        });
      });
    });

    it("treats a blank layer as absent rather than as a shadow", () => {
      writeFileSync(file, `${NAME}: "from-file"\n`, { mode: 0o600 });
      // `export AMC_TEST_API_KEY=` in a shell profile is the case that matters:
      // the variable exists, so a presence test on `in env` would let it
      // outrank a perfectly good stored key and block writes to it forever.
      const service = open({ [NAME]: "   " });
      expect(service.resolve(KEY)).toBe("from-file");
      expect(service.describe(KEY)).toEqual({ configured: true, source: "file", writable: true });
    });

    it("reads the .env shapes operators actually write", () => {
      trustFolderForTest(projectDir);
      writeFileSync(
        join(projectDir, ".env"),
        [
          "# a comment line",
          "",
          `export ${NAME}=exported-value`,
          'AMC_TEST_OTHER_KEY="quoted value" ',
          "AMC_TEST_THIRD_KEY=plain # trailing note",
          "AMC_TEST_BLANK_KEY=",
          "not a valid line at all",
          "9_STARTS_WITH_DIGIT=ignored"
        ].join("\n"),
        { mode: 0o600 }
      );
      const service = open();
      expect(service.resolve(KEY)).toBe("exported-value");
      expect(service.resolve(OTHER)).toBe("quoted value");
      expect(service.resolve(credentialRef("AMC_TEST_THIRD_KEY"))).toBe("plain");
      // Blank is absent, exactly as it is in every other layer.
      expect(service.resolve(credentialRef("AMC_TEST_BLANK_KEY"))).toBeNull();
      // A `.env` is a foreign file: lines AMC cannot read are skipped, never
      // fatal. Refusing to start because some other tool's syntax is in there
      // would make AMC's credential layer a liability to the whole repo.
      expect(service.describe(credentialRef("AMC_TEST_THIRD_KEY")).source).toBe("project-env");
    });

    it("treats an empty stored value as no entry at all", () => {
      writeFileSync(file, `${NAME}: ""\nAMC_TEST_OTHER_KEY:\n`, { mode: 0o600 });
      const service = open();
      expect(service.resolve(KEY)).toBeNull();
      expect(service.resolve(OTHER)).toBeNull();
      expect(service.describe(KEY).configured).toBe(false);
    });

    it("refuses to store an empty value instead of creating an unreadable entry", async () => {
      const service = open();
      await expect(service.set(KEY, "   ")).rejects.toBeInstanceOf(EmptyCredentialValueError);
      expect(service.resolve(KEY)).toBeNull();
    });
  });

  describe("rotation without a restart", () => {
    it("picks up an external edit through the watcher, with no reopen", async () => {
      writeFileSync(file, `${NAME}: "old-key"\n`, { mode: 0o600 });
      const service = open({}, { watch: true });
      expect(service.watching).toBe(true);
      expect(service.resolve(KEY)).toBe("old-key");

      // Someone else rotates the key: `vi ~/.config/amc/.credentials.yaml`, a
      // config-management run, a second AMC process. The service object is
      // never touched.
      writeFileSync(file, `${NAME}: "new-key"\n`, { mode: 0o600 });

      await waitFor(() => service.resolve(KEY) === "new-key");
      expect(service.resolve(KEY)).toBe("new-key");
    });

    it("sees a rotated environment variable on the very next resolve", () => {
      const env: NodeJS.ProcessEnv = { [NAME]: "old-key" };
      const service = open(env);
      expect(service.resolve(KEY)).toBe("old-key");
      // Held by reference, not copied: a supervisor that rewrites the
      // environment mid-process does not need a reload, let alone a restart.
      env[NAME] = "new-key";
      expect(service.resolve(KEY)).toBe("new-key");
    });

    it("applies its own write to the very next resolve", async () => {
      const service = open();
      expect(service.resolve(KEY)).toBeNull();
      await service.set(KEY, "written-key");
      expect(service.resolve(KEY)).toBe("written-key");
      expect(service.describe(KEY)).toEqual({ configured: true, source: "file", writable: true });
    });
  });

  describe("a home it cannot create is a degraded store, not a dead one", () => {
    // Root ignores the mode bits, so the setup would not deny anything.
    const notRoot = process.getuid === undefined || process.getuid() !== 0;

    it.skipIf(!notRoot)("still starts, and still serves the environment layer", () => {
      const sealed = join(home, "sealed");
      mkdirSync(sealed, { recursive: true, mode: 0o500 });

      // A container with a read-only HOME whose credentials all arrive through
      // the environment is a valid deployment and needs no writable store. A
      // constructor that threw here would take AMC down over a directory it
      // was never going to write to.
      const service = new LocalCredentialsService({
        path: join(sealed, "amc", ".credentials.yaml"),
        env: { [NAME]: "from-env" },
        watch: true,
        projectDir,
        userEnvPath: userEnvFile,
        // HL-24: the check every AMC caller passes; a folder is untrusted until a test trusts it.
        projectEnvAdmitted
      });
      opened.push(service);

      expect(service.resolve(KEY)).toBe("from-env");
      // Degraded honestly: it says it is not watching rather than pretending.
      expect(service.watching).toBe(false);
    });
  });

  describe("a failed reload keeps the last good snapshot", () => {
    it("keeps serving after an explicit reload throws", () => {
      writeFileSync(file, `${NAME}: "good-key"\n`, { mode: 0o600 });
      const service = open();
      expect(service.resolve(KEY)).toBe("good-key");

      writeFileSync(file, `${NAME}: broken: value\n`, { mode: 0o600 });
      expect(() => service.reload()).toThrow(CredentialsFileParseError);

      // The point of the rule: one mistyped line must not take every provider
      // offline. A store that blanked itself here would turn a typo into an
      // outage, and would report the outage as "no credentials configured".
      expect(service.resolve(KEY)).toBe("good-key");
      expect(service.describe(KEY).source).toBe("file");
    });

    it("keeps serving after the watcher observes an unparsable edit", async () => {
      writeFileSync(file, `${NAME}: "good-key"\n`, { mode: 0o600 });
      const service = open({}, { watch: true });
      expect(service.resolve(KEY)).toBe("good-key");

      writeFileSync(file, `${NAME}: broken: value\n`, { mode: 0o600 });
      await waitFor(() => service.lastReloadError !== null);

      expect(service.lastReloadError).toBeInstanceOf(CredentialsFileParseError);
      expect(service.resolve(KEY)).toBe("good-key");

      // And it recovers on its own once the file is valid again. The first
      // edit above was seen by the arming reconcile; this one needs a real
      // change event from a watch on the credentials file's directory.
      expect(fsWatchers.map((row) => row.path)).toEqual([home]);
      writeFileSync(file, `${NAME}: "fixed-key"\n`, { mode: 0o600 });
      const recovered = () => service.resolve(KEY) === "fixed-key";
      if (process.platform === "darwin") {
        // Linux (inotify) and others must deliver the event themselves. Only on
        // macOS, after a bounded wait for the real one, deliver what FSEvents owes.
        await waitFor(recovered, 1_500).catch(() => fsWatchers[0]!.watcher.emit("change", "change", ".credentials.yaml"));
      }
      await waitFor(recovered);
      expect(service.lastReloadError).toBeNull();
    });
  });

  describe("the write path edits one key and keeps everything else", () => {
    const ANNOTATED = [
      "# Managed by AMC. Every value below is a credential.",
      '_FIRST_KEY: "first-value" # rotated 2026-01-04',
      "",
      "# The provider for the staging tenant.",
      '_SECOND_KEY: "second-value"',
      ""
    ].join("\n");

    it("preserves comments and untouched keys when adding one", async () => {
      writeFileSync(file, ANNOTATED, { mode: 0o600 });
      const service = open();
      await service.set(credentialRef("_THIRD_KEY"), "third-value");

      const text = openCredentialDocument(service.paths, { AMC_VAULT_PASSPHRASE: "store-disposable-secret" }).text;
      expect(text).toContain("# Managed by AMC. Every value below is a credential.");
      expect(text).toContain("# rotated 2026-01-04");
      expect(text).toContain("# The provider for the staging tenant.");
      expect(text).toContain('_FIRST_KEY: "first-value"');
      expect(service.resolve(credentialRef("_FIRST_KEY"))).toBe("first-value");
      expect(service.resolve(credentialRef("_SECOND_KEY"))).toBe("second-value");
      expect(service.resolve(credentialRef("_THIRD_KEY"))).toBe("third-value");
    });

    it("preserves comments and untouched keys when replacing one", async () => {
      writeFileSync(file, ANNOTATED, { mode: 0o600 });
      const service = open();
      await service.set(credentialRef("_SECOND_KEY"), "rotated-value");

      const text = openCredentialDocument(service.paths, { AMC_VAULT_PASSPHRASE: "store-disposable-secret" }).text;
      expect(text).toContain("# Managed by AMC. Every value below is a credential.");
      expect(text).toContain("# rotated 2026-01-04");
      expect(text).toContain('_FIRST_KEY: "first-value"');
      expect(text).not.toContain("second-value");
      expect(service.resolve(credentialRef("_SECOND_KEY"))).toBe("rotated-value");
    });

    it("round-trips a numeric-looking value as a string, not a number", async () => {
      const service = open();
      // A store that let this come back as the number 12345 would fail its own
      // strict parse on the next read — corruption of its own entry.
      await service.set(KEY, "12345");
      expect(open().resolve(KEY)).toBe("12345");
    });

    it("keeps a multi-line value on one physical line", async () => {
      const service = open();
      const pem = "-----BEGIN KEY-----\nabc\n-----END KEY-----";
      await service.set(OTHER, pem);
      expect(open().resolve(OTHER)).toBe(pem);

      // Left to itself the stringifier writes this as a `|-` block, spreading
      // one credential across four lines. Escaped into one double-quoted
      // scalar instead, so "one line holds at most one secret" stays true —
      // which is what every position-only parse error in this store relies on
      // to be safe to print.
      const text = openCredentialDocument(service.paths, { AMC_VAULT_PASSPHRASE: "store-disposable-secret" }).text;
      expect(text).not.toContain("|-");
      expect(text.split("\n").filter((line) => line.includes("BEGIN KEY"))).toHaveLength(1);
    });

    it("reports whether an unset removed anything", async () => {
      const service = open();
      await service.set(KEY, "written-key");
      expect(await service.unset(KEY)).toBe(true);
      expect(service.resolve(KEY)).toBeNull();
      expect(await service.unset(KEY)).toBe(false);
    });

    it("patches the file on disk, not the copy it read at boot", async () => {
      const service = open();
      await service.set(KEY, "mine");

      // A second writer must be preserved when the first writer has an older snapshot.
      const second = open();
      await second.set(credentialRef("AMC_TEST_EXTERNAL_KEY"), "theirs");
      expect(readFileSync(file, "utf8").includes("theirs")).toBe(false);
      await service.set(OTHER, "also-mine");

      const reopened = open();
      expect(reopened.resolve(credentialRef("AMC_TEST_EXTERNAL_KEY"))).toBe("theirs");
      expect(reopened.resolve(KEY)).toBe("mine");
      expect(reopened.resolve(OTHER)).toBe("also-mine");
    });

    it("creates the store owner-only, directory included", async () => {
      const nestedHome = join(home, "nested", "amc");
      const service = new LocalCredentialsService({
        path: join(nestedHome, ".credentials.yaml"),
        env: { AMC_VAULT_PASSPHRASE: "store-disposable-secret" },
        watch: false,
        projectDir,
        userEnvPath: userEnvFile,
        // HL-24: the check every AMC caller passes; a folder is untrusted until a test trusts it.
        projectEnvAdmitted
      });
      opened.push(service);
      await service.set(KEY, "written-key");

      expect(statSync(join(nestedHome, ".credentials.yaml")).mode & 0o777).toBe(0o600);
      expect(statSync(nestedHome).mode & 0o777).toBe(0o700);
    });
  });

  describe("writes serialise, in this process and across processes", () => {
    it("waits for the cross-process lock and gives up loudly", async () => {
      // Stand in for another AMC process holding the lock: the same hardlink
      // protocol, owned by a live pid so the stale-lock reaper cannot claim it.
      const contendersDir = join(home, ".credentials-locks");
      mkdirSync(contendersDir, { recursive: true });
      const token = randomUUID();
      const contender = join(contendersDir, `${token}.json`);
      writeFileSync(
        contender,
        JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() }),
        { mode: 0o600 }
      );
      const lockPath = join(home, ".credentials.lock");
      linkSync(contender, lockPath);

      const service = open({}, { lockTimeoutMs: 120 });
      await expect(service.set(KEY, "written-key")).rejects.toBeInstanceOf(ControlFileLockError);
      // Nothing was written while the lock was held elsewhere.
      expect(service.resolve(KEY)).toBeNull();

      unlinkSync(lockPath);
      unlinkSync(contender);
      await service.set(KEY, "written-key");
      expect(service.resolve(KEY)).toBe("written-key");
    });

    it("keeps the queue usable after a QUEUED write rejects", async () => {
      const env: NodeJS.ProcessEnv = {};
      const service = open(env);

      // This rejection happens inside the queued operation, not at the door,
      // so it really does land on the queue's tail.
      const queued = service.set(KEY, "will-be-shadowed");
      env[NAME] = "from-env";
      await expect(queued).rejects.toBeInstanceOf(ShadowedWriteError);
      delete env[NAME];

      // A queue whose tail carried the rejection would fail every later write
      // with someone else's error — one bad call taking the store down.
      await service.set(OTHER, "other-value");
      expect(service.resolve(OTHER)).toBe("other-value");
    });

    it("applies concurrent writes in submission order without losing either", async () => {
      const service = open();
      await Promise.all([
        service.set(KEY, "first-write"),
        service.set(OTHER, "second-write"),
        service.set(KEY, "third-write")
      ]);

      const reopened = open();
      expect(reopened.resolve(KEY)).toBe("third-write");
      expect(reopened.resolve(OTHER)).toBe("second-write");
    });
  });
});
