// The page AMC opens with, the setting start.page. pageTransition.js decides at the address /console/, before anything is
// painted (amcGoToStart). The frame does the rest: it knows who is here.
import { store } from "../shell.js";

const pageName = () => location.pathname.split("/").at(-1).replace(/\.html$/, "") || "home";

/** For "The page I left". Only the name: what stands behind it can name an agent or a chat. */
export const rememberPage = () => store("amc-left", pageName());

/** Whether AMC opened this page by itself, and not a press of the person. Then a page that this person cannot use gives way to Home. */
export function openedByItself() {
  try {
    const page = sessionStorage.getItem("amc-started");
    sessionStorage.removeItem("amc-started");
    return page?.split("?")[0] === pageName();
  } catch { return false; }
}
