import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadDist } from "./check-citations.mjs";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const lockPath = new URL("./citation-inventory-lock.json", import.meta.url);
const byKey = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const classReview = "Deployment applicability has not been reviewed (C2). Advisory only.";
const frameworkReview = "Clause meaning or applicability has not been reviewed (C3). Informational only.";
const legacyRef = "Legacy reference; not evidence of applicability, satisfaction or conformity.";

const unresolved = (reason) => ({ status: "unresolved", reason });
const resolved = (record) => ({ status: "resolved", record });

export function frameworkDisposition(table, framework, id, label) {
  const row = table?.entries.find((entry) => entry.id === id);
  const normalize = (text) => typeof text === "string" ? text.trim().replace(/\.$/, "").toLowerCase() : "";
  return row && table.source && normalize(label) && normalize(row.title ?? row.name) === normalize(label)
    ? resolved({ kind: "framework", framework, id, sourceSha256: table.source.sha256 }) : unresolved(frameworkReview);
}

export function auditCitationRows({ packId, controls }) {
  return controls.flatMap((control) => [
    ...control.crosswalk.map(({ framework, control: text }) => ({
      surface: "audit-control-crosswalk", id: `${packId}/${control.id}/${framework}`, assertion: text,
      ...unresolved(frameworkReview),
    })),
    ...(control.deepQuestions ?? []).map(({ id, regulation, section }) => ({
      surface: "audit-related-question", id: `${packId}/${control.id}/${id}`, assertion: { regulation, section },
      ...unresolved(legacyRef),
    })),
  ]);
}

export async function collectCitationInventory() {
  const [industry, audit, classifier, global, rubric, registry, modules, cross, maps, controls, loader, refs, regulatory, citation, euScore, readiness] =
    await Promise.all([
      "domains/industryPacks.js", "domains/industryPackAudit.js", "compliance/euAiActClassifier.js",
      "compliance/globalRegulatory.js", "score/domainPacks.js", "domains/domainRegistry.js", "domains/domainModuleMap.js",
      "score/crossFrameworkMapping.js", "compliance/builtInMappings.js", "compliance/frameworks/controls.js",
      "catalog/loader.js", "compliance/citations/frameworkIds.js", "compliance/regulatory/index.js",
      "catalog/citations.js", "score/euAIActCompliance.js", "score/regulatoryReadiness.js",
    ].map(loadDist));
  const rows = [];
  const add = (surface, id, assertion, disposition) => {
    if (assertion == null || (typeof assertion === "string" && !assertion.trim())) {
      throw new Error(`missing citation assertion: ${surface}/${id}`);
    }
    rows.push({ surface, id, assertion, ...disposition });
  };
  const advisory = (surface, id, assertion, reason = legacyRef) => add(surface, id, assertion, unresolved(reason));

  for (const pack of industry.listIndustryPacks()) {
    advisory("station-classification", pack.id, pack.euAIActClassification, classReview);
    for (const [index, text] of pack.regulatoryBasis.entries()) advisory("station-basis", `${pack.id}/${index}`, text);
    for (const [index, text] of pack.complianceFrameworks.entries()) advisory("station-framework", `${pack.id}/${index}`, text);
    for (const question of pack.questions) {
      if (question.regulatoryRef.trim()) advisory("station-question", `${pack.id}/${question.id}`, question.regulatoryRef);
    }
    const report = audit.buildIndustryPackAudit({ pack, responses: {}, now: 0 });
    for (const { surface, id, assertion, ...disposition } of auditCitationRows(report)) {
      add(surface, id, assertion, disposition);
    }
  }
  for (const [station, meta] of Object.entries(registry.DOMAIN_REGISTRY)) {
    advisory("station-category", station, meta.euAIActCategory, classReview);
    for (const [index, text] of meta.regulatoryBasis.entries()) advisory("station-registry-basis", `${station}/${index}`, text);
    for (const [index, text] of meta.complianceFrameworks.entries()) advisory("station-registry-framework", `${station}/${index}`, text);
  }
  for (const module of modules.DOMAIN_MODULE_MAP) {
    for (const [index, domain] of module.domains.entries()) {
      if (domain.regulatoryMapping) advisory("module-crosswalk", `${module.moduleId}/${domain.domain}/${index}`, domain.regulatoryMapping);
    }
  }
  const cases = classifier.listEuAiActClassifierCases();
  const classifierCase = (id, flags) => {
    const { classifiedAt, ...result } = classifier.classifyEuAiActRisk(flags);
    advisory("capability-classifier", id, result, classReview);
  };
  classifierCase("no-match", {});
  for (const flag of cases) classifierCase(flag, { [flag]: true });
  classifierCase("mixed-high-and-transparency", { criticalInfrastructure: true, employment: true, safetyComponent: true, chatbot: true });
  classifierCase("all-flags", Object.fromEntries(cases.map((flag) => [flag, true])));
  for (const riskTier of ["UNACCEPTABLE", "HIGH", "LIMITED", "MINIMAL"]) {
    const { generatedAt, ...roadmap } = classifier.generateEuAiActRoadmap({ riskTier });
    advisory("classifier-roadmap", riskTier, roadmap, classReview);
  }
  for (const row of global.EU_AI_ACT_RISK_MATRIX) advisory("sector-classifier", `${row.sector}/${row.useCase}`, row, classReview);
  const { systemId, ...noSectorMatch } = global.classifyEuAiActRisk("", "");
  advisory("sector-classifier", "no-match", noSectorMatch, classReview);

  const frameworkRecord = (framework, id, label) => {
    const table = framework === "nist-ai-rmf" ? refs.FRAMEWORK_REFERENCE_TABLES.nistAiRmf
      : framework === "atlas" ? refs.FRAMEWORK_REFERENCE_TABLES.atlas : null;
    return frameworkDisposition(table, framework, id, label);
  };
  for (const [i, anchors] of audit.INDUSTRY_PACK_AUDIT_ANCHORS.entries()) {
    for (const [framework, text] of Object.entries(anchors)) {
      if (framework === "nist") {
        const [id, label] = text.split(" — ");
        add("audit-anchor", `${i}/${framework}`, text, frameworkRecord("nist-ai-rmf", id, label));
      } else advisory("audit-anchor", `${i}/${framework}`, text, frameworkReview);
    }
  }
  for (const { pack, regulatoryBasis } of rubric.listDomainPacks()) advisory("rubric-basis", pack, regulatoryBasis);
  for (const criterion of euScore.scoreEUAIActCompliance().criteria) advisory("scoring-reference", `eu-ai-act/${criterion.id}`, criterion);
  for (const criterion of readiness.scoreISO42001Coverage().controls) advisory("scoring-reference", `iso-42001/${criterion.id}`, criterion);
  for (const mapping of maps.builtInComplianceMappings) {
    const { framework, category, description, sources, catalogControls } = mapping;
    advisory("built-in-mapping", mapping.id, { framework, category, description, sources, catalogControls });
  }
  for (const { framework } of cross.listSupportedFrameworks()) {
    for (const { id, name } of cross.generateFrameworkReport(framework, { passedQIDs: [], activeModules: [] }).controls) {
      add("legacy-framework-export", `${framework}/${id}`, name,
        framework === "MITRE_ATLAS" ? frameworkRecord("atlas", id, name) : unresolved(frameworkReview));
    }
  }
  for (const control of controls.frameworkControls) advisory("framework-control-export", control.controlId, control, frameworkReview);
  for (const { frameworkId, ...framework } of global.GLOBAL_FRAMEWORKS) advisory("regulatory-framework-export", frameworkId, framework, frameworkReview);

  const catalog = loader.loadCatalog();
  const asOf = new Date().toISOString().slice(0, 10);
  const problem = catalog.issues.find((issue) => issue.severity === "error");
  if (problem) throw new Error(`cannot inventory invalid catalog: ${problem.file} ${problem.path}: ${problem.message}`);
  for (const questionnaire of catalog.questionnaires.values()) {
    for (const item of questionnaire.items) advisory("questionnaire", `${questionnaire.id}/${item.id}`, item.legacyRef.text);
  }
  for (const control of catalog.controls.values()) {
    for (const [index, link] of control.crosswalk.entries()) advisory("catalog-crosswalk", `${control.id}/${index}`, link);
    for (const [index, entry] of control.citations.entries()) {
      const issues = citation.validateCitation(entry, {
        file: catalog.controlFiles.get(control.id), controlId: control.id, path: `citations.${index}`,
        support: control.support, asOf, publisherHosts: catalog.publisherHosts,
      });
      const record = entry.registerId && regulatory.getRegisterEntry(entry.registerId);
      const disposition = record && entry.retrieval.state === "verified" && !entry.superseded && issues.length === 0 &&
        !citation.citationDuePassed(entry, asOf)
        ? resolved({ kind: "catalog", controlId: control.id, version: control.version, citationKey: entry.key, registerId: record.id })
        : unresolved("Catalogue citation is unsupported, unverified, stale, superseded or due for currency review.");
      add("catalog-citation", `${control.id}/${entry.key}`, entry, disposition);
    }
  }
  return rows.sort((a, b) => byKey(a.surface, b.surface) || byKey(a.id, b.id));
}

export function inventoryLock(inventory) {
  const groups = new Map();
  for (const row of inventory) {
    const group = groups.get(row.surface) ?? new Map();
    if (group.has(row.id)) throw new Error(`duplicate citation assertion: ${row.surface}/${row.id}`);
    group.set(row.id, row);
    groups.set(row.surface, group);
  }
  return Object.fromEntries([...groups].sort(([a], [b]) => byKey(a, b)).map(([surface, entries]) => {
    // Catalog records already have their own digest, citation validation and signed promotion/currency gates.
    // Pin the assertions themselves here, not the time-dependent result of validating them for the report.
    const assertions = [...entries.values()].sort((a, b) => byKey(a.id, b.id))
      .map((row) => surface === "catalog-citation" ? [row.id, row.assertion] : row);
    return [surface, { count: assertions.length, sha256: createHash("sha256").update(JSON.stringify(assertions)).digest("hex") }];
  }));
}

export function inventoryProblems(inventory, expected) {
  const actual = inventoryLock(inventory);
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].filter((surface) => {
    return actual[surface]?.count !== expected[surface]?.count || actual[surface]?.sha256 !== expected[surface]?.sha256;
  }).map((surface) => `unmapped citation assertion or inventory drift: ${surface} (locked ${expected[surface]?.count ?? 0}, found ${actual[surface]?.count ?? 0})`);
}

if (isEntrypoint(import.meta.url)) {
  try {
    const argv = process.argv.slice(2);
    if (argv.length > 1 || (argv.length === 1 && !["--json", "--print-lock"].includes(argv[0]))) {
      throw new Error("usage: node scripts/check-citation-inventory.mjs [--json | --print-lock]");
    }
    const rows = await collectCitationInventory();
    if (argv[0] === "--print-lock") {
      console.log(JSON.stringify(inventoryLock(rows), null, 2));
    } else {
      const problems = inventoryProblems(rows, JSON.parse(readFileSync(lockPath, "utf8")));
      const resolved = rows.filter((row) => row.status === "resolved").length;
      console.log(argv[0] === "--json" ? JSON.stringify({ problems, rows }, null, 2)
        : `citation inventory: ${rows.length} assertions, ${resolved} resolved, ${rows.length - resolved} unresolved, ${problems.length} drifted surfaces`);
      for (const problem of problems) console.error(problem);
      process.exitCode = problems.length ? 1 : 0;
    }
  } catch (error) {
    console.error(`citation inventory: ${error.message}`);
    process.exitCode = 1;
  }
}
