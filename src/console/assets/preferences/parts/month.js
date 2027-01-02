// What the person's own chats and pictures cost this month, below "My limit for a month".
import { readApi } from "../../hpKit.js";
import { chosen } from "../../choices.js";
import { day } from "../../look/dates.js";

function words(data) {
  if (data === undefined) return "Adding up your chats…";
  if (!data?.month) return "AMC could not count this month, so it cannot hold a limit. Check the records.";
  const { usd, estimated, uncounted, since } = data.month, limit = chosen("limit.month-usd");
  return `${estimated > 0 ? "About " : ""}${usd.toFixed(2)} dollars since ${day(since, { year: false })}${typeof limit === "number" ? `, of ${limit} dollar${limit === 1 ? "" : "s"}` : ""}.${
    uncounted > 0 ? ` ${uncounted === 1 ? "One request has" : `${uncounted} requests have`} no known price and ${uncounted === 1 ? "is" : "are"} not in it.` : ""}${
    estimated > 0 ? ` ${estimated === 1 ? "One request was stopped or failed. Its price is" : `${estimated} requests were stopped or failed. Their price is`} an estimate.` : ""}`;
}

export const month = {
  id: "month", group: "ai", load: () => readApi("/api/v1/settings/month"),
  lines: (data) => [{ title: "Your chats and pictures this month", text: words(data), control: false, find: "cost money price dollars month usage spend picture" }],
  acts: {}
};
