// How long records stay: who asks for more days, and tidying up. The numbers themselves are settings (src/settings/kept/ops.ts).
import { apiNativeRequest, apiPost } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { note } from "./note.js";

const RUN = "/ops/retention/run";
const count = (n, one, many) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const isOwner = (me) => me.roles?.includes("OWNER") === true;

const asks = (what, floor) => floor && `${what} at least ${count(floor.days, "day", "days")}: ${floor.why.join("; ")}.`;
/** What a law or the organisation asks for. AMC refuses a smaller number. */
function floors(data) {
  if (data === undefined) return "Looking for rules…";
  if (data?.words === undefined) return "AMC cannot read which rules count here now.";
  return [asks("Words stay", data.words), asks("Notes of checks stay", data.checks)].filter(Boolean).join(" ") || "No law and no rule of an organisation asks for a number in this workspace.";
}

const run = (dryRun) => apiPost(RUN, { dryRun }).catch((error) => {
  if (error.status === 401) throw error;
  throw Object.assign(new Error("AMC could not finish this. Run amc retention run --dry-run in a terminal to read why."), { status: error.status || 409 });
});
/** Not the words of a record go into the archive, but the record itself: so the two numbers stand apart. */
const would = ({ prunedEventCount: words, archivedEventCount: moved }) => words + moved === 0 ? "There is nothing to tidy up. No record is old enough."
  : `The words of ${count(words, "record", "records")} would go for good. ${count(moved, "record", "records")} would move into the archive. Nothing happened yet.`;

async function look(_, __, api) {
  api.say("Counting…");
  const found = await run(true);
  note(api, "times", { found, result: would(found) });
}

function ask(_, __, api) {
  const { prunedEventCount: words } = api.state.data.times.found;
  api.ask("Tidy up now?", `The words of ${count(words, "record", "records")} go for good, and nobody can bring them back. What must not be deleted stays. Make a copy first if you may still need the words.`,
    html`${btn("Tidy up", { act: "times-tidy" })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
}

async function tidy(_, __, api) {
  const { prunedEventCount: planned } = api.state.data.times.found;
  api.shut();
  api.say("Tidying up…");
  const { prunedEventCount: words, archivedEventCount: moved } = await run(false);
  note(api, "times", { found: null, result: `Done. The words of ${count(words, "record", "records")} are gone, and ${count(moved, "record", "records")} moved into the archive.${
    words < planned ? ` AMC kept the words of ${count(planned - words, "more record", "more records")}, because they must not be deleted.` : ""}` });
}

export const times = {
  id: "times", group: "records",
  load: async (me) => isOwner(me) ? apiNativeRequest("/api/v1/keeping/times") : {},
  lines: (data, { me }) => !isOwner(me) ? [] : [
    { title: "Who asks for more days", text: floors(data), pro: true, find: "law rule minimum retention how long records stay regulation" },
    { title: "Tidy up", text: "AMC tidies up only when you press here. It counts first.", result: data?.result, pro: true, find: "retention delete old records clean space words",
      control: html`${btn("Show what would go", { act: "times-look" })}${data?.found && data.found.prunedEventCount + data.found.archivedEventCount > 0 && btn("Tidy up now", { act: "times-ask", quiet: true })}` }
  ],
  acts: { "times-look": look, "times-ask": ask, "times-tidy": tidy }
};
