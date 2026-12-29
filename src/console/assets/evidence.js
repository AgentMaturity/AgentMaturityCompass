// Evidence. Two views in one page: the case files and the records (evidence/list.js), and with ?record= in the address
// one record (evidence/record.js).
import * as list from "./evidence/list.js";
import * as one from "./evidence/record.js";
import { start } from "./look/frame.js";

const asked = new URLSearchParams(location.search);
const record = asked.get("record");

void start({
  page: "evidence",
  title: record ? "One record" : "Evidence",
  ...(record ? { load: one.load(record), render: one.render, acts: one.acts }
    : { load: list.load(asked.get("agent") ?? "", Number(asked.get("since")), asked.get("kind")), render: list.render, acts: list.acts, mount: list.mount })
});
