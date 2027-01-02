import { start } from "./look/frame.js";
import { agentPage } from "./run/agent.js";
import * as screen from "./run/tune.js";

void start(agentPage("tune", screen));
