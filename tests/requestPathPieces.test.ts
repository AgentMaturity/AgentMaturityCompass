import { join, sep } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { STORE_ID_REFUSED } from "../src/utils/pathSafety.js";
import { enc, storeIdFixture } from "./helpers/storeIdFixture.js";

// Studio looks at the pieces of a request's address once, before any route reads an id from it.
const fixture = storeIdFixture();
afterEach(() => fixture.cleanUp());

const REFUSED = { error: STORE_ID_REFUSED, code: "BAD_INPUT" };
const steps = [join("..", "name"), `name${sep}..${sep}other`, `name\\..\\other`, `${sep}name`, "\\name", "name\0"];

describe("the pieces of a request's address", () => {
  test("a piece that is a way through folders gets the same 400 on every kind of route, signed in or not", async () => {
    const f = await fixture.studio();
    for (const step of steps) {
      const routes = [`/agents/${enc(step)}/status`, `/org/nodes/${enc(step)}`, `/api/v1/evidence/episodes/${enc(step)}`,
        `/bridge/gemini/v1beta/models/${enc(step)}:generateContent`, `/console/${enc(step)}`, `/not-a-route/${enc(step)}`];
      for (const route of routes) {
        const open = await fetch(`${f.url}${route}`);
        expect([open.status, await open.json()], route).toEqual([400, REFUSED]);
        expect(open.headers.get("x-content-type-options"), route).toBe("nosniff");
      }
      const signedIn = await f.get(routes[0]!);
      expect([signedIn.status, JSON.parse(signedIn.text)], routes[0]).toEqual([400, REFUSED]);
    }
  }, 120_000);

  test("names with a separator inside, dots, colons and spaces reach their route", async () => {
    const f = await fixture.studio();
    for (const name of [join("eu", "team"), "v1.2..3", "registry:local:plugin", "a name", "..name", "50%"]) {
      const answer = await f.get(`/org/nodes/${enc(name)}`);
      expect(answer.text, name).not.toContain(STORE_ID_REFUSED);
      expect(answer.status, `${name} ${answer.text}`).toBe(404);
    }
    const model = await fetch(`${f.url}/bridge/gemini/v1beta/models/${enc(join("models", "gemini-pro"))}:generateContent`, { method: "POST", body: "{}" });
    expect(await model.text()).not.toContain(STORE_ID_REFUSED);
    expect((await f.get("/agents/default/status")).status).toBe(200);
  }, 120_000);

  test("an address that cannot be decoded is the caller's mistake, not a fault of the server", async () => {
    const f = await fixture.studio();
    for (const route of ["/org/nodes/%zz", "/agents/%zz/status"]) {
      const answer = await f.get(route);
      expect([answer.status, JSON.parse(answer.text)], route).toMatchObject([400, REFUSED]);
    }
  }, 120_000);
});
