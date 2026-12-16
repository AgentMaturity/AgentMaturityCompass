// The private WK fixture has an empty HOME. Supply only the menu entry, never access a Codex account.
export function previewCatalog() {
  const send = window.fetch;
  window.fetch = async function (input, ...args) {
    const path = new URL(input.url || input, location.href).pathname;
    if (path.includes("/trial/station/")) throw new Error("No station requests in the sample test");
    if (path.endsWith("/trial/review") || path.endsWith("/trial/run")) {
      const body = JSON.parse(args[0]?.body || "{}");
      if (body.provider !== "stub" || body.connection !== "sample") throw new Error("Sample only");
    }
    const response = await send.call(this, input, ...args);
    if (path !== "/api/v1/a4/starters" || !response.ok) return response;
    const catalog = await response.json();
    return Response.json({ ...catalog, data: { ...catalog.data, codex: "codex-default" } });
  };
}

// Passed to WKWebView.callAsyncJavaScript by PreviewJourney.m. Use only the sample provider.
export async function previewJourney(digits, code, pin) {
  const find = selector => document.querySelector(selector);
  const button = name => Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === name);
  const wait = async match => {
    const deadline = Date.now() + 25_000;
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
    if (path.endsWith("/trial/run") && (++runs > 1 || picker.value !== "stub")) throw new Error("Sample only");
    return send.call(this, input, ...args);
  };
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
