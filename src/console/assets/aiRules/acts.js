import { readApi } from "../hpKit.js";
import { stillHere } from "../self/reads.js";
import { ask, PATH, why } from "./ownYes.js";
import { commandsForm, mayReadEarlier, review } from "./view.js";

export const load = async ({ me }) => ({ me, rules: await readApi(PATH).catch(() => null),
  earlier: mayReadEarlier(me) ? await readApi(`${PATH}/earlier`).then(({ lists }) => lists, () => null) : [], message: "", readOnly: false, asked: null, which: "", at: Date.now() });

/** The list that stands open, so that it stays open after an answer. */
const opened = () => document.querySelector(".i-which[open]")?.id.replace("which-", "") ?? "";

/** One at a time, for the person who opened the page. After a refusal the page shows what counts now. */
const write = act => async (value, target, api) => {
  if (api.state.busy) return;
  api.set({ busy: true });
  try { if (await stillHere(api)) await act(value, target, api); }
  catch (error) {
    api.shut();
    api.draw({ ...await load(api), message: why(error), which: opened() });
  } finally { api.set({ busy: false }); }
};

/** Shows what would change. The owner signs exactly that, or nothing. */
async function read(change, api) {
  const seen = await ask(api, { change });
  api.set({ asked: { change, seen } });
  api.show(review(seen, change), { label: "Read what changes", look: "ask" });
}

export const acts = {
  switch: write((value, _button, api) => read(JSON.parse(value), api)),
  commands: write((_value, _button, api) => { api.show(commandsForm(api.state.rules.commands), { label: "Let agents run commands", look: "ask" }); }),
  askCommands: write((_value, form, api) => read({ commands: true, ownYes: new FormData(form).has("ownYes") }, api)),
  addRule: write((_value, form, api) => {
    const fields = new FormData(form), list = fields.get("list") || "never";
    api.set({ list }); // after a refusal the choice still stands beside the words
    return read({ rule: { list, text: String(fields.get("text")), on: true } }, api);
  }),
  closeName: write((_value, form, api) => read({ closed: { name: String(new FormData(form).get("name")), on: true } }, api)),
  sign: write(async (_value, form, api) => {
    const { change, seen } = api.state.asked, ticked = new FormData(form).getAll("weaker");
    if (!seen.weaker.every((_, i) => ticked.includes(String(i)))) return api.toast("Confirm each point first.");
    await ask(api, { change, approve: seen.digest, confirmed: seen.weaker });
    api.shut();
    api.draw({ ...await load(api), message: "AMC signed the change.", which: change.rule || change.looking ? "commands" : change.closed ? "closed" : "" });
  })
};
