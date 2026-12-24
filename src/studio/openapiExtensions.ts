import { a4Endpoints, a4Schemas } from "./a4Openapi.js";
import { bringOperations } from "./bringOpenapi.js";
import { chatsOperations } from "./chatsOpenapi.js";
import { aboutYouOperations } from "./aboutYouOpenapi.js";
import { nativeTaskEndpoints, nativeTaskSchemas } from "./nativeTaskOpenapi.js";
import { operatorEndpoints, operatorSchemas } from "./operatorOpenapi.js";
import { programPassOperations } from "./programPassOpenapi.js";
import { projectTraceEndpoints, projectTraceSchemas } from "./projectTraceOpenapi.js";
import { leavesOperations, settingChangesOperations } from "./leavesOpenapi.js";
import { keptSettingsOperations, settingsOperations } from "./settingsOpenapi.js";
import { skillsOperations } from "./skillsOpenapi.js";

export function studioExtensionPaths() {
  return {
    ...nativeTaskEndpoints(),
    ...projectTraceEndpoints(),
    ...a4Endpoints(),
    ...operatorEndpoints(),
    ...skillsOperations(),
    ...bringOperations(),
    ...programPassOperations(),
    ...aboutYouOperations(),
    ...chatsOperations(),
    ...leavesOperations(),
    ...settingChangesOperations(),
    ...settingsOperations(),
    ...keptSettingsOperations(),
  };
}

export function studioExtensionSchemas() {
  return {
    ...nativeTaskSchemas(),
    ...projectTraceSchemas(),
    ...a4Schemas(),
    ...operatorSchemas(),
  };
}
