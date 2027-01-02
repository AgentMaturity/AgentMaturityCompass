// One explicit decision per question. A review is spent even by the sign-in check.
// Every review in this sheet uses the executable fingerprint the person saw.
import { btn } from "../look/kit.js";
import { trustFirst } from "../look/parts/facts.js";
import { known } from "./ais.js";
import { ask, newNumber } from "./ask.js";
import { bringWords, draft, field, keepDraft, write } from "./bar.js";
import { address, leave, look, now, openChat, put } from "./flow.js";
import { checkWeb } from "./setup.js";
import { firstWords } from "./list.js";
import { codex, programProblem, reviewSheet, scope } from "./programView.js";
import { checkProgram, discover, programAction } from "./server.js";

export const helper = known({ helperId: "codex" });

async function choose(how, _, api) {
  const { programs, chat, files, folder, fail, sent } = api.state;
  if (!codex(programs)?.enabled || files.length || folder || fail || sent || chat?.task.helperId) return;
  api.shut();
  if (chat) await openChat(api, "new");
  if (api.state.open !== "new") return;
  checkWeb(api, helper);
  api.draw({ ai: helper });
  history.replaceState(null, "", "?ai=codex");
  field().focus();
  if (how === "send" || (!chat && field().value.trim())) await ask(api, field().value);
}

function show(api, review, step) {
  api.set({ review });
  api.show(reviewSheet(review.programs, review, step), { label: review.resume ? "Go on with Codex" : "Ask Codex", look: "ask" });
}

const present = (api, job) => api.state.review === job && api.state.open === job.open && !api.state.signedOut;

export async function askProgram(api, prompt, fromField) {
  const { chat, programs, open, files, folder, submitting } = api.state, task = chat?.task;
  if (submitting || now(api.state).busy || (task && !task.helperId)) return false;
  if (files.length || folder) return api.toast(scope(programs));
  if (task?.state === "closed") return api.ask("This chat is closed.", "Start a new chat to ask Codex.", btn("Start a new chat", { act: "new-helper" }));
  if (!codex(programs)?.enabled) return unavailable(api);
  const job = { programs, open, task, resume: task?.state === "stopped", prompt, input: fromField ? field().value : null };
  if (fromField) keepDraft(open, job.input);
  if (!task || job.resume) return show(api, job, "ask");
  api.set({ review: job });
  return submit(api, job);
}

function unavailable(api) {
  const { programs } = api.state;
  api.ask("Codex is not available", trustFirst(programs?.notice || codex(programs)?.reason || programProblem({ code: "HELPER_DISABLED" })),
    btn("Check again", { act: "check-helper" }));
}

export function problem(api, error) {
  const { code } = error;
  const changed = code === "PROGRAM_CHANGED";
  const action = changed && !api.state.chat ? btn("Check again", { act: "check-helper" })
    : changed || ["CHAT_FULL", "HISTORY_UNAVAILABLE", "CHAT_NOT_FOUND"].includes(code)
      ? btn("Start a new chat", { act: "new-helper" })
      : ["CHAT_BUSY", "CHAT_CHANGED"].includes(code) ? btn("Open it again", { act: "open", val: api.state.open })
        : btn("Back to chat", { act: "amc-shut" });
  api.ask("Chat with Codex", programProblem(error), action);
}

async function review(job) {
  const { reviewId, digest } = await checkProgram("review", { digest: codex(job.programs).digest });
  return { reviewId, digest };
}

// Closing the sheet or switching chats cancels any remaining steps before admission.
async function submit(api, job, step, button) {
  if (!job || api.state.submitting || !present(api, job)) return;
  const here = () => present(api, job) && (!button || button.isConnected && button.closest("dialog[open]"));
  const decision = async () => {
    const proof = await review(job);
    if (!here()) throw new Error("Sheet closed.");
    return proof;
  };
  api.draw({ submitting: true });
  try {
    if (step) {
      const login = step === "login";
      const status = await checkProgram(login ? "login" : "status", await decision());
      if (!here()) return;
      if (login || status.signIn !== "in") return show(api, job, login ? "check" : "login");
    }
    if (job.resume && api.state.chat?.task.state !== "ready") {
      const task = await programAction(job.task, "resume", await decision());
      if (!here()) return;
      api.set({ chat: { ...api.state.chat, task } });
      if (!job.prompt) { api.shut(); return; }
    }
    const more = job.task ? {} : await decision();
    if (!here()) return;
    const task = await programAction(job.task, "turn", { ...more, clientRequestId: newNumber(), prompt: job.prompt });
    if (present(api, job)) {
      if (step && here()) api.shut();
      admitted(api, task, job);
    } else if (!api.state.signedOut) api.draw({ chats: put(api.state.chats, task) });
  } catch (error) {
    if (!here()) return;
    if (error.code === "SIGN_IN_REQUIRED") return show(api, job, "login");
    problem(api, error);
  } finally {
    if (present(api, job)) api.draw({ submitting: false });
  }
}

function admitted(api, task, job) {
  const { chat, names, chats, ai } = api.state, open = task.taskId;
  const typed = field().value === job.input ? "" : field().value;
  if (!typed) write("");
  if (open !== job.open) keepDraft(job.open, "");
  keepDraft(open, typed);
  leave();
  const sent = { open, ai, before: chat?.task.revision ?? 0, text: job.prompt, files: [], there: true };
  const current = { ...task, updatedAt: Date.now() };
  api.draw({ open, typed, chat: { task: current, events: chat?.events ?? [] }, chats: put(chats, current),
    sent, submitting: false, review: null, fresh: false, names: { ...names, [open]: names[open] || firstWords(job.prompt) } });
  address(open, "replaceState");
  api.say("Codex is writing.");
}

export async function stopProgram(api) {
  const { chat, stopping } = api.state;
  if (stopping || chat.task.state !== "running") return;
  api.draw({ stopping: true });
  try {
    await programAction(chat.task, "stop");
  } catch (error) {
    if (api.state.open === chat.task.taskId) problem(api, error);
  } finally {
    if (api.state.open === chat.task.taskId) {
      api.draw({ stopping: false });
      await look();
    }
  }
}

/** The page is left: steps that still wait for a decision end. The chat stays, and AMC ends an answer that nobody follows. */
export function leaveProgram(api) {
  if (!api.state.signedOut) api.set({ review: null, submitting: false });
}

async function check(_, __, api) {
  const { open } = api.state;
  const programs = await discover(api.me);
  if (api.state.open !== open || !api.state.ai?.helperId) return;
  api.set({ programs });
  if (!codex(programs)?.enabled) return unavailable(api);
  api.shut();
  api.draw({});
  if (field().value.trim()) await ask(api, field().value);
}

async function startNew(_, __, api) {
  const { open } = api.state, typed = field()?.value || draft(open); // a closed chat has no field
  api.shut();
  await openChat(api, "new");
  const programs = await discover(api.me);
  if (api.state.open !== "new") return;
  api.draw({ programs, ai: helper });
  history.replaceState(null, "", "?ai=codex");
  keepDraft(open, "");
  bringWords(api, typed);
  field().focus();
}

export const programActs = {
  "choose-helper": choose,
  "confirm-helper": (step, button, api) => submit(api, api.state.review, step, button),
  "resume-helper": (_, __, api) => field().value.trim() ? ask(api, field().value) : askProgram(api, "", false),
  "check-helper": check, "new-helper": startNew
};
