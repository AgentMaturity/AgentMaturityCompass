// Validation packages (HP-41): the signed evidence packages in the workspace folder, each checked again now against
// this workspace's own keys, with the state of every control, and downloads of a package and its printable binder.
// A download is offered to auditors and owners and only for a package that verifies. Building one stays a terminal step.
import { apiDownload } from "./api.js";
import { fill, bars, bootPage, card, commandLine, count, el, empty, note, pill, readApi, table, when } from "./hpKit.js";

const STATES = [["evidenced", "Evidenced", "ok"], ["partially evidenced", "Partly evidenced", "wait"], ["not evidenced", "Not evidenced", "stop"],
  ["failed", "Failed", "stop"], ["not applicable", "Not applicable", "none"]];
const BUILD = "amc audit binder validation build --type <type> --agent <agent>";

function download(name, part, label) {
  const result = el("span", { class: "muted", role: "status" });
  const button = el("button", { type: "button", class: "secondary", "data-roles": "AUDITOR,OWNER", text: label });
  button.addEventListener("click", async () => {
    button.disabled = true;
    try { result.textContent = `Saved ${await apiDownload(`/api/v1/console/validation/packages/${encodeURIComponent(name)}?part=${part}`)}.`; }
    catch (error) { result.textContent = `Not downloaded: ${error?.status === 403 ? "only an auditor or an owner can download a package." : error?.message ?? error}`; }
    finally { button.disabled = false; }
  });
  return el("span", {}, button, " ", result);
}

function packageCard(item) {
  if (!item.verified) {
    return card(item.name, el("p", {}, pill("Does not verify", "stop"), " ", item.reason ?? ""), commandLine("Download is unavailable. Check the package in a terminal.", "amc audit binder validation verify"));
  }
  return card(item.name,
    bars(STATES.map(([state, label, tone]) => ({ label, tone, value: item.states?.[state] ?? 0 })), { label: `Controls of ${item.name} by state`, max: Math.max(1, item.controls) }),
    table([["State", pill("Verifies", "ok")], ["Kind", item.type], ["Agent", item.agentId], ["Built", when(item.generatedAt)],
      ["Evidence from", item.since === 0 ? "the first record" : when(item.since)], ["Issued by", item.issuance === "self-issued" ? "this workspace (self-issued)" : item.issuance],
      ["Printable copy", item.binder ? item.binderChecked ? "beside it, and it matches" : "beside it" : "none"]]),
    el("div", { class: "row wrap" }, download(item.name, "package", "Download the package"), item.binder ? download(item.name, "binder", "Download the binder") : null));
}

void bootPage(async (app) => {
  const data = await readApi("/api/v1/console/validation/packages");
  const packages = Array.isArray(data.packages) ? data.packages : [];
  if (packages.length === 0) {
    fill(app, card("Signed records", empty("No package yet. This command puts the signed records of one agent into a file in the workspace folder. Afterwards the file stands here, and you can check it and print it.", BUILD),
      note("A package that you save in another folder does not appear here."),
      el("p", { class: "muted pro", text: "This page lists the names evidence-….json. A package saved with --out is not listed." })));
    return;
  }
  const good = packages.filter((item) => item.verified).length;
  fill(app, 
    card("At a glance", bars([{ label: "Verify", tone: "ok", value: good }, { label: "Do not verify", tone: "stop", value: packages.length - good }], { label: "Evidence packages by check" }),
      note("Each package is checked against the keys this Studio's operator pinned, never against the keys inside the workspace, which would only check itself. A package whose signer nobody pinned does not verify. An outside reviewer checks it against a key they obtained separately."),
      commandLine("Outside check: ", "amc audit binder validation verify <package> --binder <binder> --pubkey <auditor key>")),
    ...packages.slice().reverse().map(packageCard),
    data.total > packages.length ? note(`${count(data.total - packages.length, "older package is", "older packages are")} not shown.`) : null);
});
