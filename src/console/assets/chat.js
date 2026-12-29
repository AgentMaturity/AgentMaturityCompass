// The chat page: a person asks, an AI answers, and AMC keeps a record of both.
//
// This file loads the page, draws it and joins the presses. The parts stand in chat/: list.js the chats, talk.js the
// conversation, bar.js the message bar, fails.js what went wrong. ask.js sends a question, flow.js follows its answer.
// answers.js, two.js, menus.js, help.js and connect.js hold what the buttons do. Only server.js asks AMC.
import { pictureActs } from "./chat/newPicture.js";
import { account, chatRole, localStudio } from "./self/facts.js";
import { greetingName } from "./home/facts.js";
import { clinicOwner } from "./example/facts.js";
import { forNew, known, madeUp, offerOf, ordered, recall, same } from "./chat/ais.js";
import { renew } from "./look/parts/aiRules.js";
import { acts as answerActs, canGoOn } from "./chat/answers.js";
import { readFolderNote } from "./chat/folderNote.js";
import { retryBox } from "./chat/admission.js";
import { admissionActs, ask, halt, refuse } from "./chat/ask.js";
import { bindWhole, wholeChat } from "./chat/forThisChat.js";
import { atActs, atSign, findFile } from "./chat/atFile.js";
import { bar, field, grow, keepDraft, moveWords, sendOnEnter, write } from "./chat/bar.js";
import { connect, firstSend } from "./chat/connect.js";
import { earlierActs } from "./chat/earlier.js";
import { stopWaiting } from "./chat/later.js";
import { every, everyActs, everyKeys, everyLine, goAgain as askAgain, isEvery, stopEvery } from "./chat/every.js";
import { enterLooks, finderActs, hearFind } from "./chat/finder.js";
import { TOO_LONG, address, aiFor, followOpen, learnMore, leave, look, lastBegun, now, openChat, opensAfter, refresh, stateFor, whyNot } from "./chat/flow.js";
import { goal, goOnActs, goOnLine, goOnOffer, goOnWithList, isGoal } from "./chat/goOn.js";
import { acts as helpActs, suggest } from "./chat/help.js";
import { backgroundActs, followBackground, forgetBackground } from "./chat/background.js";
import { followHelpers, helperActs } from "./chat/helpers.js";
import { forgetQuestions, nextBlank, questionActs } from "./chat/keptQuestions.js";
import { column, columnLook, find, firstWords, listBox, nameAgents, nameOfChat } from "./chat/list.js";
import { opening, readWaits } from "./chat/opening.js";
import { setupAi, whySetup } from "./chat/flow.js";
import { KEY, loadMarks, markActs, marksAgain, shown } from "./chat/marks.js";
import { copyActs } from "./chat/copyFolder.js";
import { acts as menuActs, hold, mayGo, pdfsFor, takeFiles } from "./chat/menus.js";
import { acts as kindActs, kinds } from "./chat/kinds.js";
import { newsActs, noteNews, watchOthers } from "./chat/news.js";
import { isPrivate, notPrivate, privateActs, promise, stillOpen } from "./chat/private.js";
import { projectActs } from "./chat/project.js";
import { helper, leaveProgram, problem, programActs } from "./chat/program.js";
import { programProblem } from "./chat/programView.js";
import { allChats, canMove, checkVisit, discover, options, rawId, read, unreadHelpers } from "./chat/server.js";
import { readServers } from "./chat/servers.js";
import { bestOf, elsewhere, leaveSlash, wordsOf } from "./chat/slash.js";
import { agent, agentLabel, agentName, sample, chatLocation } from "./chat/taskAddress.js";
import { memoryActs } from "./chat/memory.js";
import { shortenActs, showQuestion } from "./chat/shorten.js";
import { stopActs } from "./chat/stopAt.js";
import { CHECKS, observe, loadReviews, projectLink, record, recordActs, rulesAgain } from "./chat/record.js";
import { NO_REASON, serverWords } from "./chat/fails.js";
import { pageActs, pageTyped } from "./chat/pages.js";
import { forgetResults, resultActs } from "./chat/longResult.js";
import { reading, readingActs, readingButtons, silence, startReading } from "./chat/reading.js";
import { saveActs } from "./chat/save.js";
import { bindSetup, fileReview, readAgents, setupActs, startTitle, suggestions, taskSetup } from "./chat/setup.js";
import { whomItReaches } from "./chat/start.js";
import { allcommands, allsmall, decide, readRequests } from "./chat/requests.js";
import { keptNote, planActs, planBefore, planCard, steps } from "./chat/plan.js";
import { planEditActs } from "./chat/planEdit.js";
import { neededActs, neededPaper } from "./chat/needed.js";
import { bringQuestion, handedQuestionActs, questionCard } from "./chat/question.js";
import { tellit, whynot } from "./chat/no.js";
import { again } from "./chat/again.js";
import { allowedHere, endHere, loadAllowed } from "./chat/allowed.js";
import { followMade, madeActs, shutMade } from "./chat/made.js";
import { cardActs, cardOfAddress, followCard, forgetCard } from "./chat/surfaces/card.js";
import { forgetCards } from "./chat/surfaces/cards.js";
import { dock, dockActs, followDock } from "./chat/surfaces/dock.js";
import { arrive, makeActs } from "./chat/a4/make.js";
import { planActs as agentPlanActs } from "./chat/a4/plan.js";
import { dropFiles, forgetPictures, paintPictures } from "./chat/pictures.js";
import { findActs, findAgain, findField, startFind } from "./chat/findHere.js";
import { endLine } from "./chat/aiFacts.js";
import { asideActs } from "./chat/aside.js";
import { nameTab } from "./look/notices.js";
import { forgetThoughts, readThoughts, workActs } from "./chat/workSeen.js";
import { answered, notice as noticeWish, rememberActs } from "./chat/remember.js";
import { keepChoices, keptChoices } from "./chat/kept.js";
import { keepTick, talk } from "./chat/talk.js";
import { fromAddress } from "./chat/setups.js";
import { onTick, tidyActs } from "./chat/tidy.js";
import { showLevel, tuneActs } from "./chat/tune.js";
import { wayMenuActs } from "./chat/ways.js";
import { everyChatActs } from "./chat/always.js";
import { alive, turnsOf, over } from "./chat/turns.js";
import { acts as toldActs } from "./chat/told.js";
import { addTerminal, planEnd, tellFull, terminalEnd, wholeActs } from "./chat/whole.js";
import { acts as besideActs, hearBeside } from "./chat/beside.js";
import { hearWindows } from "./chat/windows.js";
import { acts as standActs, countFiles, stands } from "./chat/stands.js";
import { goOnStudy, studyActs, studyLine } from "./chat/study.js";
import { acts as twoActs, stop as stopSecond, twoAgain } from "./chat/two.js";
import { moveSeconds } from "./chat/waits.js";
import { earlier, emptyLists, sendNext, waitingActs, whileBusy } from "./chat/waiting.js";
import { folderActs, folderNote } from "./folders/card.js";
import { start } from "./look/frame.js";
import { html, fill } from "./look/html.js";
import { ico } from "./look/icons.js";
import { btn, cmd } from "./look/kit.js";
import { keepMyWork } from "./look/parts/account.js";
import { wayActs } from "./look/parts/ways.js";

const IDEAS = ["Explain what an AI agent is", "Write a short mail", "Plan my week"], SHORT = 90; // characters of a pill
const NAMES_READ = 20; // chats whose first words are read for a name, where the server gives none

/* ---- loading ---- */

/** The chat of the address, else the last one, else a new one. */
function requested(chats, sorted) {
  const query = new URLSearchParams(location.search), id = query.get("chat");
  if (query.get("ai") === "codex") return "codex";
  if (!id) return shown({ chats, sorted })[0]?.taskId ?? "new";
  const matches = chats.filter(task => rawId(task.taskId) === id);
  return (matches.find(task => task.taskId === history.state?.chat) ?? matches[0])?.taskId ?? id;
}

async function load() {
  const params = new URLSearchParams(location.search);
  if (params.get("sample") === "1" && !params.has("chat")) return { example: true, agent: agent() };
  const [can, { tasks, error }, programs, agents, sorted, served] = await Promise.all([options(), allChats(person), discover(person),
    agent() === "default" ? undefined : readAgents(person), loadMarks(), readServers(person)]);
  const chats = tasks.filter(alive).sort((one, two) => two.updatedAt - one.updatedAt);
  const id = requested(chats, sorted), open = chats.find(task => task.taskId === id);
  const role = !can.demo && chatRole(person);
  const personal = account(person) && !person.isAdmin && !can.demo && !role;
  const state = { me: person, served, agent: agent(), ...(agents && { agents }), project: params.get("project"), score: params.get("tool") === "score",
    canBuild: personal, canCopyChat: personal && localStudio(location), role, readOnly: Boolean(role), can, chats, sorted, programs, names: {},
    late: error?.name === "TimeoutError", listNotice: error?.name === "TimeoutError" ? "" : unreadHelpers(error) };
  if (!open && !["codex", "new"].includes(id) && !/^[a-zA-Z0-9_-]{8,128}$/.test(id)) {
    return { ...state, ...stateFor(state, null), notice: programProblem(error ?? { code: "CHAT_NOT_FOUND" }) };
  }
  try {
    const chat = ["codex", "new"].includes(id) ? null : await read(id);
    const folder = id === "new" && params.get("folder") === "1";
    const chosen = folder && can.scope?.ready && !can.demo && can.scope.digest;
    const start = stateFor(state, chat);
    if (!chat && start.notice) history.replaceState(history.state, "", chatLocation("new")); // from here on this window knows the place (kept.js), or the person chooses the folder again
    const named = id === "new" && !can.demo && (params.get("setup") ?? keptChoices().setup), setup = named && await fromAddress({ ...state, ...start }, named);
    if (id === "new" && params.has("setup")) history.replaceState(history.state, "", chatLocation("new")); // from here on this window keeps it (kept.js)
    return { ...state, ...start, ...(id === "codex" && { ai: helper, folder: null, work: false, without: false, notice: "" }),
      work: folder || id !== "codex" && start.work || Boolean(chat && params.has("agent") && !chat.task.terminal), ...(folder && { web: false }), ...(chosen && !start.notice && { folder: chosen }), ...setup,
      ...(folder && !chosen && { notice: can.scope?.message || "A folder is unavailable. Only this chat is selected." }),
      ...(chat && { names: { [id]: firstName(chat) } }) };
  } catch (error) {
    // Without a number in the address nobody asked for this chat, so a new one begins. The list still has it.
    if (error.code === TOO_LONG && open) return { ...state, ...stateFor(state, null), full: params.has("chat") && id };
    // The other chats and a new one stay in reach, also when the address names a chat that has ended.
    const unchecked = error?.code === "NATIVE_EVIDENCE_UNAVAILABLE";
    const notHere = error?.status === 404 && !open?.helperId; // it has ended, it is gone, or it belongs to somebody else. The person goes on in a new one
    const other = notHere && error.data?.detail?.agentId; // an own chat, with another agent than the address names
    if (other) { location.replace("./chat?" + new URLSearchParams({ agent: other, chat: id })); return new Promise(() => {}); }
    if (notHere) history.replaceState(history.state, "", chatLocation("new"));
    if (!open?.helperId && !unchecked && !notHere) throw error;
    return { ...state, ...stateFor(state, null), notice: unchecked || notHere ? error.message : programProblem(error) };
  }
}

const firstName = ({ events, task }) => firstWords(turnsOf(events, task)[0]?.you ?? "");

/** Names for a server that gives none: the first words of each chat. They come one after the other, into the open list. */
async function learnNames(api) {
  for (const task of api.state.chats.slice(0, NAMES_READ)) {
    if (api.state.signedOut) return;
    if (canMove(task) || task.terminal || api.state.names[task.taskId]) continue;
    const name = await read(task.taskId).then(firstName).catch(() => "");
    if (api.state.signedOut) return;
    if (!name) continue;
    api.set({ names: { ...api.state.names, [task.taskId]: name } });
    for (const place of document.querySelectorAll(`.c-open[data-val="${task.taskId}"] strong`)) place.textContent = name;
  }
}

/* ---- drawing ---- */

/** An agent with a job is asked for that job, and what it knows about it. */
function ideas({ agent: id, agents }) {
  const job = id !== "default" && agents?.find(a => a.agentId === id)?.primaryTask;
  return job ? [...(job.length <= SHORT ? [job] : []), "What is your job?", "What must you never do?"] : IDEAS;
}

/** The way to the other chats, where the window has no room for their column. */
const toChats = html`<button type="button" class="c-act c-all" data-act="chats">${ico("list", 20)}<span>Chats</span></button>`;

const roleNote = role => html`<div class="pane c-role" data-lamp><p>${role.text}</p>
  ${btn(role.label, { to: role.to, go: true })}
  <p class="small">An owner can give you the role Operator. Then you can chat here.</p></div>`;

const firstNote = view => {
  const setup = setupAi(view), last = lastBegun(view); // without an order, the AI that this browser chose last, or that of the newest chat
  const usual = setup ?? (!view.can.start?.damaged && forNew(view.can, ordered(view.can)[0] ?? recall()[0] ?? (last && known(last))));
  const moved = usual && offerOf(view.can, usual)?.addressChange;
  if (moved) return html`<p class="small" role="status">${renew(moved)}</p>`;
  const name = agentName(view.agent, view.agents), text = whyNot(view.can, view.ai, setup, name) || whySetup(view.can, view.ai, setup, name, lastBegun(view));
  return text && html`<p class="small" role="status">${text}${!setup && view.can.start?.damaged && html` <a class="link" href="./about-you">Open About you</a>`}</p>`;
};

/** `amc chat` begins with the usual AI of this person, so another one is named. */
const sameInTerminal = (view) => {
  const { agent, ai, can } = view, usual = aiFor(can, lastBegun(view)), name = ai?.model && !madeUp(ai) && !(usual && same(ai, usual)) && `${ai.provider}/${ai.model}`;
  return cmd(["amc chat", agent !== "default" && `--agent ${agent}`, name && `--ai ${/^[\w./:@+-]+$/.test(name) ? name : `'${name.replaceAll("'", "'\\''")}'`}`].filter(Boolean).join(" "), "The same in the terminal");
};
const fresh = (view, me, state) => view.role ? html`${view.chats.length > 0 && toChats}<div class="c-start">
  <h1>Chat</h1>${view.notice && html`<p role="alert">${view.notice}</p>`}${roleNote(view.role)}${dock()}</div>` : html`${view.chats.length > 0 && toChats}<div class="c-start">
  ${opening(state)}${projectLink(view)}<h1 id="nativeTasksTitle">${startTitle(view, view.greeting ?? greetingName(me))}</h1>${whomItReaches(view)}${view.notice && html`<p role="alert">${view.notice}</p>`}${promise(view)}${!view.ai?.helperId && wholeChat()}${bar(view, true)}${endLine(view)}${firstNote(view)}${kinds(view)}${keepMyWork(me)}
  ${view.chats.length === 0 && !view.work && (view.can.owner || me?.thisComputer) && html`<p class="small"><a class="link" href="./settings#start">Set AMC up in four steps</a></p>`}
  <div class="pills c-ideas" role="group" aria-label="Ideas to start with">${view.work ? suggestions() : ideas(view).map((idea) =>
    html`<button type="button" class="pill" data-act="idea" data-val="${idea}">${idea}</button>`)}</div>
  ${dock()}${view.stale && html`<button type="button" class="btn" data-act="recheck">Refresh status</button>`}
  ${view.work && taskSetup(view)}${!view.ai?.helperId && sameInTerminal(view)}</div>`;

const menuButton = (work, { helperId }) => html`<button type="button" class="c-round" data-act="chat-menu" aria-label="${helperId ? "Save this chat or put it away" : work ? "More for this chat" : "Name, save or remove this chat"}">${
  ico("more", 22)}</button>`;
const titleOf = view => view.task ? nameOfChat(view.task, view.names) : firstWords(view.turns[0].you);

/** What AMC recorded about the chat. The card of a bad end says it in plain words, so the record is for Pro then, as long as nothing
 *  else in it needs a look. A reason that only the record has stays under the card, and so does all that did not end cleanly. */
function recorded(view) {
  const { task: t, fail } = view, shown = record(view);
  const unclean = !view.stale && !view.busy && t?.cleanup?.map((words) => html`<p class="c-note">${words}</p>`);
  if (!shown || !fail || !view.turns.length || view.stale || view.busy || t.approvals?.length || t.approvalError || t.queue || t.trial || t.recovery
    || t.resumeBlockedReason || t.continuedBy || t.history?.status === "unavailable" || t.verification !== "not-verified"
    || ["pending", "failed", "unavailable"].includes(t.validation?.status) || CHECKS.includes(t.completion?.reason)) return html`${unclean}${shown}`;
  const { plain } = serverWords(t, fail);
  return html`${unclean}${NO_REASON.includes(fail.kind) && plain && html`<p class="c-note simple-only">${plain}</p>`}<div class="pro">${shown}</div>`;
}
const conversation = (view, me) => html`<header class="c-head">${toChats}<h1>${agentLabel(view.agent, view.agents, titleOf(view))}<span data-named>${titleOf(view)}</span></h1>${!view.readOnly && view.task && menuButton(view.work, view.task)}${projectLink(view)}</header>${findField(view)}
  <div class="c-scroll" tabindex="0" role="region" aria-label="Conversation">${promise(view)}${!view.stale && talk({ ...view, card: planCard(view) || neededPaper({ ...view, me }) || questionCard(view) || keptNote(view) })}${!view.pending && recorded(view)}</div>
  ${readingButtons()}<div class="c-dock">${view.notice && html`<p id="nativeTaskNotice" role="status">${view.notice}</p>`}
    ${view.task?.pendingExampleStart && !view.task.sessionId && !view.readOnly && html`<button type="button" class="btn"
      id="nativeTaskCancel" data-act="cancel-start">Cancel pending start</button>`}
    ${view.role ? roleNote(view.role) : html`${retryBox(view)}${view.stale && html`<button class="btn" id="nativeTaskReconnect" data-act="recheck">Reconnect and refresh status</button>`}
    ${!view.stale && allowedHere(view)}${!view.stale && planBefore(view.task ?? undefined)}${!view.stale && steps(view.task, goOnOffer(view))}${goOnLine(view)}${stands(view)}${planEnd(view) || (view.task?.trial || view.task?.queue ? html`
      ${view.task.queue && view.busy && html`<button class="btn" data-act="stop">Stop</button>`}
      <button class="btn" data-act="new">New chat</button>` : view.task?.terminal ? terminalEnd(view) : over(view.task) ? !view.fail && html`<div class="pane c-over"><p>This chat is finished. What was said stays here.</p>
      <div class="actions">${canGoOn(view) && btn("Go on in a new chat", { act: "go-on-new", icon: "chat" })}${btn("New chat", { act: "new", go: true, icon: "plus" })}</div></div>` : html`${studyLine(view)}${bar(view)}`)}${keepMyWork(me)}${!view.ai?.helperId && !view.task?.terminal && sameInTerminal(view)}`}</div>`;

let person = null;
function render(state) {
  if (state.example) return sample(state.agent, state.agreed, clinicOwner(person));
  const view = now(state), isNew = !view.task && view.turns.length === 0;
  return html`<div class="c-room${isNew && " is-new"}"${columnLook(state)}>${column(state)}
    <section class="c-talk">${stillOpen(view)}${isNew ? fresh(view, person, state) : conversation(view, person)}</section></div>`;
}

/* ---- after every drawing ---- */

let place = { of: "", top: 0 }; // which conversation stands there, and how far it is scrolled
/** A new question goes to the top of the window with its answer below it. Else the conversation stays where it was. */
function putInPlace(scroller, of) {
  const last = scroller.querySelector(".is-last");
  scroller.scrollTop = place.of === of ? place.top : (last?.offsetTop ?? 12) - 12;
  place = { of, top: scroller.scrollTop };
  scroller.addEventListener("scroll", () => { place.top = scroller.scrollTop; }, { passive: true });
}

let first = true;
function mount(main, api) {
  if (api.state.example) return;
  const box = field(), { state } = api, scroller = main.querySelector(".c-scroll");
  if (scroller) putInPlace(scroller, `${state.open} ${now(state).turns.length}`);
  find(main.querySelector(".c-list"));
  hold();
  paintPictures(main);
  grow(box);
  for (const it of [box, main.querySelector("#c-after")]) it?.addEventListener("keydown", sendOnEnter);
  box?.addEventListener("keydown", (event) => nextBlank(event, api));
  box?.addEventListener("keydown", (event) => earlier(event, api));
  box?.addEventListener("input", (event) => typed(box, api, event));
  box?.addEventListener("paste", (event) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    void takeFiles(api, files);
  });
  main.querySelector("#c-file")?.addEventListener("change", ({ target }) => { void takeFiles(api, [...target.files]); });
  void loadReviews(api);
  bindSetup(api);
  bindWhole(() => reviewAgain(api));
  readRequests(api);
  loadAllowed(api);
  void suggest(api);
  followOpen(api);
  moveSeconds(api);
  void showLevel(api);
  followHelpers(api);
  followBackground(api);
  void readFolderNote(api);
  void countFiles(api);
  noteNews(api);
  reading(api);
  findAgain();
  const titleView = state.chat || state.sent ? now(state) : null;
  nameTab(titleView ? titleOf(titleView) : "Chat", titleView && isPrivate(titleView));
  bringQuestion(state);
  followMade(api);
  followCard(api);
  followDock();
  readWaits();
  twoAgain(state);
  if (state.open === "new" && !state.chat) keepChoices(state, aiFor(state.can, lastBegun(state), setupAi(state)));
  if (state.fresh) showQuestion();
  queueMicrotask(() => { nameAgents(api); pdfsFor(api); });
  if (state.fresh) queueMicrotask(() => { sendNext(api); goOnStudy(api); });
  queueMicrotask(() => { askAgain(api); }); // the time can have come while an answer was written // one drawing must not start inside another
  goOnWithList(api); // after both: a waiting message of the person goes first, then the next part of a research
  if (!first) return;
  first = false;
  // With a mouse the person can write at once. On a phone the keyboard would jump over the page.
  if (matchMedia("(hover: hover)").matches) box?.focus({ preventScroll: true });
  void folderNote(api);
  void learnMore(api);
  void learnNames(api);
  void addTerminal(api);
  if (api.state.full) { address("new", "replaceState"); void tellFull(api, api.state.full); }
  cardOfAddress(api);
  const visit = new AbortController();
  const { signal } = visit;
  observe(api, signal);
  arrive(api);
  watchOthers(api, signal);
  hearFind(api, () => api.show(listBox(api.state), { label: "Your chats", look: "menu c-pop" }), signal);
  startReading(signal);
  startFind(signal);
  hearBeside(signal);
  dropFiles(main, { ready: () => Boolean(field()) && !api.state.readOnly && !document.getElementById("pop").open,
    take: (files) => { void takeFiles(api, files); }, refuse: (why) => api.toast(why, { stay: true }) }, signal);
  addEventListener("amc-session-ended", () => {
    nameTab("Chat");
    visit.abort();
    leave();
    stopSecond();
    emptyLists();
    forgetPictures();
    forgetThoughts();
    forgetQuestions();
    forgetResults();
    silence();
    shutMade();
    forgetCard();
    forgetCards();
    forgetBackground();
    stopWaiting();
    stopEvery();
    person = null;
  }, { once: true });
  addEventListener("offline", () => {
    if (!api.state.work && !api.state.folder || api.state.pending) return;
    leave();
    api.draw({ readingStatus: null, stale: true, notice: "Connection lost. Refresh status before acting. Work may still be running." });
  }, { signal });
  addEventListener("pagehide", () => { silence(); leaveProgram(api); leave(); stopSecond(); }, { signal });
  addEventListener("pageshow", event => { if (event.persisted) location.reload(); }, { signal });
  addEventListener("popstate", () => {
    api.shut();
    const id = requested(api.state.chats, api.state.sorted);
    if (id === "codex" || agent() !== api.state.agent || id === "new" && location.search.includes("folder=1")) location.reload();
    else void openChat(api, id, "replaceState").catch(error => problem(api, error));
  }, { signal });
  /** The page can be old: the person comes back to it, or another window changed a chat. */
  const again = () => { const before = api.state; if (!document.hidden) void checkVisit().then(() => refresh(api)).then(() => marksAgain(api, before)).then(() => noteNews(api)).then(() => rulesAgain(api)).catch(() => undefined); };
  document.addEventListener("visibilitychange", again, { signal });
  hearWindows(again, signal, KEY);
  addEventListener("amc-house-changed", ({ detail }) => { if (detail?.type === "HOUSE_RULES_CHANGED") void rulesAgain(api).catch(() => undefined); }, { signal });
  if (api.state.late) { // AMC was busy when the page asked for the helper chats, so the page asks once more
    const soon = setTimeout(again, 5000);
    signal.addEventListener("abort", () => clearTimeout(soon), { once: true });
  }
  // Another chat waits now, or a request changed. While this chat works, its list comes with its own answer.
  addEventListener("amc-requests-changed", () => {
    if (!document.hidden && !document.querySelector("dialog[open]") && !now(api.state).busy) void refresh(api).catch(() => undefined);
  }, { signal });
  document.addEventListener("input", ({ target }) => { seek(target, api); onTick(target, api, fill); if (target.matches(".w-wrap input")) keepTick(target); }, { signal });
  document.addEventListener("keydown", stepThrough, { signal });
  document.addEventListener("toggle", (event) => { // it does not bubble
    void readThoughts(event, api);
    if (event.target.id === "c-kept" && event.target.open) event.target.scrollIntoView({ block: "nearest" }); // it is the last thing of the chat
  }, { signal, capture: true });
  document.addEventListener("keydown", (event) => {
    enterLooks(event, api);
    everyKeys(event, api);
    if (event.key !== "Enter" || event.isComposing || !event.target.matches?.("[data-seek]")) return;
    event.preventDefault();
    const { dataset: { seek: kind }, value } = event.target, left = offeredLines(event.target).filter((line) => !line.hidden), wanted = value.trim().toLowerCase();
    const best = kind === "skill" ? bestOf(left, wanted) : left[0];
    if (best) return best.click();
    if (kind !== "skill") return;
    api.shut();
    write(`/${value}`);
    keepDraft(api.state.open, `/${value}`);
    api.set({ typed: `/${value}` });
    field().focus();
  }, { signal });
}

/** "Review files and message" shows what goes out now. */
function reviewAgain({ state }) {
  const preview = document.getElementById("c-review");
  if (preview && state.files.length) fill(preview, fileReview(state));
}

function typed(box, api, event) {
  const { state, set } = api;
  set({ typed: box.value });
  grow(box);
  reviewAgain(api);
  // What waits for a reload: a question that did not arrive, and what stands in the field.
  keepDraft(state.open, [state.heldQuestion || !state.sent?.there && state.sent?.text, box.value].filter(Boolean).join("\n\n"));
  if (box.value === "/" && !state.ai?.helperId && !event.inputType?.startsWith("delete")) {
    document.querySelector('[data-act="add"]').click();
    box.focus(); // a pressed button takes the focus. The list loads first, and the next letters belong to the message until it stands there
  }
  atSign(event, box, api);
  pageTyped(event, api);
}

const offeredLines = (seek) => [...seek.parentElement.querySelectorAll('.c-offer, [data-act="take"], [data-act="skill"], [data-act="offers"], [data-act="at-take"], [data-act="at-helper"]')];

/** Up and Down go from the search field of a box through the lines below it, and back. */
function stepThrough(event) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key], box = step && event.target.closest?.(".pop-in")?.querySelector("[data-seek]");
  if (!box || event.isComposing) return;
  const all = [box, ...offeredLines(box).filter((line) => !line.hidden)], at = all.indexOf(event.target);
  if (at < 0) return;
  event.preventDefault();
  all[at + step]?.focus();
}

/** The search fields: over the list of chats, over a long list of AIs, over everything after a slash, and over the files after an @. */
function seek(target, api) {
  const { say } = api;
  if (target.dataset.seek === "file") findFile(target, api);
  else if (target.matches("[data-find]")) {
    const left = find(target.closest(".c-list, .c-listpop"));
    say(left === 1 ? "1 chat" : `${left} chats`);
  } else if (target.matches("[data-seek]")) {
    const wanted = target.value.trim().toLowerCase();
    const lines = offeredLines(target);
    const words = target.dataset.seek === "name" ? (line) => line.querySelector("strong").textContent.toLowerCase() : wordsOf; // a price is no name
    for (const line of lines) {
      line.hidden = !words(line).includes(wanted);
      const row = line.closest(".c-mine"); // with the button beside it
      if (row) row.hidden = line.hidden;
    }
    const none = document.getElementById("c-none");
    if (none) none.hidden = lines.some((line) => !line.hidden);
    // The whole name and a space, as the page of a new skill says it: the person goes on writing the message.
    if (target.dataset.seek === "skill" && target.value.endsWith(" ")) lines.find(({ dataset: { act, val } }) => act === "skill" && val === wanted)?.click();
  }
}

/* ---- the presses ---- */

const acts = {
  ...kindActs, ...pageActs,
  async decide(step, button, api) {
    await decide(step, button, api);
    await look();
  },
  whynot,
  tellit,
  allsmall, allcommands,
  "allowed-end": endHere, "ask-again": again,
  practice(answer, _, api) { if (api.state.example) api.draw({ agreed: answer }); },
  ...recordActs,
  ...markActs,
  ...finderActs, ...findActs, ...asideActs,
  ...admissionActs,
  ...setupActs,
  ...answerActs, ...standActs, ...besideActs, ...toldActs,
  ...programActs,
  ...menuActs, ...copyActs,
  // The copy of this chat is gone. The words wait in a new chat, so the person sees where it works before they go out.
  "copy-new": (_, button, api) => { helpActs.back(_, button, api); return menuActs["new-access"](_, button, api); },
  ...tuneActs,
  ...helperActs,
  ...backgroundActs,
  ...earlierActs,
  ...memoryActs,
  ...shortenActs,
  ...stopActs,
  ...helpActs,
  ...twoActs,
  ...studyActs, ...pictureActs,
  ...wholeActs,
  ...tidyActs,
  ...saveActs,
  ...newsActs,
  ...privateActs,
  ...projectActs,
  ...wayActs,
  ...rememberActs,
  "offer-agent"(index, button, api) {
    answered(api);
    api.draw({ fresh: false });
    return makeActs["agent-make"](index, button, api);
  },
  ...planActs,
  ...planEditActs,
  ...wayMenuActs, ...everyChatActs, ...neededActs,
  ...handedQuestionActs,
  ...goOnActs,
  ...waitingActs, ...everyActs,
  ...atActs,
  ...madeActs, ...dockActs, ...cardActs, ...makeActs, ...agentPlanActs,
  ...questionActs,
  ...readingActs,
  ...resultActs, ...workActs,
  slash: (act, _, api) => act === "fork" ? acts.control(act, leaveSlash(act, api), api) : acts[act](undefined, leaveSlash(act, api), api), elsewhere,
  ...folderActs(),
  /** The button is free again at once: AMC takes some seconds to start a chat, and the answer can be stopped meanwhile. */
  async send(_, form, api) {
    const other = form?.dataset?.other === "";
    delete form?.dataset?.other;
    if (!await mayGo(api)) return;
    if (api.state.pending || api.state.stale) return;
    if (api.state.readOnly) return api.draw({ notice: "Only an operator or owner can send messages." });
    if (isGoal(field().value)) return goal(api, field().value);
    if (isEvery(field().value)) return api.state.goOn && !everyLine(api.state) ? refuse(api, "AMC goes on by itself in this chat now. Press “Stop going on” first.") : every(api, field().value);
    if (now(api.state).busy && !api.state.ai?.helperId) return whileBusy(api, other);
    if (!api.state.ai && field().value.trim()) return firstSend(api);
    if (!now(api.state).busy && form?.dataset?.act !== "idea") noticeWish(api, field().value);
    if (api.state.ai?.helperId) return ask(api, field().value, api.state.files);
    const { change } = api.state;
    void ask(api, field().value, api.state.files, change ? change.n - 1 : undefined, false, false, Boolean(change));
    return undefined;
  },
  idea(text, button, api) {
    write(text);
    keepDraft(api.state.open, text);
    return acts.send(undefined, button, api);
  },
  who: (_, button, api) => (api.state.ai ? menuActs.who(_, button, api) : connect(api)),
  ways: (way, _, api) => connect(api, { way }),
  stop: (_, __, api) => halt(api),
  async open(id, _, api) {
    api.shut();
    if (opensAfter(api, id)) return;
    try { await openChat(api, id); } catch (error) {
      if (!id.startsWith("program:")) throw error;
      problem(api, error);
    }
  },
  async new(_, __, api) {
    api.shut();
    if (opensAfter(api, "new")) return;
    const { open, chat } = api.state;
    if (over(chat?.task)) moveWords(open, "new"); // typed, or waiting to go out, in a chat that was closed meanwhile: it has no place for them
    notPrivate();
    await openChat(api, "new");
    field()?.focus();
  }
};

void start({
  page: "chat", title: "Chat", render, acts, mount,
  load: async ({ me }) => { person = me; return load(); }
});
