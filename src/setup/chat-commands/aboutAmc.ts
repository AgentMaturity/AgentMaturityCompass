import type { DoctorReport } from "../../doctor/doctorRules.js";
import { doctorNeeds } from "../../doctor/doctorWords.js";
import type { ChatCommand } from "./command.js";

/** AMC about itself, without leaving the chat. None of these goes to the AI. */
export const doctor: ChatCommand = {
  name: "doctor",
  pro: true,
  group: "see",
  description: "Check this AMC and say what is wrong",
  run: async (_, chat) => {
    // A process of its own: the check waits for other programs, and the chat goes on taking keys meanwhile.
    const { stdout, cancelRequested } = await chat.amc(["doctor", "--json"]);
    if (cancelRequested) return;
    let checks: DoctorReport["checks"];
    try { ({ checks } = JSON.parse(stdout) as DoctorReport); } catch { throw new Error("AMC could not finish the check. Type amc doctor in another window."); }
    const needs = doctorNeeds(checks);
    if (needs.length === 0) return chat.say(`${checks.length} checks finished. None need a look.`);
    for (const { says, run } of needs) {
      chat.say(`- ${says}`);
      if (run) chat.log(`    ${run}`);
    }
    chat.say("Type a command in another terminal window, in this folder.");
  }
};

export const bug: ChatCommand = {
  name: "bug",
  pro: true,
  also: ["feedback"],
  group: "see",
  description: "Make a report for somebody who helps",
  run: async (_, chat) => {
    const { code, stdout, cancelRequested } = await chat.amc(["doctor", "--report"]);
    if (cancelRequested) return;
    if (code !== 0) throw new Error("AMC could not make the report. Type amc doctor --report in another window.");
    chat.log(stdout.trimEnd());
    chat.say("Read it before you give it to somebody. AMC sends it nowhere. To keep it as a file, type this in another window: amc doctor --report > report.txt");
  }
};

export const changelog: ChatCommand = {
  name: "changelog",
  pro: true,
  also: ["release-notes"],
  group: "see",
  description: "Say what is new in this AMC",
  run: async (_, chat) => {
    const { code, stdout } = await chat.amc(["changelog"]);
    if (code !== 0) throw new Error("AMC could not read what is new. Type amc changelog in another window.");
    for (const line of stdout.trimEnd().split("\n")) chat.say(line);
  }
};
