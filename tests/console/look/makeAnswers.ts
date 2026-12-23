import type { Answers } from "./standIn.js";

/** What Studio answers about agent plans, in the form of its real routes (src/studio/a4Api.ts), for a stand-in server. */
export const ok = (data: unknown, status = 200) => ({ status, body: { ok: true, data } });
export const no = (status: number, code: string, error = code) => ({ status, body: { ok: false, code, error } });

const idea = (id: string, stationId: string, name: string, riskTier: string, task: string) => ({ id, stationId, name, riskTier, task, digest: "d".repeat(64), version: "1",
  description: `${name} for a small team.`, governance: "standard", never: "Never send anything by itself.", check: "Every line names its file.", contentStatus: "draft" });
export const IDEAS = [idea("visit-prep", "health", "Visit prep", "high", "Prepare a short note for each visit from the visit list."),
  idea("invoice-check", "wealth", "Invoice check", "med", "Find invoices that are listed twice."), idea("room-plan", "education", "Room plan", "low", "Find two classes in one room."),
  idea("permit-list", "governance", "Permit list", "high", "Sort the open permits by date.")];

/** What a workspace says about itself. */
export const START = { projects: 0, people: 3, readyToRun: 0, ownStageRunner: true, deployFromHere: false,
  deployNote: "Set up AMC on a server that you reach. In the workspace folder there, run `amc deploy init --domain <host>`.",
  practiceAvailable: true, practiceRefusal: null, approvalSetup: "confirmed" };
export const options = (start: object = {}, workspace: object = {}) => ok({ stages: ["aspire", "assemble", "adapt", "activate"], expertise: ["novice", "practitioner", "expert"],
  questions: [], gates: ["direction", "completion"], canCreate: true, workspace: { state: "initialized", readOnly: false, start: { ...START, ...start }, ...workspace } });
export const provider = (id: string, configured: boolean, local = false) => ({ id, local, models: [], defaultModel: "m", credential: local ? null : { configured, source: configured ? "store" : null } });
export const scope = (paths: string[]) => ok({ providers: [provider("stub", false, true), provider("anthropic", true), provider("openai", false), provider("ollama", false, true)],
  scope: { ready: true, tools: [{ name: "fs.read", paths }], message: "" } });
export const person = (username: string, ...roles: string[]) => ({ userId: `u-${username}`, username, roles, status: "ACTIVE" });

type Given = ReturnType<NonNullable<Answers["instead"]>>;
/** A new workspace with an owner. `more` answers first. */
export const newWorkspace = (more: (path: string, method: string) => Given = () => false): NonNullable<Answers["instead"]> => (path, method) => more(path, method) || (
  path === "/api/v1/a4/options" ? options() : path === "/api/v1/a4/starters" ? ok({ starters: IDEAS }) : path === "/api/v1/native-tasks/options" ? scope(["Visit lists/", "Rooms/"])
    : path === "/users" ? { status: 200, body: { users: [person("owner", "OWNER"), person("lena", "APPROVER"), person("daniel", "OWNER"), person("ben", "VIEWER")] } }
      : path.startsWith("/industry-packs/") ? { status: 200, body: { pack: { id: path.split("/").at(-1), stationId: "health", riskTier: "high", regulatoryBasis: [] } } } : false);
