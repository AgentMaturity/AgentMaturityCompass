import { expect, test, vi } from "vitest";
import { population, signInName, password, where } from "../../../src/console/assets/people/facts.js";
import { person, checkView, states } from "./selfChecks.js";
import { view } from "../../../src/console/assets/people/view.js";
import { acts } from "../../../src/console/assets/people/acts.js";
import { invite, ticket, reset, editRoles, instructions } from "../../../src/console/assets/people/forms.js";

const HERE = "http://127.0.0.1:3212/console/login";
const users = Array.from({ length: 100 }, (_, i) => ({ ...person, username: "person" + i, status: "ACTIVE" }));
test("the invitation offers an operator a chat, not a second vote", () => {
  expect(String(invite())).toContain('id="operator"');
  expect(String(invite())).toContain("Chats with AIs and gives agents work.");
  expect(String(ticket({ user: { username: "ines", workspaceRoles: ["OPERATOR"] } }, null, HERE))).toContain("Open Chat");
  expect(String(invite())).toContain("Reads the pages. Changes nothing.");
  const viewer = String(ticket({ user: { username: "vera", workspaceRoles: ["VIEWER"] } }, null, HERE));
  expect(viewer).toContain("Tell them to sign in. They can look at the agents and the records.");
  expect(viewer).not.toContain("Add vera to a job");
});

test("count active accounts only, and never infer zero from missing data", () => {
  expect(population(null, null)).toBe("AMC cannot say how many people can sign in.");
  expect(population(null, 2)).toBe("Two people.");
  expect(population([])).toBe("No active accounts.");
  expect(population([{ status: "REVOKED" }, users[0]])).toBe("You are alone here.");
  expect(population(users)).toBe("100 people.");
  expect(signInName("Rósa Lind")).toBe("rosa.lind");
  expect(where("127.0.0.1")).toContain("this computer");
  expect(where("0.0.0.0")).toContain("address");
  expect(where(null)).toContain("cannot tell");
});
test("a suggested password uses four groups without look-alikes", () => {
  expect(password()).toMatch(/^[a-hjkmnp-z2-9]{5}(-[a-hjkmnp-z2-9]{5}){3}$/);
});

test("people, including withdrawn accounts, cannot add markup or acquire actions through a name", () => {
  for (const state of states) checkView(view({ me: person, users, ...state }), "users", acts);
  const solo = checkView(view({ me: person, users: [{ ...person, status: "ACTIVE" }] }), "users", acts);
  expect(solo.match(/class="y-chair y-free/g)).toHaveLength(2);
  expect(solo).toContain("&lt;b&gt;");
  expect(solo).not.toContain("New password");
  for (const roles of [["VIEWER"], ["APPROVER"], ["AUDITOR"], ["OPERATOR"]]) {
    const text = String(view({ me: { ...person, roles }, users }));
    expect(text).not.toMatch(/person99|Change role|Take out|Invite someone/);
    expect(text).toContain("An owner can see who is here.");
  }
  expect(String(view({ me: person, readOnly: true, users }))).not.toMatch(/Change role|Take out|Invite someone/);
  expect(String(view({ me: person, users: null }))).toContain("cannot read");
  expect(String(view({ me: person, users: [{ ...person, status: "REVOKED" }] }))).toContain("Taken out");
});

test("the invitation, ticket, role and password steps escape data", () => {
  const result = ticket({ user: { ...person, fullName: "Ines <i>" }, firstPassword: "<b>" }, null, HERE);
  for (const form of [invite(), result, reset(person.username), editRoles(person)]) {
    const text = String(form);
    expect(text).not.toMatch(/undefined|null|<b>|NaN/);
    for (const [field] of text.matchAll(/<input\b[^>]*>/g)) expect(field).toMatch(/id="[^"]+".*name="[^"]+"/);
    for (const [, act] of text.matchAll(/data-act="([^"]+)"/g)) expect(act!.startsWith("amc-") || Object.hasOwn(acts, act!)).toBe(true);
  }
  expect(String(result)).toContain("Ines &lt;i&gt; can sign in now");
  expect(String(result)).toContain("&lt;b&gt;");
});

test("the address goes out only when another computer can open it, also when the check of the address ends late", () => {
  const desk = "http://desk/console/login", net = { networks: [{ cidr: "10.1.0.0/16", address: "10.1.0.7" }], chosen: ["10.1.0.0/16"], now: { on: true, port: 3212, pairing: true }, waits: false };
  const say = (devices: object | null | undefined, address: string) => String(instructions(devices as never, address));
  expect(say(undefined, desk)).toContain("Checking the address");
  // This window came by a name of its own, so others reach it by that name too.
  expect(say(null, desk)).toContain(desk);
  for (const address of [HERE, "http://localhost:3212/console/login", "http://[::1]:3212/console/login"]) {
    expect(say(null, address)).not.toContain("Copy the address");
    expect(say(net, address)).toMatch(/http:\/\/10\.1\.0\.7:3212\/console\/login[^]*Make a code in Settings/);
    expect(say({ ...net, now: { on: false } }, address)).toContain("This AMC opens on this computer only.");
    expect(say({ ...net, waits: true }, address)).toContain("counts after you close AMC and open it again");
  }
});

test("only signed rules describe the bigger changes and a name for signatures is escaped", () => {
  const two = { state: "signed", kinds: { WRITE_HIGH: { votes: 2, roles: ["OWNER"], twoPeople: true, minutes: 15 } } };
  const pair = users.slice(0,2).map(user => ({ ...user, fullName: "<b>A</b>" }));
  const text = checkView(view({ me: person, users: pair, policy: two }), "users", acts);
  expect(text).toContain("Two people say yes to bigger changes.");
  expect(text).toContain("&lt;b&gt;A");
  expect(text).not.toContain("Rules in AMC’s own words");
  expect(text).toContain("Change role");
  expect(text).toContain("Take out");
  expect(String(view({ me: person, users: pair, policy: { ...two, state: "missing" } }))).not.toContain("Two people say yes");
});

test.each([
  [true, false, true, "http://10.0.0.9:9999/console/chat?chat=one"],
  [true, true, true, "after you close AMC and open it again"],
  [false, true, true, "after you close AMC and open it again"],
  [true, false, false, "no address for another computer"],
  [false, false, true, "opens on this computer only"]
] as const)("an invitation describes network on %s, waiting %s, present %s", (on, waits, present, words) => {
  const devices = { now: { on, port: 9999, pairing: true }, waits, chosen: ["lan"], networks: present ? [{ cidr: "lan", address: "10.0.0.9" }] : [] };
  const page = String(instructions(devices, "http://localhost/console/chat?chat=one"));
  expect(page).toContain(words);
  expect(page.includes("10.0.0.9")).toBe(on && !waits && present);
  expect(page).toContain("./settings#devices");
});

test("an invitation without device details uses the address of this window", () => {
  const url = "http://office.local/console/login";
  expect(String(instructions(null, url))).toContain(url);
  expect(String(instructions(null, "http://localhost/console/login"))).toContain("On this computer,");
});

test("People identifies an account waiting for its own password", () => {
  const roster = [{ ...person, username: "guest", status: "ACTIVE", passwordFrom: "owner" }, ...users];
  expect(String(view({ me: person, users: roster })).match(/No own password yet/g)).toHaveLength(1);
});

test.each([[2, 1, true], [2, 0, false], [3, 1, false], [2, null, false]] as const)(
  "removing one of %i people explains the effect on %s plans", async (count, plans, warned) => {
    const api = await import("../../../src/console/assets/api.js");
    const ask = vi.fn<(title: string, words: string) => void>();
    const load = vi.spyOn(api, "apiNativeRequest");
    if (plans === null) load.mockRejectedValue(new Error("No plans available"));
    else load.mockResolvedValue({ items: Array.from({ length: plans }, () => ({})) });
    try {
      await acts.revoke("guest", null, { state: { users: users.slice(0, count) }, ask });
      expect(ask).toHaveBeenCalledOnce();
      const words = ask.mock.calls[0]![1];
      expect(words).toContain("The records stay.");
      expect(words.includes("The agents you have now go on as they are.")).toBe(warned);
      expect(words.includes("The next change of a plan still needs a yes from somebody else.")).toBe(warned);
      expect(load).toHaveBeenCalledTimes(count === 2 ? 1 : 0);
      if (count === 2) expect(load).toHaveBeenCalledWith("/api/v1/a4/inbox");
    } finally { load.mockRestore(); }
  });

test("the invitation asks for network devices and keeps a local address when they cannot be read", async () => {
  const api = await import("../../../src/console/assets/api.js");
  const devices = vi.spyOn(api, "apiNativeRequest").mockRejectedValue(new Error("No network information"));
  const form = { addEventListener: vi.fn() };
  vi.stubGlobal("document", { getElementById: () => ({ form, addEventListener: vi.fn() }) });
  const set = vi.fn<(state: { addressCheck: Promise<unknown> }) => void>();
  try {
    acts.openInvite(null, null, { state: { users }, show: vi.fn(), set });
    expect(devices).toHaveBeenCalledExactlyOnceWith("/api/v1/account/network/devices");
    const answer = await set.mock.calls[0]![0].addressCheck;
    expect(answer).toBeNull();
    expect(String(instructions(answer, HERE))).toContain("On this computer,");
  } finally { devices.mockRestore(); vi.unstubAllGlobals(); }
});

test("Invite someone reads the plans once and separates the agents already set up from unfinished ones", async () => {
  const items = [
    { stage: "assemble", name: "Permits", worksHere: true },
    { stage: "aspire", name: "Visits", worksHere: false },
    { stage: "retired", name: "Invoices", worksHere: false }
  ];
  const agents = { isConnected: true, innerHTML: "" };
  const input = { form: { addEventListener() {} }, addEventListener() {} };
  const read = vi.fn(async (_path: string) => Response.json({ ok: true, data: { items } }));
  vi.stubGlobal("window", { location: { pathname: "/console/users" } });
  vi.stubGlobal("document", { querySelector: () => null, getElementById: (id: string) => id === "yAgents" ? agents : input });
  vi.stubGlobal("fetch", read);
  try {
    acts.openInvite(null, null, { state: { users: [users[0]] }, show() {}, set() {} });
    await vi.waitFor(() => expect(agents.innerHTML).toContain("Set up already: <strong>Permits</strong>"));
    expect(agents.innerHTML).toContain("Not finished yet: <strong>Visits</strong>");
    expect(agents.innerHTML).not.toContain("Invoices");
    expect(read.mock.calls.filter(([url]) => String(url).endsWith("/api/v1/a4/inbox"))).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
