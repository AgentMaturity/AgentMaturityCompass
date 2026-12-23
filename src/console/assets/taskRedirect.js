import "./api.js";
import { taskAddress } from "./chat/taskAddress.js";

location.replace(taskAddress(location.search) + location.hash);
