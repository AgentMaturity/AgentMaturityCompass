const form = document.getElementById("stage-editor");
const readOnly = form.dataset.readonly === "true";
const selection = form.elements.snapshot;
const instructions = form.elements.instructions;
const save = form.querySelector('[value="save"]');
const prepare = form.querySelector('[value="prepare"]');
const apply = form.querySelector('[value="apply"]');
const preview = document.getElementById("preview");
const status = document.getElementById("stage-status");
const system = document.getElementById("system-message");
let revision = null;
let subject = null;
let generation = 0;
function clearPreview() {
  subject = null;
  apply.disabled = true;
  preview.textContent = "";
}
function clearRevision() {
  generation++;
  clearPreview();
  revision = null;
  prepare.disabled = false;
  save.disabled = true;
  system.textContent = "";
  instructions.value = "";
}
selection.addEventListener("input", clearRevision);
instructions.addEventListener("input", () => { generation++; clearPreview(); prepare.disabled = true; });
form.addEventListener("submit", async event => {
  event.preventDefault();
  const action = event.submitter?.value;
  if (!action) return;
  const ticket = ++generation;
  const selected = selection.value.trim();
  const expected = form.dataset.head || null;
  let body;
  if (action === "open") body = { action, snapshot: selected };
  else if (action === "save" && revision) body = { action, snapshot: selected, parentSha256: revision.sha256, instructions: instructions.value };
  else if (action === "prepare") body = { action, expected, target: selected };
  else if (action === "apply" && subject) body = { action, expected, target: selected, subject };
  else return;
  if (action === "open") {
    revision = null; save.disabled = true; system.textContent = ""; instructions.value = "";
  }
  clearPreview();
  try {
    const response = await fetch(location.href, { method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": form.dataset.csrf },
      body: JSON.stringify(body) });
    const result = await response.json();
    if (ticket !== generation) return;
    if (!response.ok) throw Error(result.error || "The stage request failed.");
    if (action === "open") {
      revision = result;
      system.textContent = result.systemMessage;
      instructions.value = result.instructions;
      save.disabled = readOnly; prepare.disabled = false;
      status.textContent = "Opened verified revision " + result.sha256 + ".";
    } else if (action === "save") {
      clearRevision(); selection.value = result.snapshot;
      status.textContent = "Saved signed revision " + result.sha256 + ". Preview its stage change before release.";
    } else if (action === "prepare") {
      subject = result.subject.sha256;
      apply.disabled = readOnly;
      preview.textContent = JSON.stringify(result, null, 2);
      status.textContent = "Stage change ready for independent review.";
    } else {
      clearRevision(); selection.value = "event:" + result.event; form.dataset.head = result.event;
      document.getElementById("stage-head").textContent = result.event;
      status.textContent = "Applied approved stage change " + result.event + ".";
    }
  } catch (err) {
    if (ticket === generation) status.textContent = err.message;
  }
  if (ticket === generation || action === "save" || action === "apply") status.focus();
});

const streamForm = document.getElementById("stage-stream");
if (streamForm) {
  const stop = document.getElementById("stop-preview"), output = document.getElementById("live-output");
  let active;
  stop.addEventListener("click", () => active?.abort());
  streamForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (active) return;
    active = new AbortController();
    stop.disabled = false;
    const start = streamForm.querySelector("button");
    start.disabled = true;
    output.textContent = "";
    status.textContent = "Starting local preview.";
    try {
      const response = await fetch(location.href, {method:"POST",credentials:"same-origin",signal:active.signal,
        headers:{"content-type":"application/json","x-amc-native-intent":"task-workspace-v1","x-amc-native-csrf":form.dataset.csrf},
        body:JSON.stringify({action:"stream",event:form.dataset.head,prompt:streamForm.elements.prompt.value,maxTokens:Number(streamForm.elements.tokens.value)})});
      if (!response.ok) throw Error((await response.json()).error || "Preview unavailable.");
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let remaining = "", ended = false;
      for (;;) {
        const {value,done}=await reader.read();
        if (done) break;
        const lines=(remaining+value).split("\n"); remaining=lines.pop();
        for (const line of lines) {
          const frame=JSON.parse(line);
          if (frame.kind==="started") status.textContent="Streaming signed revision " + frame.pin.packSha256 + ".";
          if (frame.kind==="text") output.textContent += frame.text;
          if (frame.kind==="result") { ended=true; status.textContent="Local preview " + frame.state + ". Native session " + frame.sessionId + "."; }
          if (frame.kind==="error") throw Error(frame.error);
        }
      }
      if (!ended) throw Error("The preview ended without a settlement.");
    } catch (error) { status.textContent=active.signal.aborted ? "Local preview stopped." : error.message; }
    finally { active=null;stop.disabled=true;start.disabled=false; }
  });
}
