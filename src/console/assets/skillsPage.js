import { folderActs } from "./folders/card.js";
import { start } from "./look/frame.js";
import { draftActs, loadEdit, loadForm, mountForm, newView } from "./skillForm.js";
import { loadList, loadPaper, skillActs, watch } from "./skills/actions.js";
import { giveActs, loadTake, takeActs, takeView, watchTake } from "./skills/take.js";
import { loadNewer, newerActs, newerView } from "./skills/newer.js";
import { listView, paperView } from "./skills/view.js";

const query = new URLSearchParams(location.search), name = query.get("skill");
const page = query.get("new") === "1"
  ? { title: "Keep a skill", load: loadForm(query), render: newView, acts: draftActs, mount: mountForm }
  : query.has("take") ? { title: "Take a skill", load: loadTake(query.get("take") === "folder" ? "folder" : "address"), render: takeView, acts: takeActs, mount: watchTake }
  : query.get("newer") ? { title: "A newer version", load: loadNewer(query.get("newer")), render: newerView, acts: newerActs }
  : query.get("edit") ? { title: "Change a skill", load: loadEdit(query.get("edit"), query.get("digest")), render: newView, acts: draftActs, mount: mountForm }
  : name ? { title: "One skill", load: loadPaper(name, query.get("digest")), render: paperView, acts: { ...skillActs, ...giveActs }, mount: watch }
    : { title: "Skills", load: loadList, render: listView, acts: { ...skillActs, ...folderActs({ after: async api => api.draw(await loadList(api)) }) }, mount: watch };

void start({ page: "skills", place: "connections", ...page });
