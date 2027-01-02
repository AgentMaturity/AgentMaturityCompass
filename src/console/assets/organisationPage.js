import { start } from "./look/frame.js";
import { draftActs, draftView, loadDraft } from "./organisation/page.js";

void start({ page: "organisation", title: "Rules for an organisation", place: "", load: loadDraft, render: draftView, acts: draftActs });
