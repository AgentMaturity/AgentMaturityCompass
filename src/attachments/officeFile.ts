import { inflateRawSync } from "node:zlib";
import { MOST_BYTES, MOST_UNPACKED, OfficeProblem, isOffice, partsOf, wordsOf } from "../console/assets/officeText.js";

/**
 * The words of a Word, Excel, PowerPoint or OpenDocument file, for the terminal and for an agent that reads the folder. The
 * page has the same reader (src/console/assets/officeText.js); only the unpacking differs. The file is data from a stranger:
 * nothing in it runs, and unpacking stops at MOST_UNPACKED.
 */
export { MOST_BYTES as OFFICE_MOST_BYTES, isOffice };

/** Throws an Error whose message is one or two plain sentences for a person. */
export function officeWords(name: string, bytes: Uint8Array): string {
  let room = MOST_UNPACKED;
  const unpack = (data: Uint8Array): Uint8Array => {
    try {
      const whole = inflateRawSync(data, { maxOutputLength: Math.max(1, room) });
      room -= whole.length;
      return whole;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw new OfficeProblem("It is much larger inside than it looks. AMC stopped reading it.");
      throw error;
    }
  };
  try {
    return wordsOf(name, new Map(partsOf(bytes, name).map(part => [part.name, part.packed ? unpack(part.data) : part.data])));
  } catch (error) {
    throw error instanceof OfficeProblem ? error : new OfficeProblem("AMC cannot read this file. Open it in its own program and save it again.");
  }
}
