import { keyProgramOperations } from "./keyProgramOpenapi.js";
import { a4Endpoints, a4Schemas } from "./a4Openapi.js";
import { accountOperations } from "./accountOpenapi.js";
import { bringOperations } from "./bringOpenapi.js";
import { changesOperations } from "./changesOpenapi.js";
import { copiesOperations } from "./copiesOpenapi.js";
import { foldersOperations } from "./foldersOpenapi.js";
import { chatsOperations } from "./chatsOpenapi.js";
import { hooksOperations } from "../extensions/hooksOpenapi.js";
import { addonsOperations } from "../plugins/addonsOpenapi.js";
import { computerOperations } from "./computerOpenapi.js";
import { aboutYouOperations } from "./aboutYouOpenapi.js";
import { fenceOperations } from "./fenceOpenapi.js";
import { mcpServersOperations } from "./mcpServersOpenapi.js";
import { keepingOperations } from "./keepingOpenapi.js";
import { helperKindsOperations } from "./helperKindsOpenapi.js";
import { otherProgramsOperations } from "./otherProgramsOpenapi.js";
import { setupsOperations } from "./setupsOpenapi.js";
import { schedulesOperations } from "./schedulesOpenapi.js";
import { instructionsOperations } from "./instructionsOpenapi.js";
import { nativeTaskEndpoints, nativeTaskSchemas } from "./nativeTaskOpenapi.js";
import { operatorEndpoints, operatorSchemas } from "./operatorOpenapi.js";
import { programPassOperations } from "./programPassOpenapi.js";
import { projectTraceEndpoints, projectTraceSchemas } from "./projectTraceOpenapi.js";
import { aiRulesOperations } from "./aiRulesOpenapi.js";
import { proofOperations } from "./proofOpenapi.js";
import { keptSettingsOperations, settingsOperations } from "./settingsOpenapi.js";
import { skillsOperations } from "./skillsOpenapi.js";
import { toldOperations } from "./toldOpenapi.js";

export function studioExtensionPaths() {
  return {
    ...nativeTaskEndpoints(),
    ...projectTraceEndpoints(),
    ...a4Endpoints(),
    ...operatorEndpoints(),
    ...skillsOperations(),
    ...keyProgramOperations(),
    ...hooksOperations(),
    ...addonsOperations(),
    ...helperKindsOperations(),
    ...otherProgramsOperations(),
    ...setupsOperations(),
    ...schedulesOperations(),
    ...bringOperations(),
    ...mcpServersOperations(),
    ...accountOperations(),
    ...changesOperations(),
    ...copiesOperations(),
    ...foldersOperations(),
    ...programPassOperations(),
    ...computerOperations(),
    ...aboutYouOperations(),
    ...instructionsOperations(),
    ...toldOperations(),
    ...chatsOperations(),
    ...aiRulesOperations(),
    ...proofOperations(),
    ...settingsOperations(),
    ...keptSettingsOperations(),
    ...fenceOperations(),
    ...keepingOperations(),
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
