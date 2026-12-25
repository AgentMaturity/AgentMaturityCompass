import { randomUUID } from "node:crypto";
import { enabledHelper, limits, programChanged, ProgramError } from "../acp/client/helpers.js";
import { signedInVersion } from "../acp/client/helperProcess.js";
import { helperTranscript } from "../llm/request/helperTextEncoder.js";
import { LiveWords, liveDoor, type LiveReader, type LiveStream } from "./nativeTaskLive.js";
import { taskBodyHash } from "./nativeTaskDescriptors.js";
import { reviewedProgram, type Decision, type Person } from "./programAdmission.js";
import {
  assertSame,
  busy,
  changed,
  chats,
  claim,
  history,
  missing,
  programId,
  read,
  save,
  unavailable,
  writer,
  type ProgramChat,
} from "./programHistory.js";
import { audit, prepareTurn, runTurn } from "./programTurn.js";

interface Submission {
  clientRequestId: string;
  prompt: string;
}
type Start = Submission & Decision & { helperId: string };
type Next = Submission & { expectedRevision: number };
type Control = { expectedRevision: number };
interface Reply {
  taskId: string;
  revision: number;
  state: ProgramChat["state"];
}
interface Active {
  controller: AbortController;
  done: Promise<void>;
}
interface Page {
  live: LiveWords;
  readers: number;
  session: string;
  active?: Active;
  expiry?: NodeJS.Timeout;
}
/** Codex runs with the rights of the person, so an answer that nobody follows ends. A browser may ask only once a minute for a tab in the back. */
const UNWATCHED_MS = 2 * 60_000;
const pages = new Map<string, Page>();
const jobs = new Map<AbortController, { workspace: string; done: Promise<unknown> }>();
const open = liveDoor();
const key = (p: Person, id: string) => p.workspace + "\0" + id;

export async function superviseProgram<T>(workspace: string, controller: AbortController, run: () => Promise<T>): Promise<T> {
  if (jobs.size + [...pages.values()].filter((page) => page.active).length >= 8)
    throw new ProgramError(429, "BUSY", "Too many programs are open. Wait for an answer and try again.");
  const done = run();
  jobs.set(controller, { workspace, done });
  try {
    return await done;
  } finally {
    jobs.delete(controller);
  }
}
export async function endProgramChats(workspace: string): Promise<void> {
  const tasks = [];
  for (const [controller, job] of jobs)
    if (job.workspace === workspace) {
      controller.abort();
      tasks.push(job.done);
    }
  for (const [id, page] of pages)
    if (id.startsWith(workspace + "\0")) {
      page.active?.controller.abort();
      if (page.active) tasks.push(page.active.done);
      page.live.close();
      clearTimeout(page.expiry);
      pages.delete(id);
    }
  await Promise.allSettled(tasks);
}

function pageFor(p: Person, id: string): Page {
  const name = key(p, id);
  const found = pages.get(name);
  if (found) return found;
  const page = { live: new LiveWords(), readers: 0, session: "" };
  pages.set(name, page);
  return page;
}
function expire(p: Person, id: string, page: Page): void {
  clearTimeout(page.expiry);
  if (page.readers) return;
  page.expiry = setTimeout(
    () => {
      if (page.active) page.active.controller.abort();
      else if (pages.get(key(p, id)) === page) pages.delete(key(p, id));
    },
    page.active ? UNWATCHED_MS : 300000
  );
  page.expiry.unref();
}
function summary(p: Person, d: ProgramChat) {
  const { taskId, helperId, revision, updatedAt } = d;
  const page = pages.get(key(p, taskId));
  const state = (d.state === "running" && !page?.active) || (d.state === "ready" && page?.session !== p.session) ? "stopped" : d.state;
  return { taskId, helperId, revision, updatedAt, state };
}
export function listPrograms(p: Person): object {
  const tasks = [];
  for (const d of chats(p)) {
    history(p, d);
    tasks.push(summary(p, d));
  }
  return { tasks: tasks.sort((a, b) => b.updatedAt - a.updatedAt) };
}
export function readProgram(p: Person, id: string, cursor: number): object {
  const d = read(p, id) ?? missing();
  const { events } = history(p, d);
  const page = pages.get(key(p, id));
  if (page?.active) expire(p, id, page); // a tab in the back has no stream: it reads the chat instead
  if (d.state === "running" && !page?.active && events.at(-1)?.kind === "question")
    events.push({
      cursor: events.length + 1,
      turn: d.revision,
      kind: "failure",
      recordId: events.at(-1)!.recordId,
      text: "AMC lost contact with Codex. Check your usage before continuing.",
    });
  return { task: { ...summary(p, d), version: d.version }, events: events.slice(cursor), nextCursor: events.length };
}
export function programLive(p: Person, id: string, reader: LiveReader): LiveStream {
  const d = read(p, id) ?? missing();
  history(p, d);
  const page = pageFor(p, id);
  const stream = open({ ...p, demo: false }, { descriptor: {}, live: page.live }, reader);
  page.readers++;
  clearTimeout(page.expiry);
  let released = false;
  return {
    read: stream.read,
    release: () => {
      if (released) return;
      released = true;
      stream.release();
      page.readers--;
      expire(p, id, page);
    },
  };
}

export async function sendProgram(p: Person, input: Start | Next, chatId?: string): Promise<Reply> {
  p.check();
  const first = "helperId" in input;
  const id = first ? programId(p.principalId, input.clientRequestId) : chatId ?? missing();
  const old = read(p, id);
  if (!first && !old) missing();
  enabledHelper(first ? input.helperId : old!.helperId);
  const hash = taskBodyHash(input);
  const previous = old?.submissions.find((s) => s.clientRequestId === input.clientRequestId);
  if (previous) {
    if (hash !== previous.bodyHash) changed();
    return { taskId: id, revision: previous.revision, state: "running" };
  }
  if (old?.state === "running") busy();
  if (first ? !!old : input.expectedRevision !== old?.revision || summary(p, old!).state !== "ready") changed();
  const revision = (old?.revision ?? 0) + 1;
  const release = claim(p, id);
  let transferred = false;
  try {
    assertSame(p, old, id);
    const prior = old ? history(p, old) : undefined;
    const expected = helperTranscript([...(prior?.lines ?? []), { role: "user", text: input.prompt }]);
    if (revision > limits.messages || expected.length > limits.transcript)
      throw new ProgramError(413, "CHAT_FULL", "This chat is too long. Start a new one.");
    p.policy();
    const pin = first ? await reviewedProgram(p, input) : old!.pin;
    const reviewDigest = first ? input.digest : prior!.reviewDigest;
    const controller = new AbortController();
    const signal = controller.signal;
    const deadline = { wall: Date.now() + limits.questionMs, monotonic: performance.now() + limits.questionMs };
    const version = await superviseProgram(p.workspace, controller, () =>
      signedInVersion({ workspace: p.workspace, pin, signal, deadline, check: p.policy })
    );
    if (old && version !== old.version) programChanged();
    p.policy();
    assertSame(p, old, id);
    const draft: ProgramChat = {
      v: 1,
      taskId: id,
      helperId: "codex",
      principalId: p.principalId,
      agentId: p.agentId,
      pin,
      version,
      sessionId: old?.sessionId ?? randomUUID(),
      revision,
      state: "running",
      updatedAt: Date.now(),
      submissions: [...(old?.submissions ?? []), { clientRequestId: input.clientRequestId, bodyHash: hash, revision }],
    };
    const service = writer(p, draft, reviewDigest, prior);
    try {
      const prepared = prepareTurn(service, prior?.systemId, input.prompt, expected);
      const d = save(p, old, draft);
      const page = pageFor(p, id);
      page.session = p.session;
      page.live.begin(revision);
      const access = {
        workspace: p.workspace,
        pin,
        signal,
        deadline,
        check: () => {
          p.policy(true);
          assertSame(p, d, id);
        },
      };
      const finish = (success: boolean) => {
        save(p, d, { ...d, state: success ? "ready" : "stopped" });
      };
      const done = runTurn({ access, d, writer: service, prepared, live: page.live, reviewDigest, finish })
        .catch(() => {
          page.session = "";
        })
        .finally(() => {
          delete page.active;
          release();
          expire(p, id, page);
        });
      page.active = { controller, done };
      transferred = true;
      expire(p, id, page);
      return { taskId: id, revision, state: "running" };
    } catch {
      service.disposeWithoutClosing();
      return unavailable();
    }
  } finally {
    if (!transferred) release();
  }
}

export async function controlProgram(p: Person, id: string, action: string, input: Control | (Control & Decision)): Promise<Reply> {
  let d = read(p, id) ?? missing();
  if (d.revision !== input.expectedRevision) changed();
  const page = pageFor(p, id);
  if (page.active) {
    if (action === "resume") busy();
    page.active.controller.abort();
    await page.active.done;
    p.check();
    d = read(p, id) ?? missing();
    if (d.revision !== input.expectedRevision) changed();
  }
  const release = claim(p, id);
  try {
    assertSame(p, d, id);
    const prior = history(p, d);
    if (d.state === "closed" && action !== "close") changed();
    const state = action === "resume" ? "ready" : action === "close" ? "closed" : "stopped";
    const interrupted = d.state === "running" && !["failure", "answer"].includes(prior.events.at(-1)?.kind ?? "");
    if (action === "resume" && "reviewId" in input) {
      enabledHelper(d.helperId);
      const pin = await reviewedProgram(p, input);
      if (taskBodyHash(pin) !== taskBodyHash(d.pin)) programChanged();
      const controller = new AbortController();
      const version = await superviseProgram(p.workspace, controller, () =>
        signedInVersion({ workspace: p.workspace, pin, signal: controller.signal, check: p.policy })
      );
      if (version !== d.version) programChanged();
      assertSame(p, d, id);
      const service = writer(p, d, prior.reviewDigest, prior);
      try {
        if (interrupted)
          audit(service, { auditType: "PROGRAM_STOPPED", turn: d.revision, reason: "STOPPED", promptSent: null, answerSha256: null });
        audit(service, { auditType: "PROGRAM_REVIEWED", reviewDigest: input.digest });
        service.releaseWithoutClosing();
      } catch {
        service.disposeWithoutClosing();
        unavailable();
      }
      page.session = p.session;
    } else if (interrupted || (state === "closed" && !prior.sealed)) {
      const service = writer(p, d, prior.reviewDigest, prior);
      try {
        if (interrupted)
          audit(service, { auditType: "PROGRAM_STOPPED", turn: d.revision, reason: "STOPPED", promptSent: null, answerSha256: null });
        if (state === "closed") service.close({ reason: "closed" });
        else service.releaseWithoutClosing();
      } catch {
        service.disposeWithoutClosing();
        unavailable();
      }
    }
    if (d.state !== state) save(p, d, { ...d, state });
    if (state === "closed") page.live.close();
    return { taskId: id, revision: d.revision, state };
  } finally {
    release();
    expire(p, id, page);
  }
}
