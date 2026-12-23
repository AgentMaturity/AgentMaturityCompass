import { start } from "./look/frame.js";
import { agentPage } from "./run/agent.js";
import * as screen from "./run/rules.js";

void start(agentPage("agent-rules", screen));
