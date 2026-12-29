import { afterEach, expect, test, vi } from "vitest";
import { acts } from "../../src/console/assets/people/acts.js";
import { answers, editRoles, ends, invite, more, rename, reset, stepOff, ticket } from "../../src/console/assets/people/forms.js";
import { view } from "../../src/console/assets/people/view.js";

const me = { userId: "one", username: "director", status: "ACTIVE", roles: ["OWNER"], issuedTs: 1, nativeCsrfToken: "visit" };
const guest = { username: "guest.2", fullName: "Guest & Co", status: "ACTIVE", roles: ["APPROVER"], secondStep: true,
  lent: { for: "reader", roles: ["AUDITOR"], untilTs: Date.now() } };
const reader = { username: "reader", status: "ACTIVE", roles: ["AUDITOR"] };
const users = [me, guest, reader, { ...reader, username: "alumni", status: "REVOKED" }];
afterEach(() => { vi.unstubAllGlobals(); });

test("People and roles marks names for the cover and keeps the roles and account controls separate", () => {
  const page = String(view({ me, users, selected: guest.username, signIn: { hours: 8 } }));
  expect(page).toContain('<span data-named>Guest &amp; Co</span>');
  expect(page).toContain('<strong data-named>Guest &amp; Co</strong>');
  expect(page).toMatch(/<td data-named>guest\.2<\/td><td data-named>Guest &amp; Co<\/td>\s*<td>Approver/);
  expect(page).toContain('<td data-named>alumni</td><td>Not set</td>');
  expect(page).toContain('for <bdi data-named>reader</bdi>');
  expect(page).toContain('Take <bdi data-named>guest.2</bdi> out');
  expect(page).toContain('data-act="reset" data-val="guest.2"');
  expect(page).toContain("Active, second step");
  expect(String(view({ me: reader, users }))).not.toContain("guest.2");
});

test("People marks account names in forms while each choice keeps its real value", () => {
  const forms = [reset(guest.username), stepOff(guest.username), rename(guest), more(guest, { mine: false, away: [] }),
    ends(guest), answers(guest, []), answers(guest, [reader]), editRoles(guest)];
  for (const form of forms) {
    const text = String(form);
    expect(text).toContain('<bdi data-named>guest.2</bdi>');
    expect(text.replace(/<bdi data-named>[^<]+<\/bdi>|<[^>]+>/g, "")).not.toContain("guest.2");
  }
  expect(String(answers(guest, [reader]))).toContain('<option data-named value="reader">reader</option>');
  const inputs = [invite(), editRoles(), rename(guest)].join("");
  for (const id of ["yLogin", "yName", "addName", "addFullName", "newFullName"]) {
    expect(inputs).toContain(`id="${id}" data-named`);
  }
  const slip = String(ticket({ user: guest }, null, "http://localhost/console/login"));
  expect(slip).toContain("<strong data-named>guest.2</strong>");
  expect(slip).toContain("<h2 data-named>Guest &amp; Co can sign in now</h2>");
});

test("a removal names the chosen account on the buttons and keeps the warning readable", async () => {
  const ask = vi.fn();
  await acts.revoke(guest.username, null, { state: { users }, ask });
  const [title, words, buttons] = ask.mock.calls[0]!;
  expect([title, words].join(" ")).not.toContain("guest.2");
  expect(words).toContain("This cannot be undone.");
  expect(String(buttons)).toContain('data-act="remove" data-val="guest.2"');
  expect(String(buttons)).toContain('Take <bdi data-named>guest.2</bdi> out');
  expect(String(buttons)).toContain('Keep <bdi data-named>guest.2</bdi>');
});

function people() {
  const state = { me, users, selected: "", message: "", addressCheck: Promise.resolve(null) };
  const update = (change: object) => Object.assign(state, change);
  const api = { state, me, set: update, draw: update, shut: vi.fn(), say: vi.fn(), show: vi.fn(), toast: vi.fn() };
  const location = new URL("http://localhost/console/users");
  vi.stubGlobal("window", { location });
  vi.stubGlobal("location", location);
  const root = { dataset: {} as Record<string, string> };
  const password = { value: "", type: "password" };
  vi.stubGlobal("document", { documentElement: root, querySelector: () => null, getElementById: () => password });
  const posts: string[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (init.method === "POST") posts.push(path);
    if (path === "/auth/me") return Response.json(me);
    if (path === "/users") return Response.json({ users });
    if (path === "/api/v1/a4/people") return Response.json({ ok: true, data: { user: guest, firstPassword: crypto.randomUUID() } });
    return Response.json({ ok: true, data: { workspace: { readOnly: false }, fullName: guest.fullName } });
  });
  vi.stubGlobal("FormData", class extends FormData {
    constructor({ fields }: { fields: Record<string, string> }) {
      super();
      for (const [name, value] of Object.entries(fields)) this.set(name, value);
    }
  });
  return { api, posts, root };
}

test("each account action opens the selected person's form with the name marked", () => {
  const { api } = people();
  acts.who(guest.username, null, api);
  expect(api.state.selected).toBe(guest.username);
  for (const open of [acts.stepOff, acts.rename, acts.more, acts.ends, acts.answers, acts.roles, acts.reset]) {
    api.show.mockClear();
    open(guest.username, null, api);
    expect(String(api.show.mock.calls[0]![0])).toContain("<bdi data-named>guest.2</bdi>");
  }
  acts.more(reader.username, null, api);
  expect(String(api.show.mock.calls.at(-1)![0])).toContain("<bdi data-named>guest.2</bdi> until");
});

test("an invitation keeps the typed name and the suggested login in covered fields", () => {
  const { api } = people();
  const login = { addEventListener: vi.fn(), value: "" }, name = { addEventListener: vi.fn() };
  const field = { form: { addEventListener: vi.fn() } };
  vi.stubGlobal("document", { querySelector: () => null, getElementById: (id: string) =>
    id === "yName" ? name : id === "yLogin" ? login : field });
  acts.invite(null, null, api);
  expect(String(api.show.mock.calls[0]![0])).toContain('id="yLogin" data-named');
  const typeName = name.addEventListener.mock.calls[0]![1];
  typeName({ target: { value: "Alex Grey" } });
  expect(login.value).toBe("alex.grey");
  login.value = "a.grey";
  login.addEventListener.mock.calls[0]![1]();
  typeName({ target: { value: "Alex Gray" } });
  expect(login.value).toBe("a.grey");
  acts.add(null, null, api);
  expect(String(api.show.mock.calls[1]![0])).toContain('id="addName" data-named');
});

test("role review marks the person and the cover holds the change until the owner can see the name", async () => {
  const { api, posts, root } = people();
  const button = { innerHTML: "" };
  const form = { dataset: {}, fields: { roles: "AUDITOR" }, querySelector: () => button };
  await acts.saveRoles(guest.username, form, api);
  expect(button.innerHTML).toContain("Replace roles for <bdi data-named>guest.2</bdi> with Auditor");
  root.dataset.covered = "";
  await acts.saveRoles(guest.username, form, api);
  expect(posts).toEqual([]);
  expect(api.toast.mock.calls[0]![0]).toContain("Uncover");
  delete root.dataset.covered;
  await acts.saveRoles(guest.username, form, api);
  expect(posts).toEqual(["/users/roles"]);
  expect(String(api.state.message)).toContain("<bdi data-named>guest.2</bdi> now has these roles.");
  await acts.saveRoles("", { ...form, fields: { username: guest.username, roles: "AUDITOR" } }, api);
  expect(api.toast.mock.calls.at(-1)![0]).toContain("That name is taken.");
  await acts.saveRoles("", { ...form, fields: { username: "new", fullName: "Lee <local>", roles: "AUDITOR" } }, api);
  expect(button.innerHTML).toContain("Add <bdi data-named>Lee &lt;local&gt; (new)</bdi>");
  expect(posts).toEqual(["/users/roles"]);
});

test("the page can cover a name in the invitation, a change and its result", async () => {
  const { api, posts } = people();
  await acts.create(null, { fields: { username: guest.username, display: guest.fullName } }, api);
  expect(String(api.state.message)).toContain("<bdi data-named>Guest &amp; Co</bdi> is invited.");
  const fields = { until: "2030-03-01", who: reader.username, roles: "AUDITOR" };
  for (const action of [acts.saveEnds, acts.endsNever, acts.saveAnswers, acts.lentEnd]) {
    await action(guest.username, { fields }, api);
    expect(String(api.state.message)).toContain("<bdi data-named>guest.2</bdi>");
    if (action === acts.saveAnswers) expect(String(api.state.message)).toContain("<bdi data-named>reader</bdi> answers for");
  }
  for (const action of [acts.saveRename, acts.saveStepOff, acts.savePassword]) {
    const inputs = { "#newFullName": { value: guest.fullName }, "#phoneCode": { value: "0".repeat(6) },
      "#phoneStep": { hidden: false }, "#newPassword": { value: crypto.randomUUID() } };
    await action(guest.username, { querySelector: (id: keyof typeof inputs) => inputs[id] }, api);
    expect(inputs["#phoneCode"].value).toBe("");
    expect(String(api.state.message)).toMatch(/<bdi data-named>[^<]*guest\.2/);
  }
  await acts.remove(guest.username, null, api);
  expect(String(api.state.message)).toBe("<bdi data-named>guest.2</bdi> is out.");
  expect(posts).toEqual(["/api/v1/a4/people", "/api/v1/account/ends", "/api/v1/account/ends", "/api/v1/account/lent",
    "/api/v1/account/lent", "/api/v1/account/name-for-signatures", "/api/v1/account/second-step/off", "/users/password", "/users/revoke"]);
});
