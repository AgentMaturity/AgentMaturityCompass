import { a4Endpoints, a4Schemas } from "./a4Openapi.js";
import { bringOperations } from "./bringOpenapi.js";
import { chatsOperations } from "./chatsOpenapi.js";
import { hooksOperations } from "../extensions/hooksOpenapi.js";
import { addonsOperations } from "../plugins/addonsOpenapi.js";
import { aboutYouOperations } from "./aboutYouOpenapi.js";
import { nativeTaskEndpoints, nativeTaskSchemas } from "./nativeTaskOpenapi.js";
import { operatorEndpoints, operatorSchemas } from "./operatorOpenapi.js";
import { programPassOperations } from "./programPassOpenapi.js";
import { projectTraceEndpoints, projectTraceSchemas } from "./projectTraceOpenapi.js";
import { keptSettingsOperations, settingsOperations } from "./settingsOpenapi.js";
import { skillsOperations } from "./skillsOpenapi.js";

export function studioExtensionPaths() {
  return {
    ...nativeTaskEndpoints(),
    ...projectTraceEndpoints(),
    ...a4Endpoints(),
    ...operatorEndpoints(),
    ...skillsOperations(),
    ...hooksOperations(),
    ...addonsOperations(),
    ...bringOperations(),
    ...programPassOperations(),
    ...aboutYouOperations(),
    ...chatsOperations(),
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
