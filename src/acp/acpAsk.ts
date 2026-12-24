/**
 * The question an editor draws (`session/request_permission`): what the step does as its title, the command or the changed
 * lines as text, and the choices. It comes from the one reading that Approvals uses, so a step that seems to hold a key
 * leaves only its kind here. The text of a step is data of the AI: it stands in a fence, where the editor draws it as it is.
 */
import { WHAT } from "../governor/workingRules.js";
import type { ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { esignRequiredFor } from "../esign/esignQuorum.js";
import { approvalCallFor } from "../evidence/sessionAudit.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";

/** The no that ends the turn keeps the id that clients know. */
const STOP = "reject_once";
export const ALLOW = "allow_once", GO_ON = "reject_go_on";
const MAX_TITLE = 200, MAX_TEXT = 20_000;

interface AcpAsk {
  readonly title: string;
  readonly content: readonly { readonly type: "content"; readonly content: { readonly type: "text"; readonly text: string } }[];
  readonly options: readonly { readonly optionId: string; readonly name: string; readonly kind: "allow_once" | "reject_once" }[];
  /** Whether a yes was among the choices. An answer that was not offered counts as a no. */
  readonly mayAllow: boolean;
}

type Shown = ReturnType<typeof approvalCallFor>;
const isShown = (call: Shown): call is Extract<Shown, { title: string }> => "title" in call;

/** One line: "Run a command: npm test". A step that AMC may not show is named by its kind. */
function titleOf(request: ApprovalRequestRecord, call: Shown): string {
  if (!isShown(call)) return WHAT[request.actionClass];
  const paper = call.paper !== undefined && "kind" in call.paper ? call.paper : null;
  const line = paper?.kind === "command" ? `Run a command: ${paper.line}` : paper?.kind === "file" ? `Write a file: ${paper.path}`
    : paper?.kind === "change" ? `Change a file: ${paper.path}` : paper?.kind === "web" ? `Open a page: ${paper.address}` : call.title;
  return line.length > MAX_TITLE ? `${oneLineText(line, MAX_TITLE)}…` : oneLineText(line, MAX_TITLE);
}

/** For a list of questions: the same line, and what AMC says about the step in plain words. */
export function askedWords(workspace: string, request: ApprovalRequestRecord, status: string): { title: string; plain: string } {
  const call = approvalCallFor(workspace, request, status);
  return { title: titleOf(request, call), plain: isShown(call) ? (call.plain ?? []).map((line) => escapeTerminalControls(line)).join(" ") : "" };
}

const plainLines = (lines: readonly string[]): string => lines.map((line) => escapeTerminalControls(line)).join("\n");

/** Longer than every run of backticks inside, so nothing in the text can end the fence. */
function fenced(lines: readonly string[]): string {
  const all = plainLines(lines), text = all.length > MAX_TEXT ? `${all.slice(0, MAX_TEXT)}\n(cut here; Approvals shows more)` : all;
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([run]) => run.length + 1)));
  return `${fence}\n${text}\n${fence}`;
}

/** `signIn`: AMC was started with the sign-in of somebody who may answer. `reason`: and with the reason that a yes is recorded with. */
export function acpAsk(workspace: string, request: ApprovalRequestRecord, signIn: boolean, reason: boolean): AcpAsk {
  const call = approvalCallFor(workspace, request, "PENDING"), whole = call.approveHere === true && isShown(call) && plainLines(call.lines).length <= MAX_TEXT;
  const signature = esignRequiredFor(request, "APPROVE_EXECUTE"), mayAllow = signIn && whole && !signature;
  const why = signature ? "To say yes, sign this step with your password in Approvals." : !signIn ? "To say yes here, start AMC with your sign-in file. Or answer in Approvals."
    : !whole ? "The whole step is not shown here, so you cannot say yes here. Read it in Approvals." : reason ? null
    : "A yes needs a reason. If this editor sends none, the yes does not count and the turn ends. Start AMC with --reviewer-reason to set one.";
  const parts = [
    ...(isShown(call) ? [fenced(call.lines), ...(call.adjusted === undefined ? [] : [fenced([call.adjusted])]), ...(call.plain?.length ? [fenced(call.plain)] : [])]
      : ["withheld" in call ? "This step seems to hold a key or a password, so AMC does not send it to the editor." : "AMC cannot show this step in the editor."]),
    ...(why === null ? [] : [why])
  ];
  return { title: titleOf(request, call), content: parts.map((text) => ({ type: "content", content: { type: "text", text } })), mayAllow,
    options: [...(mayAllow ? [{ optionId: ALLOW, name: "Yes, once", kind: "allow_once" as const }] : []),
      { optionId: GO_ON, name: "No, go on", kind: "reject_once" }, { optionId: STOP, name: "No, and stop", kind: "reject_once" }] };
}
