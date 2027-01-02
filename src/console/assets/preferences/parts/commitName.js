// One press takes the person's name for "Your name in commits of an AI" from their own Git settings.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { note } from "./note.js";

export const commitName = {
  id: "commit-name", group: "tools",
  lines: (data) => [{ title: "Take your name from Git", result: data?.sentence, control: btn("Use my name from Git", { act: "commit-name-take" }),
    text: "AMC reads your name and your address once from your own Git settings on this computer, and puts them into “Your name in commits of an AI”.",
    find: "git commit author email user.name user.email identity" }],
  acts: {
    async "commit-name-take"(_, __, api) {
      const view = await apiNativeRequest("/api/v1/settings/commit-name", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: {} }).catch((error) => ({ sentence: error.message }));
      if (view.settings) api.draw({ view });
      note(api, "commit-name", { sentence: view.sentence ?? html`The commands of your chats now commit as <bdi data-named>${view.settings.find(({ id }) => id === "code.chat-name").value}</bdi>.` });
    }
  }
};
