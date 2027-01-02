/** The signed requests of people for their data, for a list: what was asked, how far it is, and what comes next. No name and no fingerprint. */
import { openLedger } from "../ledger/ledger.js";
import { readDsarWorkflowSteps, validDsarRequestId, type DsarStep } from "./dsarWorkflowRecords.js";

type Action = DsarStep["action"];
type Kind = Extract<DsarStep, { action: "open" }>["type"];
const MOST = 100;

export interface RequestCard {
  readonly id: string; readonly openedTs: number;
  /** Null when AMC cannot check the signed record of this request. */
  readonly kind: Kind | null; readonly done: boolean;
  /** The whole command, null when nothing is left to do. */
  readonly next: string | null;
}

/** src/vault/dsarWorkflow.ts decides what is allowed. This only names the usual way. `names`: how many the person who opened it typed. */
function nextOf(id: string, kind: Kind, names: number, last: Action): string | null {
  const step = (name: string, rest = ""): string => `amc vault dsar ${name} ${id}${rest}`, count = names > 1 ? ` --identifiers ${names}` : "";
  if (last === "open") return step("search", count);
  if (last === "search") return step("review");
  if (last === "review") return kind === "access" ? step("export", count) : kind === "erasure" ? step("request-erasure-approval", " --agent <agent> --session-token-file <file>") : step("rectification-note", " manual-follow-up");
  if (last === "approval" || last === "erase-started" || last === "erase-interrupted") return step("erase");
  return last === "close" ? null : step("close");
}

function card(workspace: string, id: string, openedTs: number): RequestCard {
  try {
    const steps = readDsarWorkflowSteps(workspace, id).map(step => step.body), first = steps[0], last = steps.at(-1);
    if (first?.action !== "open" || !last) throw new Error("no request");
    return { id, openedTs, kind: first.type, done: last.action === "close", next: nextOf(id, first.type, first.identifiers.length, last.action) };
  } catch { return { id, openedTs, kind: null, done: false, next: `amc vault dsar report ${id}` }; }
}

/** The newest hundred, the ones that are not done first. */
export function listSubjectRequests(workspace: string): RequestCard[] {
  const ledger = openLedger(workspace, { readonly: true });
  let first: { session_id: string; started_ts: number }[];
  try { first = ledger.db.prepare("SELECT session_id, started_ts FROM sessions WHERE session_id GLOB 'dsar-*-1' ORDER BY started_ts DESC LIMIT ?").all(MOST) as typeof first; }
  finally { ledger.close(); }
  return first.map(({ session_id, started_ts }) => ({ id: session_id.slice("dsar-".length, -"-1".length), started_ts })).filter(({ id }) => validDsarRequestId(id))
    .map(({ id, started_ts }) => card(workspace, id, started_ts)).sort((a, b) => Number(a.done) - Number(b.done) || b.openedTs - a.openedTs);
}
