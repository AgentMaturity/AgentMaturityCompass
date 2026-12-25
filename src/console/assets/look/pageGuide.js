// The guide of the page that a person has in front of them. Pages without a guide of their own lead to the start of the guides.
const GUIDES = {
  "about-you": "ABOUT_YOU", a4: "BUILD_AN_AGENT", a4Project: "A4_FORGE", agent: "AFTER_FIRST_SCORE", "agent-rules": "GIVE_RULES",
  "ai-rules": "GIVE_RULES", approvals: "APPROVALS", assurance: "ASSURANCE_LAB", audit: "SHOW_AN_AUDITOR", auditBinder: "SHOW_AN_AUDITOR", auditRequests: "SHOW_AN_AUDITOR",
  benchmarks: "BENCHMARKS", bring: "CHATS", budgets: "BUDGETS", changes: "WORK_IN_A_FOLDER", chat: "CHAT_WITH_AN_AI", compliance: "COMPLIANCE",
  connect: "CONNECT_AIS_AND_TOOLS", drift: "DRIFT_ALERTS", evidence: "CHECK_RECORDS", evolve: "AGENT_EVOLUTION", example: "BUILD_AN_AGENT", fleet: "BUILD_AN_AGENT",
  "folder-instructions": "FOLDER_INSTRUCTIONS", folders: "WORKSPACE_TRUST", governor: "GOVERNOR", harness: "HARNESS_RECORD", home: "START_HERE", hooks: "NATIVE_HOOKS",
  "house-rules": "GIVE_RULES", industrypacks: "DOMAIN_PACKS", integrations: "CONNECT_AIS_AND_TOOLS", leases: "LEASES", leaves: "WHAT_LEAVES", memory: "REVIEWED_MEMORY",
  "native-tasks": "WORK_IN_A_FOLDER", "old-chats": "CHATS", outcomes: "OUTCOMES", passport: "AGENT_PASSPORT", plugins: "NATIVE_SKILLS", policypacks: "POLICY_PACKS",
  schedules: "HELPERS", score: "AFTER_FIRST_SCORE",
  settings: "SETTINGS", signatures: "ELECTRONIC_SIGNATURES", skills: "NATIVE_SKILLS", standard: "OPEN_STANDARD", "stop-all": "GIVE_RULES",
  toolhub: "TOOLHUB", transparency: "TRANSPARENCY", trust: "VAULT", tune: "BUILD_AN_AGENT", users: "RUN_AMC_FOR_A_FIRM"
};

/** The address of the guide for the page of this name. */
export const guideFor = (page) => `https://agentmaturity.co/docs/${Object.hasOwn(GUIDES, page) ? `read/${GUIDES[page]}.html` : ""}`;
