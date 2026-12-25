// A box of these pages: its content, and the cross that closes it.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";

export const inBox = (api, label, content) => api.show(html`${content}<button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label, look: "ask" });
