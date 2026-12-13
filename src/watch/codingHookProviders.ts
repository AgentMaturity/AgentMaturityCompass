import type { HookIntegrationProvider } from "../adapters/hookIntegration.js";
import { qualifiedReleases, releaseName } from "../adapters/hookProviders/releaseQualification.js";
import { providerSchema } from "../bridge/hookProviders.js";

// ACS and DSH are protocol bridges. Codex observes completed calls outside the control bridge.
type CodingProvider = Exclude<HookIntegrationProvider, "acs" | "dsh">;
const providers: CodingProvider[] = [...providerSchema.options.filter(id => id !== "acs" && id !== "dsh"), "codex"];
export const codingHookProviders = providers.map(provider => ({
  provider,
  label: provider === "codex" ? "Codex" : provider === "gemini-cli" ? "Gemini CLI" : releaseName(provider),
  control: provider !== "codex",
  qualifiedVersions: provider === "claude-code" || provider === "pi" ? qualifiedReleases(provider) : []
}));
