import { afterEach, expect, test, vi } from "vitest";


afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

function page(path: string, hash: string) {
  const location = new URL("http://127.0.0.1:48987/console/" + path + "?next=chat" + hash);
  const history = { replaceState: (_state: unknown, _title: string, url: string) => { location.href = new URL(url, location).href; } };
  vi.stubGlobal("window", { location, history });
  return location;
}

test("the first API reads and a download wait behind exactly one exchange with a clean URL", async () => {
  const code = crypto.randomUUID().replaceAll("-", "");
  const location = page("chat", "#start=" + code);
  const paths: string[] = [];
  let resume = () => {};
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  vi.stubGlobal("fetch", async (path: string, options: RequestInit) => {
    paths.push(path);
    if (path === "/auth/start") {
      expect(location.hash.length).toBe(0);
      expect(options.credentials).toBe("same-origin");
      expect(options.redirect).toBe("error");
      expect(options.method).toBe("POST");
      expect(options.body === JSON.stringify({ code })).toBe(true);
      await waiting;
    }
    return Response.json({ ok: true }, { status: path === "/download" ? 403 : 200 });
  });
  const api = await import("../../../src/console/assets/api.js");
  const calls = [api.whoami(), api.apiGet("/status"), api.apiDownload("/download").catch(() => null)];
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(paths).toEqual(["/auth/start"]);
  resume();
  await Promise.all(calls);
  expect(paths.slice(1).sort()).toEqual(["/auth/me", "/download", "/status"]);
  expect(location.search).toBe("?next=chat");
});

test("the owner code is handed to the form just once, never to start", async () => {
  const code = crypto.randomUUID().replaceAll("-", "");
  const location = page("login", "#owner=" + code);
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const mod = await import("../../../src/console/assets/startCode.js");
  expect(location.hash.length).toBe(0);
  expect(mod.takeOwnerCode() === code).toBe(true);
  expect(mod.takeOwnerCode()).toBe("");
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([403, 429, 500])("failure %s never retries, redirects or signs anyone out", async status => {
  const location = page("chat", "#start=" + crypto.randomUUID().replaceAll("-", ""));
  const request = vi.fn(async () => Response.json({ ok: false }, { status }));
  vi.stubGlobal("fetch", request);
  const { startReady } = await import("../../../src/console/assets/startCode.js");
  expect(await startReady).toBe(status === 429 ? "limited" : status === 403 ? "linkDone" : "requestFailed");
  expect(location.hash.length).toBe(0);
  expect(request).toHaveBeenCalledTimes(1);
});

test("even a malformed link is removed without transmitting it", async () => {
  const location = page("chat", "#start=bad&more");
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect(await (await import("../../../src/console/assets/startCode.js")).startReady).toBe("linkDone");
  expect(location.hash.length).toBe(0);
  expect(fetcher).not.toHaveBeenCalled();
});

test.each(["#next=chat&start=", "#other&owner=", "#%73tart="])("a mixed or encoded setup fragment is discarded (%s)", async prefix => {
  const location = page("login", prefix + crypto.randomUUID().replaceAll("-", ""));
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const mod = await import("../../../src/console/assets/startCode.js");
  expect(location.hash.length).toBe(0);
  expect(mod.takeOwnerCode().length).toBe(0);
  expect(await mod.startReady).toBe("linkDone");
  expect(fetcher).not.toHaveBeenCalled();
});
