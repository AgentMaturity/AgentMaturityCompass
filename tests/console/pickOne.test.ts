import { afterEach, expect, test, vi } from "vitest";
import { pickOne, pickTeam } from "../../src/console/assets/pickOne.js";

const io = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../../src/console/assets/api.js", () => ({ apiGet: io.get, apiPost: io.post, applyRoleGates: vi.fn() }));
vi.mock("../../src/console/assets/look/tool.js", () => ({ startTool: (main: () => Promise<void>) => main() }));

class Field extends EventTarget {
  value = "";
  textContent = "";
  innerHTML = "";
  required = false;
  disabled = false;
  dataset = { roles: "OWNER" };
  previousPick?: Field;
  children: Field[] = [];
  classList = { add: vi.fn(), remove: vi.fn() };
  closest() { return this; }
  before = vi.fn();
  append(...nodes: Field[]) { this.children.push(...nodes); }
  replaceChildren(_label: string, select: Field) { this.children = [select]; }
  get select() { return this.previousPick!.children[0]!; }
  get input() { return this as unknown as HTMLInputElement; }
  choose(value: string) {
    this.value = value;
    this.dispatchEvent(new Event("change"));
  }
}

function page() {
  const fields = new Map<string, Field>();
  const at = (id: string) => {
    if (!fields.has(id)) fields.set(id, new Field());
    return fields.get(id)!;
  };
  vi.stubGlobal("document", { addEventListener: vi.fn(), createElement: () => new Field(), getElementById: at, body: { dataset: { page: "operator-plan" } } });
  return at;
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

test("a list with no teams explains why and keeps a typed ID when the teams arrive", async () => {
  const field = page()("team");
  field.required = true;
  io.get.mockResolvedValueOnce({ tree: [] });
  await pickTeam(field.input);
  expect(field.select.disabled).toBe(true);
  expect(field.select.children[0]?.textContent).toBe("No team is set up yet");
  field.value = " typed ";
  field.dispatchEvent(new Event("input"));
  expect(field.select).toMatchObject({ value: "typed", disabled: false, required: true, dataset: { roles: "OWNER" } });
  let arrive!: (answer: unknown) => void;
  io.get.mockReturnValueOnce(new Promise(resolve => { arrive = resolve; }));
  const asked = pickTeam(field.input);
  expect(field.value).toBe(""); // the page asks for a new list when another choice changed, so the ID from before no longer fits
  field.value = "typed";
  field.dispatchEvent(new Event("input"));
  arrive({ tree: [{ nodeId: "z", name: "West" }, { nodeId: "a", name: "East" }] });
  await asked;
  expect(field.select.value).toBe("typed");
  expect(field.select.children.map(option => option.textContent)).toEqual(["Choose one", "West", "East", "The one you typed"]);
  expect(field.before).toHaveBeenCalledOnce();
  const changed = vi.fn();
  field.addEventListener("change", changed);
  field.select.choose("z");
  expect(field.value).toBe("z");
  expect(changed).toHaveBeenCalledOnce();
});

test("a list shows the given dates and order and starts with the entered value", () => {
  const field = page()("release");
  field.value = "a";
  pickOne(field.input, "Release", [{ value: "b", name: "Later", at: 2000, when: "until" }, { value: "a", name: "Earlier", at: 1000 }], "None");
  expect(field.select.value).toBe("a");
  expect(field.select.children[1]?.textContent).toMatch(/^until .+ · Later$/);
  expect(field.select.children[2]?.textContent).toMatch(/ · Earlier$/);
});

test("Plans offers the newest plan first and sends the approval for the newly chosen agent", async () => {
  const at = page(), plan = at("activatePlan"), approval = at("activateApproval");
  plan.value = "next";
  const plans = ["first", "next"].map((planDigest, index) => ({
    planDigest, compiledAt: `2026-12-${21 + index}T12:00:00Z`, status: "READY", signature: "verified",
    source: { kind: "a4", agentId: planDigest, revisionNo: index + 1 }
  }));
  io.get.mockImplementation(async (url: string) => {
    if (url.endsWith("/plans")) return { data: { plans, sources: {} } };
    const agent = new URL(url, "http://localhost").searchParams.get("agentId");
    return { integrity: { valid: true }, requests: [{ approvalRequestId: agent + "-ok", createdTs: 1000, planReview: true, decisionCount: 2 }] };
  });
  io.post.mockResolvedValue({ data: { revision: 4 } });
  await import("../../src/console/assets/operator.js");
  await vi.waitFor(() => expect(approval.previousPick).toBeDefined());
  expect(at("app").innerHTML).toMatch(/<option value="next">[^<]+<\/option><option value="first">/);
  expect(approval.select.children[1]).toMatchObject({ value: "next-ok", textContent: expect.stringContaining("Look at a plan, 2 answers") });
  approval.select.choose("next-ok");
  plan.choose("first");
  expect(approval.value).toBe("");
  await vi.waitFor(() => expect(approval.select.children[1]?.value).toBe("first-ok"));
  expect(io.get).toHaveBeenLastCalledWith("/approvals/requests?agentId=first&status=QUORUM_MET");
  approval.select.choose("first-ok");
  at("activateForm").dispatchEvent(new Event("submit"));
  expect(io.post).toHaveBeenCalledWith("/api/v1/operator/plans/activate", { planDigest: "first", approvalId: "first-ok" });
  await vi.waitFor(() => expect(at("status").textContent).toBe("Activated as journal revision 4."));
});
