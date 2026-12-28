/**
 * Who let a chat rest: its person, or AMC. AMC ends the program of a quiet chat by itself, for example after 15 minutes
 * without a message or when another chat needs the place. That leaves no mark, and the next message starts the program again,
 * also a message that nobody pressed for. When its person pauses a chat, the signed record says so. From then on AMC refuses
 * every message that says it goes out by itself (`byItself`), from any window. A message of the person ends the pause, and so
 * does "Go on after a break".
 */
import { withPause, type NativeTaskDescriptor, type NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import type { Entry } from "./nativeTaskEntry.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

/** Refuses what nobody pressed for, as long as the person keeps the chat paused. A chat that is over has a refusal of its own. */
export function assertNotPaused(d: NativeTaskDescriptor, byItself: boolean | undefined): void {
  if (byItself && d.pausedByPerson && !d.closed && d.continuedBy === undefined)
    throw new NativeTaskServiceError("CHAT_PAUSED", 409, "You paused this chat, so AMC sends nothing into it by itself until you send a message.");
}

/** Writes the pause into the signed record, or takes it out. A reviewed example answers once, so it has nothing to pause, and its record is part of its review. */
export function markPause(descriptors: NativeTaskDescriptors, entry: Pick<Entry, "descriptor">, paused: boolean): void {
  descriptors.lock(() => {
    const current = descriptors.read(entry.descriptor.taskId);
    if (!current || current.closed || current.trial) return;
    if ((current.pausedByPerson === true) !== paused) descriptors.write(withPause(current, paused));
    entry.descriptor = withPause(entry.descriptor, paused);
  });
}

/** After "Go on after a break". A chat that did not start stays paused. */
export function endPause(descriptors: NativeTaskDescriptors, entry: Entry, byItself: boolean | undefined): void {
  if (!byItself && entry.state === "idle" && entry.descriptor.pausedByPerson) markPause(descriptors, entry, false);
}
