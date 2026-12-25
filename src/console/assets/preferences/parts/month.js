// What the person's own chats and pictures cost this month, below "My limit for a month".
import { readApi } from "../../hpKit.js";
import { chosen } from "../../choices.js";

function words(data) {
  if (data === undefined) return "Adding up your chats…";
  if (!data?.month) return "AMC could not count this month, so it cannot hold a limit. Check the records.";
  const { usd, uncounted, since } = data.month, limit = chosen("limit.month-usd");
  return `${usd.toFixed(2)} dollars since ${new Date(since).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}${typeof limit === "number" ? `, of ${limit} dollars` : ""}.${
    uncounted > 0 ? ` ${uncounted === 1 ? "One request has" : `${uncounted} requests have`} no known price and ${uncounted === 1 ? "is" : "are"} not in it.` : ""}`;
}

export const month = {
  id: "month", group: "ai", load: () => readApi("/api/v1/settings/month"),
  lines: (data) => [{ title: "Your chats and pictures this month", text: words(data), control: false, find: "cost money price dollars month usage spend picture" }],
  acts: {}
};
