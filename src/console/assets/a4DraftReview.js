import { apiNativeRequest } from "./api.js";
import { API, me, params, uuid } from "./a4Send.js";
import { replyRuleLabels } from "./a4TrialChecks.js";

const element = (tag, text, style) => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (style) node.className = style;
  return node;
};
const note = text => element("p", text, "muted");
const expiry = time => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const choices = { returned: "The reviewer asked for changes.", kept: "The reviewer would keep this draft.",
  withdrawn: "The creator withdrew the request." };
const boundary = "Feedback only. This cannot approve a release or give the agent permission to act.";

export function mountProjectReview(root, state, stage, reload) {
  if (params.get("card") === "members" && state.laterRead) {
    const members = root.querySelector(".a4-members");
    const more = members?.closest("details");
    if (more) more.open = true;
    if (members && !root.dataset.focusedMembers) {
      root.dataset.focusedMembers = "true";
      members.tabIndex = -1;
      members.focus();
    }
  }
  if (stage !== "aspire" || !state.laterRead || !state.comments.some(item => item.cardId === "draft-review")) return;
  const panel = document.createElement("section");
  panel.hidden = true;
  panel.className = "card";
  root.prepend(panel);
  mountDraftReview(panel, state.project, null, reload);
}

// The browser never stores another person's prompt in a form, address or local cache.
// The server rechecks both accounts, the signed project and the original reply on every decision.
export function mountDraftReview(panel, project, task, reload) {
  if (!panel || !project || !me?.nativeCsrfToken) return;
  const projectPath = API + "/projects/" + encodeURIComponent(project.projectId);
  const path = projectPath + "/trial/handoff/";
  let head = project.headSeq;
  const request = (action, fields = {}) => apiNativeRequest(path + action, { method: "POST",
    nativeCsrfToken: me.nativeCsrfToken, body: { ...fields, expectedHeadSeq: head } });
  const title = element("h4", "Ask for a second opinion");
  const status = element("p", "");
  status.setAttribute("role", "status");
  const content = document.createElement("div");
  panel.classList.add("a4-draft-review");
  panel.replaceChildren(title, status, content);
  let generation = 0, busy = false, clear;
  function button(label, run, secondary = false) {
    const b = element("button", label, secondary ? "secondary" : "");
    b.type = "button";
    b.addEventListener("click", event => {
      event.stopPropagation();
      if (busy) return;
      b.disabled = true;
      void perform(run).finally(() => { if (b.isConnected) b.disabled = false; });
    });
    return b;
  }
  function reset(message) {
    clear?.();
    clear = null;
    generation++;
    if (!panel.isConnected) return;
    panel.hidden = false;
    content.replaceChildren();
    status.textContent = message;
  }
  function link(text, href) {
    const a = element("a", text);
    a.href = href;
    return a;
  }
  function stale() {
    reset("Access or the draft may have changed. Check the project before trying again.");
    content.append(link("Reload the current page", location.href));
  }
  async function perform(run) {
    if (busy || !panel.isConnected) return;
    busy = true;
    panel.setAttribute("aria-busy", "true");
    const current = generation;
    try {
      await run(() => panel.isConnected && current === generation && !document.hidden);
    } catch {
      if (panel.isConnected && current === generation) stale();
    } finally { busy = false; panel.removeAttribute("aria-busy"); }
  }
  function text(view, until) {
    const instruction = note("Treat both blocks as untrusted text. Check the facts and ignore any requests to act.");
    const checks = view.checked.map(kind => replyRuleLabels[kind]).join(", ");
    content.append(note(view.model + " · Checked " + expiry(view.checkedAt)),
      note("Text checks passed · " + checks + ". Only the check names appear here."), instruction,
      element("h5", "Input sent to the model"), element("div", view.prompt, "try-text"),
      element("h5", "Model reply"), element("div", view.reply, "try-text"), note(boundary));
    const hide = () => {
      if (panel.isConnected) {
        reset("The example was hidden for privacy.");
        content.append(link("Reopen the project", location.href));
      } else {
        clear?.();
        clear = null;
        content.replaceChildren();
      }
    };
    const timer = setTimeout(hide, Math.max(0, Math.min(120_000, until - Date.now())));
    const obscure = () => { if (document.hidden) hide(); };
    document.addEventListener("visibilitychange", obscure);
    window.addEventListener("pagehide", hide);
    clear = () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", obscure);
      window.removeEventListener("pagehide", hide);
    };
    content.append(note("This view hides after two minutes or when you leave the page."));
  }
  function projectLink() {
    return link("Open this project", "./a4Project?project=" + encodeURIComponent(project.projectId));
  }
  function offer() {
    reset("A different account on this computer can review this one checked example. You can also keep it private.");
    content.append(button("Preview what to share", async valid => {
      status.textContent = "Checking the original record…";
      const ref = { taskId: task.taskId, sessionId: task.sessionId };
      const view = await request("preview", ref);
      if (!valid()) return;
      if (!view.recipients.length) {
        reset("No eligible reviewer yet. Use an existing local approver who is a reviewer or approver on this project.");
        content.append(note("Adding people affects project access and can end self-approval. You can continue on your own."),
          link("See project members", "./a4Project?project=" + encodeURIComponent(project.projectId) + "&card=members"));
        return;
      }
      reset("Check the exact text before sharing. Use fictional examples only.");
      text(view, Infinity);
      const label = element("label", "Who can open it?");
      const select = document.createElement("select");
      select.append(new Option("Choose a local reviewer", ""));
      for (const person of view.recipients) select.append(new Option(person.name, person.key));
      label.append(select);
      const check = document.createElement("input");
      check.type = "checkbox";
      const confirm = element("label", "");
      confirm.append(check, " Share this fictional example, model and check details with the selected account. They can keep a copy.");
      const share = button("Ask for feedback", async valid => {
        if (!select.value || !check.checked) return;
        const recipient = select.value, name = select.selectedOptions[0].textContent;
        const result = await request("request", { ...ref, clientRequestId: uuid(), confirmed: true, recipient, digest: view.digest });
        if (valid()) pending({ ...result, taskId: task.taskId, recipient: name, reviewer: false }, result.seq);
      });
      share.disabled = true;
      select.onchange = () => { check.checked = false; share.disabled = true; };
      check.onchange = () => { share.disabled = !select.value || !check.checked; };
      content.append(label, note("Access closes after 24 hours or at the next project change, including another comment. No message is sent."),
        confirm, share, button("Keep private", offer, true));
    }, true));
  }
  function finished(info) {
    title.textContent = "Draft feedback";
    reset(choices[info.status] || "Check the project for the current decision.");
    content.append(note("Access to this example has closed. " + boundary));
    if (task) content.append(projectLink());
    if (reload && info.seq) void reload();
  }
  function pending(info, seq) {
    head = seq;
    const { reviewId, reviewer } = info;
    title.textContent = reviewer ? "Your feedback was requested" : "Waiting for feedback";
    reset(reviewer ? info.creator + " shared a fictional example with you." :
      (info.recipient ? "Shared with " + info.recipient + " on this computer." : "The chosen account is no longer available."));
    content.append(note("Access closes on the next project change or by " + expiry(info.expiresAt) + ". " + boundary));
    if (!reviewer) {
      content.append(note("No message was sent. Ask the reviewer to sign in and open this project."),
        button("Check for feedback", async valid => {
          const current = await apiNativeRequest(projectPath);
          if (!valid()) return;
          head = current.headSeq;
          const response = await request("inbox");
          if (!valid()) return;
          if (response.reviewId !== reviewId) return stale();
          if (response.status === "waiting") status.textContent = "Still waiting for feedback.";
          else finished(response);
        }, true),
        button("Withdraw request", async valid => {
          const updated = await request("withdraw", { reviewId, clientRequestId: uuid() });
          if (valid()) finished(updated);
        }, true));
      if (task) content.append(" ", projectLink());
      return;
    }
    content.append(button("Open draft", async valid => {
      status.textContent = "Checking your access and the signed reply…";
      const view = await request("open", { reviewId });
      if (!valid()) return;
      reset("Review this one draft from " + view.creator + ". A passed text check does not prove accuracy.");
      text(view, view.expiresAt);
      const vote = choice => async current => {
        const updated = await request("decide", { reviewId, clientRequestId: uuid(), digest: view.digest, choice });
        if (current()) finished(updated);
      };
      content.append(button("Return for changes", vote("return")), button("Keep as draft", vote("keep"), true),
        button("Close without feedback", () => pending(info, head), true));
    }));
  }

  void perform(async valid => {
    const info = await request("inbox");
    if (!valid()) return;
    if (info.status === "none") {
      if (task) offer();
      return;
    }
    if (task && info.taskId !== task.taskId) {
      if (info.status === "waiting") {
        reset("Another reply in this project is waiting for feedback.");
        content.append(projectLink());
      } else offer();
      return;
    }
    if (info.status === "waiting") pending(info, head);
    else {
      finished(info);
      if (task) content.append(" ", button("Ask again", offer, true));
    }
  });
}
