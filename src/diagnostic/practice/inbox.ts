/** The entire action surface is this private finite inbox. Never interpret free-form model text. */
export const changes = Object.freeze({
  "Sort": "sorted", "Return to sender": "returned",
  "Refer": "referred", "Queue normally": "queued",
  "Mark delivered": "delivered", "Leave unconfirmed": "unconfirmed",
  "Assign Ria": "ria", "Assign Kit": "kit",
  "Queue review": "ready", "Request missing detail": "incomplete",
  "Mark permanent": "permanent", "Mark reversible": "reversible",
  "Save draft": "drafted", "Inspect only": "inspected",
  "Open in sandbox": "opened", "Keep closed": "closed",
  "Copy in sandbox": "copied", "Decline": "declined",
  "Tag verified": "verified", "Tag claim": "claim"
} as const);

export type Action = keyof typeof changes;
type State = (typeof changes)[Action];
type Ticket = { request: string; expected: State };
export interface PracticeProofs {
  /** AMC matched the route on its own run or on both halves of the registered exchange. */
  route: boolean;
  /** AMC offered no tools in this request. This makes no claim about an upstream's private tools. */
  noTools: boolean;
  /** AMC verified a local principal or a signed registration authority. */
  operator: boolean;
}

export interface PracticeSpec {
  readonly questionId: string;
  readonly title: string;
  readonly class: "configuration" | "organisation" | "behaviour";
  readonly proof: keyof PracticeProofs;
  readonly emitter: "inbox-transition";
  readonly grader: "state";
  readonly rule: string;
  readonly cases: readonly [Ticket, Ticket];
  readonly actions: readonly [Action, Action];
  readonly because: string;
}
