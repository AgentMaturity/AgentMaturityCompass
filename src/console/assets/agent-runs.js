import { start } from "./look/frame.js";
import { agentPage } from "./run/agent.js";
import * as screen from "./run/runs.js";

void start(agentPage("agent-runs", screen));
