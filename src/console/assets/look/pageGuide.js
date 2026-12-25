// The guide of the page that a person has in front of them. Pages without a guide of their own lead to the start of the guides.
const GUIDES = {
  "about-you": "ABOUT_YOU", a4: "BUILD_AN_AGENT", a4Project: "A4_FORGE", agent: "AFTER_FIRST_SCORE", "agent-rules": "GIVE_RULES",
  "ai-rules": "GIVE_RULES", approvals: "APPROVALS", audit: "SHOW_AN_AUDITOR", auditBinder: "SHOW_AN_AUDITOR", auditRequests: "SHOW_AN_AUDITOR",
  bring: "CHATS", budgets: "BUDGETS", changes: "WORK_IN_A_FOLDER", chat: "CHAT_WITH_AN_AI", connect: "CONNECT_AIS_AND_TOOLS", evidence: "CHECK_RECORDS", fleet: "BUILD_AN_AGENT",
  "folder-instructions": "FOLDER_INSTRUCTIONS", folders: "WORKSPACE_TRUST", governor: "GOVERNOR", home: "START_HERE", hooks: "NATIVE_HOOKS",
  "house-rules": "GIVE_RULES", industrypacks: "DOMAIN_PACKS", integrations: "CONNECT_AIS_AND_TOOLS", leases: "LEASES", memory: "REVIEWED_MEMORY",
  "native-tasks": "WORK_IN_A_FOLDER", "old-chats": "CHATS", passport: "AGENT_PASSPORT", plugins: "PLUGINS", schedules: "HELPERS", score: "AFTER_FIRST_SCORE",
  settings: "SETTINGS", skills: "NATIVE_SKILLS", "stop-all": "GIVE_RULES", trust: "VAULT", users: "RUN_AMC_FOR_A_FIRM"
};

/** The address of the guide for the page of this name. */
export const guideFor = (page) => `https://agentmaturity.co/docs/${Object.hasOwn(GUIDES, page) ? `read/${GUIDES[page]}.html` : ""}`;
