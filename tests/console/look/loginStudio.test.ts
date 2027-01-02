/// <reference types="node" />
import { expect, test, vi } from "vitest";
import { issueStartCode } from "../../../src/auth/startCodes.js";
import { authenticatorCode } from "../../../src/auth/totp.js";
import { studio } from "../../front/studio.js";

interface Identity { thisComputer?: boolean; account?: boolean; userId: string; roles: string[] }

test("the page client exchanges a link and names the same person through Studio's phone challenge", async () => {
  const f = await studio();
  const send = globalThis.fetch;
  const jar = new Map<string, string>();
  const paths: string[] = [];
  try {
    const location = new URL(f.base + "/console/chat#start=" + await issueStartCode(f.workspace, "chat"));
    vi.stubGlobal("window", { location, history: {
      replaceState: (_state: unknown, _title: string, path: string) => { location.href = new URL(path, f.base).href; }
    } });
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (typeof path !== "string" || !path.startsWith("/auth/")) return send(path, init);
      paths.push(path);
      const headers = new Headers(init.headers);
      headers.set("origin", f.base);
      headers.set("cookie", [...jar.values()].join("; "));
      const response = await send(f.base + path, { ...init, headers });
      for (const value of response.headers.getSetCookie()) jar.set(value.split("=")[0]!, value.split(";")[0]!);
      return response;
    });
    const api = await import("../../../src/console/assets/api.js");
    const person = await api.whoami() as Identity | null;
    expect(paths).toEqual(["/auth/start", "/auth/me"]);
    expect(location.hash.length).toBe(0);
    if (!person) throw new Error("Chat did not open.");
    expect(person.thisComputer).toBe(true);
    expect(person.account).toBe(false);
    expect(await api.firstOwnerStatus()).toBe("command");
    const setupCode = await issueStartCode(f.workspace, "owner");
    const result = await api.login({ username: "alex", password: crypto.randomUUID(), setupCode });
    expect(result?.check).toBe(true);
    const prompt = await api.checkOwner();
    expect(prompt.step).toBe("enroll");
    expect(prompt.recoveryCodes.length).toBe(8);
    const response = await api.checkOwner({ oneTimeCode: authenticatorCode(prompt.manualKey, Date.now()) });
    expect(response.ok).toBe(true);
    const full = await api.whoami() as Identity | null;
    if (!full) throw new Error("Studio did not finish the sign-in.");
    expect(full.userId).toBe(person.userId);
    expect(full.roles).toContain("OWNER");
    expect(paths.slice(3)).toEqual(["/auth/first-owner", "/auth/login", "/auth/owner-check", "/auth/owner-check", "/auth/me"]);
  } finally {
    vi.unstubAllGlobals();
    await f.close();
  }
}, 120000);
