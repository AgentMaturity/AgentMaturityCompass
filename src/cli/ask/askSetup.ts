/** Questions about the setup only when a person sits at both ends; a script gets no answer to them and goes on at once. */
import { chatSetupDeps } from "../../setup/nativeChatSetupIo.js";

export function setupDeps(log: (line: string) => void, person: boolean): ReturnType<typeof chatSetupDeps> {
  const asks = person && process.stdout.isTTY === true, deps = chatSetupDeps({ log: asks ? log : () => undefined });
  return asks ? deps : { ...deps, choose: undefined, whose: undefined, ask: async () => null, askSecret: async () => "" };
}
