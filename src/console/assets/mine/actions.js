import { options } from "../chat/server.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { onReturn, stale } from "../self/reads.js";
import { change, get, loadMine, writes } from "./common.js";
import { choices, companyChange, ownCount, questions } from "./facts.js";

const path = "about-you";
export const load = ({ me }) => loadMine(me, path, async () => {
  const note = await get(path);
  return { note, first: !note.lines.length && !note.noticed.length };
});

function open(api, edit, patch = {}) {
  api.draw({ edit, draft: line(api, edit)?.text ?? "", kind: "work", result: "", ...patch });
  const box = document.querySelector(".v-edit");
  box?.querySelector("textarea, button")?.focus();
  box?.scrollIntoView({ block: "nearest" });
}

const line = (api, id) => api.state.note.lines.find(l => l.id === id);
async function save(api, suffix, body, method = "POST", patch = {}) {
  const note = await change(api, path + suffix, body, method);
  if (!api.me) return;
  const result = suffix === "/lines" && !note.added.length ? "This line stands on the paper already." : "Saved.";
  const close = suffix === "/lines" && api.state.edit === "new" || suffix === "/lines/" + api.state.edit;
  api.draw({ note, edit: close ? "" : api.state.edit, result, at: Date.now(), ...patch });
}
const add = (api, kind, text) => save(api, "/lines", { kind, text });
const answer = value => (id, _, api) => save(api, "/asked/" + encodeURIComponent(id), { answer: value });

export const acts = {
  "v-open": (id, _, api) => open(api, id),
  "v-close": (_, b, api) => api.draw({ edit: "" }),
  "v-kind": (kind, _, api) => api.draw({ kind }),
  "v-skip": (kind, _, api) => api.draw({ skips: [...api.state.skips ?? [], kind] }),
  "v-turn": (_, b, api) => {
    api.draw({ back: !api.state.back, as: "", result: "" });
    document.querySelector(".v-say h1")?.focus();
  },
  "v-as": (as, _, api) => api.draw({ as }),
  "v-copy": (_, button, api) => api.copy(api.state.note.goesAlong.text, { button }),
  "v-wipe": (_, b, api) => api.ask("Delete everything about you?",
    "All lines, your text, what AMC noticed, the pause and your AI choices go. Companies you switched off stay off. AMC may ask again. Old chats keep the words they were given. You cannot take this back.",
    html`${btn("Delete everything", { act: "v-wiped" })}${btn("Keep it", { act: "amc-shut", quiet: true })}`),
  ...writes({
    "v-name": (_, form, api) => {
      const name = form.elements.first.value.trim();
      return name ? add(api, "name", "Call me " + name + ".") : api.toast("Write your name first, or skip this.");
    },
    "v-say": (id, _, api) => {
      const [kind, index] = id.split(":"), text = questions[kind][index][1];
      return text ? add(api, kind, text) : open(api, "new", { kind, draft: "Answer in " });
    },
    "v-keep": (id, form, api) => {
      const text = form.elements.words.value;
      return id === "new" ? add(api, api.state.kind, text) : save(api, "/lines/" + encodeURIComponent(id), { text }, "PATCH");
    },
    "v-own": async (_, form, api) => {
      const text = form.elements.words.value;
      if (!text.trim() && !api.state.note.always) return api.toast("Write what every AI should know first.");
      await save(api, "/always", { text }, "PUT", { own: undefined, first: false });
    },
    "v-own-on": (_, b, api) => save(api, "/always", { on: !api.state.note.always.on }, "PUT"),
    "v-own-gone": (_, b, api) => save(api, "/always", { text: "" }, "PUT", { own: undefined, first: false, result: "Deleted. Old chats keep the words they were given." }),
    "v-switch": (id, _, api) => save(api, "/lines/" + encodeURIComponent(id), { on: !line(api, id).on }, "PATCH"),
    "v-delete": (id, _, api) => save(api, "/lines/" + encodeURIComponent(id), {}, "DELETE", {
      gone: api.state.note.allowed && line(api, id).on ? line(api, id) : null, result: "Forgotten. Old chats keep the words they were given.", first: false
    }),
    "v-undo": (_, b, api) => {
      const { kind, text } = api.state.gone;
      return save(api, "/lines", { kind, text }, "POST", { gone: null });
    },
    "v-yes": answer("yes"), "v-no": answer("no"),
    "v-true": (id, _, api) => save(api, "/lines/" + encodeURIComponent(id), { stillTrue: true }, "PATCH"),
    "v-notice": (_, b, api) => save(api, "", { notice: !api.state.note.notice }, "PATCH"),
    "v-pause": (_, b, api) => save(api, "", { on: !api.state.note.on }, "PATCH", { back: false }),
    "v-co": (name, _, api) => {
      const { companies, hiddenFrom } = api.state.note;
      return save(api, "", { hiddenFrom: companyChange(hiddenFrom, companies.find(c => c.name === name)) }, "PATCH");
    },
    "v-job": (key, form, api) => {
      const { note, options } = api.state, value = form.elements.choice.value;
      const choice = value === "" ? null : choices(note, options)[Number(value)];
      return save(api, "", { work: { [key]: choice } }, "PATCH");
    },
    "v-wiped": (_, b, api) => {
      api.shut();
      return save(api, "", { confirmed: true }, "DELETE", { gone: null, edit: "", result: "Deleted.", first: false });
    }
  })
};

export function mount(main, api) {
  if (!api.state.note) return;
  if (!api.state.reading) {
    api.set({ reading: true });
    void options().then(data => api.draw({ options: data }), () => api.draw({ options: null }));
    void get(path + "/used").then(data => api.draw({ recent: data.chats }), () => api.draw({ recent: null }));
  }
  const stop = onReturn(api, async (_, safe) => {
    if (api.state.edit || api.state.own !== undefined || main.querySelector("#v-name")?.value) return;
    const before = api.state.note;
    try {
      const note = await get(path);
      if (safe() && api.state.note === before) api.draw({ note, reading: false, now: Date.now(), at: Date.now(), result: "" });
    } catch { if (safe()) api.toast(stale(api.state.at), { stay: true }); }
  });
  const own = main.querySelector("#v-own-words");
  own?.addEventListener("input", () => {
    api.set({ own: own.value });
    main.querySelector("#v-own-count").textContent = ownCount(own.value, api.state.note.limits);
  });
  const input = main.querySelector(".v-edit .v-in");
  if (!input) return stop;
  const count = () => {
    const n = api.state.note.limits.lineCharacters - input.value.length;
    main.querySelector(".v-edit .v-count").textContent = n < 0 ? -n + " too many" : n + " left";
  };
  count();
  input.addEventListener("input", () => { api.set({ draft: input.value }); count(); });
  input.addEventListener("keydown", e => {
    if (e.isComposing) return;
    if (e.key === "Escape") api.draw({ edit: "" });
    if (e.key === "Enter") { e.preventDefault(); input.form.requestSubmit(); }
  });
  return stop;
}
