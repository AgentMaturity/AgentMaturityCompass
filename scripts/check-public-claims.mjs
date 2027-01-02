import { existsSync, readFileSync, readdirSync } from "node:fs";
const read = path => readFileSync(path, "utf8");
const pages = ["README.md", ...readdirSync("website", { recursive: true }).filter(f => f.endsWith(".html")).map(f => "website/" + f)];
for (const path of pages) {
  const text = read(path).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<[^>]*>|[*_]/g, "").replace(/\s+/g, " ");
  if (/\bAMC (?:is |provides |offers )(?:an? )?independent (?:authority|auditor|certifier|certification|assurance provider)\b/i.test(text)) {
    throw Error(path + " presents AMC as an independent third party");
  }
  if (/\bahead of the market\b|\b(?:the|world['’]s|industry['’]s) only (?:[\w-]+ ){0,4}(?:product|platform|framework|tool|solution|system|vendor)\b|\bonly AMC (?:can|offers|provides|supports)\b/i.test(text)) {
    throw Error(path + " contains an unqualified market comparison");
  }
}
const method = read("website/methodology.html").replace(/<[^>]+>/g, "");
for (const line of [
  "Drift compares trusted diagnostic reports for an agent.",
  "Hallucination detection compares a response with supplied source material.",
  "Truthguard checks structured claims, evidence references, tool permissions and secret patterns.",
  "runs in source tests only", "No verdict from an artifact claim", "no verdict on the deployed agent"
]) if (!method.includes(line)) throw Error("Missing check or limit in methodology: " + line);
for (const path of ["README.md", "website/methodology.html", "src/console/assets/welcomeGuide.js"]) {
  if (!/pattern checks\. Accuracy not measured/i.test(read(path))) throw Error(path + " must qualify guardrail detector accuracy");
}
const job = ".github/workflows/console-accessibility.yml";
const workflow = existsSync(job) ? read(job) : "";
if (read("website/accessibility.html").includes("runs axe on every console route") &&
    (!workflow.includes("tests/console/consoleAccessibility.test.ts") || !workflow.includes('AMC_PUBLIC_TASK_BROWSER: "1"'))) {
  throw Error("The accessibility statement requires the Studio browser workflow. Include the job or qualify the statement.");
}
console.log("Public claims checked on " + pages.length + " pages");
