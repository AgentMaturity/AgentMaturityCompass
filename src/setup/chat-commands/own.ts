import type { NativeExtensionManager } from "../../extensions/nativeExtensionRuntime.js";
import type { NativeChatRow } from "../nativeInteractiveNavigation.js";
import type { ChatCommand } from "./command.js";

/** The inside of the chat that its own commands show and switch. Other commands use the rest of ChatCommandView. */
export interface ChatOwn {
  readonly commands: readonly ChatCommand[];
  readonly skills: () => readonly string[];
  readonly extensions: NativeExtensionManager;
  readonly plan: { readonly on: boolean; readonly refusal: string | null };
  /** The lines at the start of a chat: which AI, which tools, what asks first. */
  readonly scope: () => readonly string[];
  readonly status: () => readonly string[];
  /** The tool servers of the last answer. */
  readonly servers: () => readonly string[];
  /** The first words of the messages that wait until the answer is there. */
  readonly waiting: () => readonly string[];
  /** The record of the answer that is being written, or of the last one. */
  readonly record: () => string | null;
  /** Goes on with an old chat or a copy of it, with the AI, the tools and the limits that it was begun with, and shows its last words. Throws when AMC refuses it. */
  readonly open: (row: NativeChatRow, copy: boolean) => Promise<void>;
  readonly leave: () => void;
}
