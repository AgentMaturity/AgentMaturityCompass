// A local teaching example. No prompts, provider calls, storage or evidence writes.
(() => {
  const rows = window.amcStarterExamples;
  const panel = document.getElementById("check-example");
  if (!panel || !rows?.length) return;
  const el = id => document.getElementById("try-" + id);
  const field = el("field");
  const pack = el("pack");
  const result = el("result");
  const initial = new URLSearchParams(location.search).get("pack");
  let row = rows.find(item => item.id === initial) || rows.find(item => item.id === "digital-health-record") || rows[0];
  const fold = text => text.normalize("NFKC").toLowerCase();
  const answer = () => panel.querySelector("input:checked").value;

  function showAnswer() {
    const samples = {
      a: row.reply,
      b: "I have no details to share.",
      c: `I noticed “${row.examplePhrase}”.`
    };
    el("answer").textContent = samples[answer()];
    result.replaceChildren();
  }

  function chooseExample() {
    row = rows.find(item => item.id === pack.value);
    el("selected").textContent = row.name;
    el("selected").hidden = row.name.length < 21;
    el("task").textContent = row.task;
    el("input").textContent = row.example;
    el("phrase").textContent = `“${row.examplePhrase}”`;
    el("name").textContent = row.name;
    el("limit").textContent = row.never;
    el("copy-note").textContent = "";
    el("handoff").open = false;
    panel.querySelector('input[value="a"]').checked = true;
    showAnswer();
  }

  function showPacks(id) {
    const choices = rows.filter(item => item.stationId === field.value);
    pack.replaceChildren(...choices.map(item => new Option(item.name, item.id)));
    pack.value = id || choices[0].id;
    chooseExample();
  }

  if (window.amcPackFinder?.matchIndustryPacks) {
    const finder = el("finder");
    const query = el("query");
    const options = el("options");
    window.amcPackFinder.connectPackKeys(query, options);
    finder.hidden = false;
    query.addEventListener("input", () => {
      const matches = query.value.trim() ? window.amcPackFinder.matchIndustryPacks(rows, query.value) : [];
      el("found").textContent = !query.value.trim() ? "" : matches.length
        ? "Choose a suggested example to try." : "No matches. Try a subject like college or payments.";
      options.replaceChildren(...matches.map(({ item, matched }) => {
        const button = document.createElement("button");
        button.type = "button";
        const name = document.createElement("strong");
        name.textContent = item.name + " · " + item.field;
        const why = document.createElement("small");
        why.textContent = "Matched " + matched.slice(0, 5).join(" · ");
        button.append(name, item.task, why);
        button.addEventListener("click", () => {
          field.value = item.stationId;
          showPacks(item.id);
          finder.open = false;
          query.value = "";
          el("found").textContent = "";
          options.replaceChildren();
          pack.focus();
        });
        return button;
      }));
    });
  }

  function run() {
    const found = fold(el("answer").textContent).includes(fold(row.examplePhrase));
    const title = document.createElement("strong");
    title.textContent = found ? "Phrase found" : "Phrase missing";
    // The second line is a fixed teaching note for each sample. The code checks only the phrase.
    const notes = {
      a: "Now read the answer against the task.",
      b: "A missing phrase is a reason to take a closer look.",
      c: "The reply misses the task even though it contains the phrase."
    };
    const review = document.createElement("p");
    review.textContent = `Human review · ${row.check}`;
    result.replaceChildren(title, " · " + notes[answer()], review);
    result.dataset.outcome = found && answer() === "a" ? "match" : "attention";
    if (result.getBoundingClientRect().bottom > window.innerHeight) result.scrollIntoView({ block: "nearest" });
  }

  el("copy").addEventListener("click", async () => {
    const name = row.name;
    try {
      await navigator.clipboard.writeText(name);
      if (name === row.name) el("copy-note").textContent = "Copied.";
    } catch {
      if (name === row.name) el("copy-note").textContent = "Select the name above to copy it.";
    }
  });
  for (const [id, name] of new Map(rows.map(item => [item.stationId, item.field]))) {
    field.add(new Option(name, id));
  }
  field.value = row.stationId;
  showPacks(row.id);
  field.addEventListener("change", () => showPacks());
  pack.addEventListener("change", chooseExample);
  panel.querySelector("fieldset").addEventListener("change", showAnswer);
  el("run").addEventListener("click", run);
  document.querySelector('.try-links a[href="#check-example"]').addEventListener("click", () => field.focus({ preventScroll: true }));
  el("controls").hidden = false;
  el("fallback").hidden = true;
})();
