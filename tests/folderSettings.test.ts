import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { signAmcConfig } from "../src/config/amcConfigSignature.js";
import { keepFoundSettings, loadRunConfig } from "../src/config/folderSettings.js";
import { loadAMCConfig, saveAMCConfig } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
import { at, ownHome } from "./settings/home.js";

ownHome();
function save() {
  const config = loadAMCConfig(at.project);
  saveAMCConfig(at.project, { ...config, supervise: { ...config.supervise, extraEnv: { PROJECT_SETTING: "local" } } });
}

test("work uses the folder environment only with consent and a current signature", () => {
  const read = () => loadRunConfig(at.project).supervise.extraEnv.PROJECT_SETTING;
  expect(read()).toBeUndefined();
  save();
  expect(read()).toBeUndefined();
  trustFolderForTest(at.project);
  expect(read()).toBeUndefined();
  signAmcConfig(at.project);
  expect(read()).toBe("local");
});

test("initial setup keeps pre-existing custom settings apart", () => {
  keepFoundSettings(at.project);
  save();
  keepFoundSettings(at.project);
  const folder = join(at.project, ".amc");
  const held = readdirSync(folder).find(name => name.startsWith("amc.config.yaml.found-"))!;
  expect(readFileSync(join(folder, held), "utf8")).toContain("PROJECT_SETTING");
  expect(loadRunConfig(at.project).supervise.extraEnv.PROJECT_SETTING).toBeUndefined();
});
