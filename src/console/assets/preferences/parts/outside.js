// Which places outside this computer an owner opened for the news of each person. The ticks above it are the person's own.
import { apiGet } from "../../api.js";
import { btn } from "../../look/kit.js";
import { names, ownNews } from "../../connections/addChannel.js";

const PAGE = "./integrations?view=messages", WORDS = "slack teams webhook discord message news outside place channel";
const opened = ({ enabled, routedEvents }) => enabled ? Object.keys(ownNews).filter((key) => routedEvents.includes(key)) : [];

export const outside = {
  id: "outside", group: "messages",
  load: async () => {
    const { status, signature } = await apiGet("/integrations/status");
    if (!signature.valid) return signature.reason === "integrations config missing" ? { places: [] } : null;
    return { places: status.channels.map((one) => ({ name: `${names[one.type] ?? "A place"} (${one.id})`, news: opened(one) })).filter(({ news }) => news.length > 0) };
  },
  lines: (data, { me }) => {
    if (me.userId === "local-demo") return [];
    const owner = me.roles?.includes("OWNER");
    const text = data === undefined ? "Looking at the places…" : data === null ? "AMC cannot check the places for messages now, so it sends nothing."
      : data.places.length > 0 ? data.places.map(({ name, news }) => `${name}: ${news.map((key) => ownNews[key]).join(". ")}.`).join(" ")
        : owner ? "None yet. You add one, and say there which news it may get." : "None yet. An owner adds one first.";
    return [{ title: "Places that may get this news", text, find: WORDS, pro: true,
      control: btn(owner && data?.places.length === 0 ? "Add a place" : "Open", { to: PAGE }) }];
  }
};
