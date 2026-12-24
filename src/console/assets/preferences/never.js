// Switches that other tools have and AMC does not. Who looks for one reads why, and what there is instead. Each sentence
// is true in the code, so check it there before you change it.
import { btn } from "../look/kit.js";

export const NEVER = [
  { title: "Allow everything", find: "yolo bypass permissions skip approvals dangerously full auto access never ask",
    text: "AMC has no switch that skips every question. The house rules say what needs a yes, and who can give it.", control: btn("House rules", { to: "./house-rules" }) },
  { title: "An AI that says yes for you", find: "automatic auto approve approval classifier reviewer model decides",
    text: "When AMC asks, only a person can say yes. An AI may warn you or refuse.", control: btn("Approvals", { to: "./approvals" }) },
  { title: "Work without a record", find: "disable audit logging turn off evidence untracked",
    text: "AMC writes down what each agent did. This is what AMC is for, so nobody can switch it off here.", control: btn("Evidence", { to: "./evidence" }) },
  { title: "Records without a signature", find: "unsigned signing off disable sign",
    text: "No page can switch signing off. For a test, start AMC in the terminal with AMC_NO_SIGN=1. Unsigned records cannot raise a score above level 1." },
  { title: "Commands without the fence", find: "sandbox off unconfined danger full access container",
    text: "No page can take the fence away. Who starts AMC can do it with AMC_UNSAFE_UNCONFINED_SHELL=1, and the record of each chat says so." },
  { title: "Ignore certificates", find: "tls ssl insecure self-signed https verify",
    text: "AMC has no switch for this. When the certificate of an address is wrong, AMC does not call it." },
  { title: "Settings from a web address", find: "remote config sync url download settings",
    text: "AMC reads its settings from files on this computer, never from the web." },
  { title: "Share a chat by link", find: "public publish url send share",
    text: "AMC puts nothing on the web. Save the chat as a file and send it yourself.", control: btn("Chat", { to: "./chat" }) },
  { title: "Tell the maker how you use AMC", find: "telemetry analytics usage data statistics crash reports tracking",
    text: "AMC sends its maker nothing about you or your work, so there is nothing to switch off." }
];
