import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import { studio } from "./studio.js";
import { issueStartCode } from "../../src/auth/startCodes.js";

test("the first person connects an AI, only the saving session can change its key", async () => {
  vi.stubEnv("TOGETHER_API_KEY", undefined);
  const f = await studio();
  try {
    const path = "/api/v1/a4/connections/";
    const signIn = async () => {
      const start = await f.post("/auth/start", { code: await issueStartCode(f.workspace, "chat") });
      expect(start.status).toBe(200);
      const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
      const me = await (await fetch(f.base + "/auth/me", { headers: { cookie } })).json() as { nativeCsrfToken: string };
      return { cookie, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": me.nativeCsrfToken };
    };
    const a = await signIn();
    expect((await f.post(path + "chatgpt", {action:"status"}, a)).status).toBe(200);
    const key = (headers: typeof a, action: string) => f.post(path + "keys",
      { action, provider: "together", confirmed: true, ...(action === "save" && {key: randomUUID()}) }, headers);
    expect((await key(a, "save")).status).toBe(200);
    expect((await key(a, "save")).status).toBe(200);
    expect((await key(a, "remove")).status).toBe(200);
    expect((await key(a, "save")).status).toBe(200);
    const b = await signIn();
    for (const action of ["save","remove"]) {
      const response = await key(b, action);
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("ACCOUNT_NEEDED");
    }
    expect((await key(a, "remove")).status).toBe(401);
  } finally { await f.close(); }
}, 300000);
