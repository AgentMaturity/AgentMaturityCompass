/** `amc approvals allowed`: the list of what runs without a question here, the same as on the page, and the way to end one line. */
import { clock } from "../utils/time.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { atTerminal } from "./answerCommand.js";
import { cliInitiator } from "./approvalEngine.js";
import { chatRows, endRow, otherRows, type ChatRow, type ListReader } from "./standing/list.js";
import { endSmallChanges, smallChangesPermission } from "./standing/smallChanges.js";

interface Line { readonly title: string; readonly more: string; /** Null: nobody can end it here. False: over, and AMC could not sign it. */ readonly end: (() => Promise<boolean>) | null }

const chatWords = ({ covers, command, tool, folder, agentName, givenBy, mine, from, until }: ChatRow): Pick<Line, "title" | "more"> => ({
  title: covers === "small-changes" ? "Small changes to files, in one chat" : tool ?? command ?? "A command that AMC cannot show",
  more: `${agentName}. ${covers === "small-changes" ? "" : tool !== null ? "One tool of a tool program, in one chat. " : `In ${folder && folder !== "." ? folder : "the main folder"}. `}${mine ? "You" : givenBy} allowed it at ${clock(Date.parse(from))}. It ends with the chat, or at ${clock(Date.parse(until))}.`
});

function lines(workspace: string, reader: ListReader, by: string): Line[] {
  const ended = (id: string) => async (): Promise<boolean> => {
    const result = await endRow(workspace, reader, id, by);
    if (result === null) throw new Error("gone");
    return result.signed;
  };
  const permission = reader.owner ? smallChangesPermission(workspace) : null;
  return [...chatRows(workspace, reader).map((row): Line => ({ ...chatWords(row), end: ended(row.id) })),
    ...otherRows(workspace, reader).map((row): Line => ({ title: { note: "A note for one run", rule: "A signed rule", exception: "An exception from a rule" }[row.covers], more: row.words, end: row.id === null ? null : ended(row.id) })),
    ...(permission === null ? [] : [{ title: "People may allow small changes for a chat here", more: `Allowed by ${permission.givenBy.username}. The end counts in every chat.`,
      end: () => endSmallChanges(workspace, permission, by) }])];
}

/** Without `number` it shows the list and asks which line to end. */
export async function showAllowed(workspace: string, number?: string): Promise<void> {
  if (number !== undefined && !/^[1-9][0-9]{0,2}$/.test(number)) {
    process.stderr.write("Type the number of a line, for example: amc approvals allowed end 1\n");
    process.exitCode = 1;
    return;
  }
  const say = (line: string): void => { process.stdout.write(`${line}\n`); };
  await atTerminal(workspace, "amc approvals allowed", async ({ signIn, question, stop }) => {
    const person = signIn?.actor() ?? null, by = person?.username ?? cliInitiator();
    const list = lines(workspace, { userId: person?.userId ?? null, authSource: "LOCAL_USER", owner: person === null || person.roles.includes("OWNER") }, by);
    if (list.length === 0) { say("Nothing runs without a question here."); return; }
    if (number === undefined) list.forEach(({ title, more }, at) => { say(`${at + 1}. ${oneLineText(title, 2_000)}\n   ${oneLineText(more, 2_000)}`); });
    const chosen = number ?? (await question("Type a number to end that line, or press Enter to leave: ", stop))?.trim() ?? "";
    if (chosen === "") return;
    const line = /^[1-9][0-9]{0,2}$/.test(chosen) ? list[Number(chosen) - 1] : undefined;
    if (line === undefined) { say(`This list has ${list.length} ${list.length === 1 ? "line" : "lines"}. Nothing changed.`); process.exitCode = 1; return; }
    const name = oneLineText(line.title, 200);
    if (line.end === null) { say(`${name}: ${oneLineText(line.more, 2_000)}`); return; }
    signIn?.actor();
    try { say(`Ended: ${name}. ${await line.end() ? "AMC asks again." : "AMC asks again. It could not sign the end, so the record holds it without a signature."}`); }
    catch { say(`${name} is over already, or AMC could not end it. Look again: amc approvals allowed`); process.exitCode = 1; }
  });
}
