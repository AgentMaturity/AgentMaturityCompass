/** The name of a tool in words, or of another choice. With `plain` its own name does not follow in brackets. */
export function choiceLabel(id: string, name: string, plain?: boolean): string;
/** What the page itself uses. The tests read these too, and the page checks what it hands in. */
export function choiceField(ctx: unknown, question: unknown, answer: unknown, label: string): string | null;
export function answerSummary(ctx: unknown, answer: unknown): string;
export function buildAccess(session: unknown, scope: unknown): string;
export function missingToolMessage(raw: unknown): string;
