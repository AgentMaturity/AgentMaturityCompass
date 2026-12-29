// Generated from industrySearch.js by gen-website-packs.mts.
var amcPackFinder = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
  var stdin_exports = {};
  __export(stdin_exports, {
    connectPackKeys: () => connectPackKeys,
    matchIndustryPacks: () => matchIndustryPacks,
    topics: () => topics
  });
  const topics = {
    "farm-to-fork": "food groceries agriculture produce crop livestock farm traceability restaurant kitchen supermarket",
    "weave-to-wear": "textile clothing garment fabric fashion dye cotton apparel shop",
    "material-to-machines": "appliance factory equipment warranty manufacturing machinery engineering plant electronics",
    "source-to-sustenance": "forest wildlife conservation biodiversity habitat land survey nature park",
    "ubiquity-to-utility": "power electricity energy solar wind consumption utility kwh",
    "sip-to-sanitation": "drinking water wastewater sample marine river sanitation",
    "digital-health-record": "consent privacy records ehr emr medical chart handover hospital healthcare",
    "wellness-management": "wellness wellbeing mindfulness fitness workshop",
    "patient-lifecycle": "patient appointment visit booking scheduling clinic followup hospital healthcare nurse doctor reception",
    "clinical-lifecycle": "clinical surgery paperwork signature document surgical hospital nurse ward",
    "professional-practice": "practice billing transcription physician doctor coding dentist therapist",
    "life-technology": "digital health app wearable accessibility medtech",
    "drug-discovery": "pharmaceutical research filing discovery pharma laboratory",
    "clinical-trials": "trial participant training certificate clinical",
    "specialized-medicine": "pharmacy prescription invoice dispensing medicine",
    "future-of-work": "hiring employee onboarding onboard candidate recruiting job hr recruitment payroll staff",
    "digital-payments": "bank transfer payment duplicate transaction card refund credit banking accounting",
    "no-poverty": "microfinance assistance poverty inclusion benefit charity donation nonprofit ngo welfare",
    "circular-economy": "budget expense sustainable finance spending investment saving accounting bookkeeping",
    "blockchain": "cryptocurrency crypto blockchain ledger token",
    "k12-pm3": "k12 school student classroom homework family parent teacher lesson kindergarten",
    "higher-education": "university college degree timetable campus semester professor lecture",
    "skills-training": "skill apprentice vocational training trade preparation",
    "specialized-education": "music art workshop feedback creative",
    "differently-abled": "accessible caption accessibility disability inclusive adaptation subtitle",
    "sustainable-communities": "urban planning municipality smart city simulation autonomous driving vehicle car traffic",
    "sustainable-ports": "port customs queue dock shipping border cargo ship harbour harbor",
    "sustainable-real-estate": "maintenance repair property building facility ticket construction house apartment tenant landlord hotel",
    "virtual-infrastructure": "hosting cloud server infrastructure inventory datacenter devops",
    "privacy-security-mobility": "privacy connected vehicle network iot location travel taxi ride",
    "freight-3pl-warehouse": "freight logistics shipment parcel warehouse courier delivery delay 3pl retail store shop ecommerce order stock",
    "cognition-to-intelligence": "analytics dashboard metric definition intelligence reporting",
    "networked-ecosystems": "integration connectivity api exchange interoperability sync telecom telecommunications",
    "os-sustainable-outcomes": "operations meeting project management sustainability",
    "infotainment": "media newsletter editor content publishing entertainment",
    "partnerships-prosperity": "shared intellectual property permission partnership innovation ip legal lawyer contract",
    "digital-citizens-rights": "digital identity passport rights tax document",
    "dance-of-democracy": "election democracy public meeting council voting",
    "petition-to-law": "petition legislation proposal bill law parliament legal lawyer",
    "citizen-services": "citizen municipal service office hours notice government authority",
    "public-private-collaboration": "public private procurement contract award tender government"
  };
  const common = new Set("a an and are as at about against by can could did do doing for from have help here i in into is it me my need of on only let or our out something that the their this to us using want we which who with would you your ai agent assistant bot build create make write draft check missing gap detail find look flag list review task use team please support summarize summarise show".split(" "));
  const words = (value) => value.normalize("NFKC").toLowerCase().replace(/['’]s\b/g, "").match(/[\p{L}\p{N}]+/gu) || [];
  function singular(word) {
    if (word.length < 4) return word;
    if (word.endsWith("ies")) return word.slice(0, -3) + "y";
    if (/(?:ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
    return /[^siu]s$/.test(word) && !word.endsWith("ics") ? word.slice(0, -1) : word;
  }
  function matchIndustryPacks(catalog, query) {
    const packs = catalog.filter((item) => item.id);
    const phrase = words(query.slice(0, 240)).join(" ");
    if (!query.trim()) return packs.map((item) => ({ item, matched: [] }));
    if (!phrase) return [];
    const exact = packs.filter((item) => [item.id, item.name].some((name) => words(name).join(" ") === phrase));
    if (exact.length) return exact.map((item) => ({ item, matched: [item.name], exact: true }));
    const station = packs.filter((item) => item.stationId === phrase);
    if (station.length) return station.map((item) => ({ item, matched: [item.stationId] }));
    const tokens = [...new Set(phrase.split(" ").filter((word) => word.length > 1).map(singular).filter((word) => !common.has(word)))];
    if (!tokens.length) return [];
    const candidates = [];
    for (const item of packs) {
      const vocabulary = /* @__PURE__ */ new Map();
      for (const [text, weight] of [
        [topics[item.id] || "", 4],
        [item.name + " " + item.id, 3],
        [item.task + " " + item.stationId, 2],
        [item.example + " " + (item.description || ""), 1]
      ]) {
        for (const word of words(text)) {
          const key = singular(word);
          if (!vocabulary.has(key)) vocabulary.set(key, { word, weight });
        }
      }
      const hits = [];
      for (const token of tokens) {
        const hit = vocabulary.get(token) || tokens.length === 1 && token.length >= 3 && [...vocabulary.values()].find((entry) => entry.word.startsWith(token));
        if (hit) hits.push(hit);
      }
      if (!hits.length || tokens.length > 2 && hits.length === 1) continue;
      const score = hits.reduce((sum, hit) => sum + hit.weight, 0);
      candidates.push({ item, score, matched: hits.map((hit) => hit.word) });
    }
    if (!candidates.length) return [];
    candidates.sort((a, b) => b.score - a.score);
    return candidates.filter((row) => row.score >= candidates[0].score / 2);
  }
  function connectPackKeys(input, options) {
    if (!input || !options) return;
    function move(event) {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const from = event.target;
      const next = event.key === "ArrowDown" ? from === input ? options.firstElementChild : from.nextElementSibling : from === input ? null : from.previousElementSibling || input;
      if (next) {
        event.preventDefault();
        next.focus();
      }
    }
    input.addEventListener("keydown", move);
    options.addEventListener("keydown", move);
  }
  return __toCommonJS(stdin_exports);
})();
