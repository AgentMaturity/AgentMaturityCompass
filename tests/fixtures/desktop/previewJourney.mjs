// The private WK fixture has an empty HOME. Only the sample test supplies a Codex menu entry.
export function previewCatalog(inbox = false) {
  const send = window.fetch;
  window.fetch = async function (input, ...args) {
    const path = new URL(input.url || input, location.href).pathname;
    if (path.includes("/trial/station/")) throw new Error("No station requests in the export test");
    if (path.endsWith("/trial/review") || path.endsWith("/trial/run")) {
      const body = JSON.parse(args[0]?.body || "{}");
      const localInbox = body.provider === "ondevice" && body.connection === "local" && body.practice === true;
      if (inbox ? !localInbox : body.provider !== "stub" || body.connection !== "sample")
        throw new Error("Unexpected desktop test connection");
    }
    const response = await send.call(this, input, ...args);
    if (inbox || path !== "/api/v1/a4/starters" || !response.ok) return response;
    const catalog = await response.json();
    return Response.json({ ...catalog, data: { ...catalog.data, codex: "codex-default" } });
  };
}

// Passed to WKWebView.callAsyncJavaScript by PreviewJourney.m. Use the fixed sample or the bundled Mac model.
export async function previewJourney(digits, code, pin, inbox = false) {
  const find = selector => document.querySelector(selector);
  const button = name => Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === name);
  const wait = async (match, timeout = 25_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (match()) return true;
      await new Promise(resolve => setTimeout(resolve, 140));
    }
    return false;
  };
  const go = (link, code) => {
    link.dataset.nextPage = "yes";
    return { next: true, code };
  };
  if (location.pathname.endsWith("/login")) {
    if (!await wait(() => find("#ownerQr") && find("#ownerContinue"))) return { error: "enrollment" };
    find("#ownerCode").value = digits;
    find("#ownerContinue").click();
    if (!await wait(() => find("#ownerKept")) || document.querySelectorAll("#ownerBackup code").length !== 8 ||
        !find("#ownerConfirm").disabled) return { error: "recovery codes" };
    find("#ownerKept").click();
    return go(find("#ownerConfirm"), "");
  }
  if (location.pathname.endsWith("/desktop-check.html")) {
    find("#evidence").click();
    if (!await wait(() => find("#evidence").files.length === 1)) return { error: "reopening the evidence" };
    find("#code").value = code;
    const recorder = find("#recorder");
    if (!recorder) return { error: "recorder field" };
    const signer = code.split("-")[1];
    if (signer === pin) return { error: "separate recorder and file signing key" };
    recorder.value = signer;
    find("#check").click();
    if (!await wait(() => find("#status").textContent.includes("workspace recorder is different")) ||
        !find("#report").hidden) return { error: "different recorder" };
    recorder.value = pin;
    recorder.dispatchEvent(new Event("input", { bubbles: true }));
    if (find("#status").textContent) return { error: "reset on new recorder" };
    find("#check").click();
    if (!await wait(() => find("#status").textContent)) return { error: "checking the signature" };
    const saved = Object.fromEntries(Array.from(document.querySelectorAll("#facts dt"), dt =>
      [dt.textContent, dt.nextElementSibling?.textContent]));
    if (saved["Workspace recorder"] !== pin || saved["File signing key"] !== signer ||
        !find("#status").textContent.includes("recorder fingerprint matches")) return { error: "recorder comparison" };
    if (inbox) {
      if (saved["Model requests"] !== "1" || saved["Inbox decisions"] !== undefined)
        return { error: "the plain run should not show an inbox grade" };
      find("#evidence").click();
      if (!await wait(() => find("#evidence").files[0]?.name === "inbox.json" && find("#report").hidden))
        return { error: "reopening the decisions" };
      find("#check").click();
      if (!await wait(() => find("#status").className === "ok")) return { error: "checking the decisions" };
      const terms = Array.from(document.querySelectorAll("#facts dt"), dt => dt.textContent);
      if (!terms.includes("Inbox decisions") || terms.filter(name => /^\d+\. /.test(name)).length !== 10)
        return { error: "ten decisions" };
      const raw = JSON.parse(find("#full").textContent);
      const label = raw.result?.observation?.picks === null ? "No score" : "calculated";
      if (raw.begin?.phase !== "begin" || raw.result?.phase !== "result" || raw.run?.monitorFingerprint !== pin ||
          "practice" in raw || !find("#reportTitle")?.textContent.includes(label))
        return { error: "keep calculated scores out of the signed record" };
      return { verified: !find("#report").hidden && find("#status").textContent.includes("both inbox receipts") };
    }
    if (saved["Sample requests"] !== "1" || saved["Model requests"] !== "0" || saved["Requested model"] ||
        !saved.Record?.includes("No AI model ran.")) return { error: "identifying a saved sample" };
    if (find("#replyFile").hidden) return { error: "checking the sample reply" };
    find("#replyFile").open = true;
    find("#replyText").click();
    if (!await wait(() => find("#replyResult").className === "ok")) return { error: "sample text" };
    find("#textChecks").click();
    if (!await wait(() => find("#rulesResult").className === "ok")) return { error: "sample rules" };
    const result = find("#rulesResult").innerText;
    if (!result.includes("Free sample · No AI model ran.") || !result.includes("1 of 1 passed")) return { error: "sample rules notice" };
    return { verified: !find("#report").hidden && find("#status").className === "ok" };
  }
  if (!await wait(() => find('[data-trial-station="health"]'))) return { error: "opening the task builder" };
  find('[data-trial-station="health"]').click();
  button("Use this example").click();
  if (!await wait(() => button("Save and choose a model"))) return { error: "Health pack" };
  button("Save and choose a model").click();
  const shortcut = '[data-quick-model="handoff"]';
  if (!await wait(() => find(shortcut) && !find(shortcut).disabled)) return { error: "connection choices" };
  const picker = find("#trialProvider");
  const submit = find('#trialConnect button[type="submit"]');
  let reviews = 0, runs = 0;
  const send = window.fetch;
  window.fetch = function (input, ...args) {
    const path = new URL(input.url || input, location.href).pathname;
    if (path.endsWith("/trial/review")) reviews++;
    if (path.endsWith("/trial/run") && (++runs > 1 || picker.value !== (inbox ? "ondevice" : "stub"))) throw new Error("Unexpected model request");
    return send.call(this, input, ...args);
  };
  if (inbox) {
    picker.value = "ondevice";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    const modes = find("#trialMode");
    modes.value = "practice";
    modes.dispatchEvent(new Event("change", { bubbles: true }));
    if (find("#trialPracticeNote").hidden || reviews || runs) return { error: "on-device inbox" };
    submit.click();
    if (!await wait(() => button("Run on this Mac")) || reviews !== 1 || runs) return { error: "reviewing the inbox" };
    button("Run on this Mac").click();
    if (!await wait(() => button("Save evidence") && find("#trialPracticeScore"), 130_000))
      return { error: "recording the inbox" };
    button("Save evidence").click();
    if (!await wait(() => document.documentElement.dataset.saved === "1" && find("#trialCode")?.value &&
        button("Save with decisions")?.offsetWidth && !button("Save with decisions").disabled))
      return { error: "saving the plain run" };
    const original = find("#trialCode").value;
    button("Save with decisions").click();
    if (!await wait(() => document.documentElement.dataset.saved === "2") || reviews !== 1 || runs !== 1 ||
        find("#trialCode").value !== original) return { error: "saving both files from one request" };
    const link = find('#trialEvidence a[href="./assets/desktop-check.html"]');
    if (!link) return { error: "opening the inbox checker" };
    return go(link, original);
  }
  find(shortcut).click();
  if (picker.value !== "handoff" || find(shortcut).getAttribute("aria-pressed") !== "true" ||
      submit.textContent !== "Prepare a prompt") return { error: "manual handoff selection" };
  const codex = find('[data-quick-model="codex"]');
  if (!codex) return { error: "missing Codex choice" };
  {
    codex.click();
    const modes = find("#trialMode");
    if (picker.value !== "codex" || modes.disabled || modes.querySelector('[value="practice"]').disabled ||
        !modes.querySelector('[value="pair"]').disabled || modes.querySelector('[value="station"]').disabled)
      return { error: "Codex choices" };
    modes.value = "station";
    modes.dispatchEvent(new Event("change", { bubbles: true }));
    if (find("#trialStationNote").hidden || !find("#trialExample").disabled || reviews || runs ||
        submit.textContent !== "Review the exercise") return { error: "station exercise selection" };
    modes.value = "practice";
    modes.dispatchEvent(new Event("change", { bubbles: true }));
    if (find("#trialPracticeNote").hidden || !find("#trialExample").disabled || reviews || runs)
      return { error: "practice selection" };
  }
  picker.value = "stub";
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  if (find(shortcut).getAttribute("aria-pressed") !== "false" || reviews || runs || submit.textContent !== "Review this run" ||
      submit.getBoundingClientRect().bottom > innerHeight + 1) return { error: "separate review step" };
  if (find("#trialMode").value !== "example") return { error: "restoring the sample" };
  const rule = "No AI model ran.";
  find("#replyRules").open = true;
  find("#trialInclude").value = rule;
  find("#trialInclude").dispatchEvent(new Event("input", { bubbles: true }));
  submit.click();
  if (!await wait(() => button("Run sample")) || reviews !== 1 || runs) return { error: "reviewing the sample" };
  if (!find("#checkPreview")?.textContent.includes(rule)) return { error: "reviewing the sample rule" };
  button("Run sample").click();
  if (!await wait(() => button("Save evidence")) || runs !== 1) return { error: "recorded sample" };
  if (!find("#trialReceipt")?.innerText.includes("Free sample · No AI model ran.")) return { error: "identifying the sample" };
  button("Save evidence").click();
  const saved = count => document.documentElement.dataset.saved === String(count);
  if (!await wait(() => saved(1) && find("#trialCode")?.value && button("Save reply as text")?.offsetWidth &&
      button("Save text checks")?.offsetWidth && !button("Save reply as text").disabled)) return { error: "saving the record" };
  button("Save reply as text").click();
  if (!await wait(() => saved(2))) return { error: "saving the reply" };
  button("Save text checks").click();
  if (!await wait(() => saved(3))) return { error: "saving the rules" };
  const link = find('#trialEvidence a[href="./assets/desktop-check.html"]');
  if (!link) return { error: "opening the checker" };
  return go(link, find("#trialCode").value);
}
