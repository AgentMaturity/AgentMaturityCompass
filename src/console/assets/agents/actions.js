import { apiGet } from "../api.js";
import { acts as common } from "../home/actions.js";
import { downloadInventory } from "../fleetInventory.js";

export const acts = {
  again: common.again,
  async download(type, button) {
    const inventory = (await apiGet("/api/v1/fleet/inventory?include=csv")).data;
    if (!inventory?.agents || typeof inventory.csv !== "string") throw new Error("AMC could not read the inventory.");
    downloadInventory(button.ownerDocument, type.toLowerCase(), inventory);
  },
  async team(_, button, api) {
    const team = [];
    async function add(title, path) {
      try {
        const { data } = await apiGet("/api/v1/fleet/" + path);
        team.push({ title, text: JSON.stringify(data, null, 2) });
        return data;
      } catch (error) {
        if (error.status === 401) throw error;
        team.push({ title, text: "AMC could not read this part." });
      }
    }
    const runs = await add("Shared runs", "lifecycle?limit=12");
    const latest = runs?.runs?.[0]?.fleetLifecycleRunId;
    if (latest) await add("Last run", "lifecycle/" + encodeURIComponent(latest));
    await add("Connections between agents", "graph");
    await add("Checks on connections", "graph/validate");
    api.draw({ team });
    document.getElementById("team").open = true;
  }
};
