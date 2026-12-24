// A Word, Excel, PowerPoint or OpenDocument file beside a message: AMC takes the words out here in the page, and they go
// along as a text file does. The file itself is not sent.
import { OfficeProblem, readOffice } from "../officeText.js";

export { isOffice } from "../officeText.js";
export const OFFICE = ".docx,.docm,.xlsx,.xlsm,.pptx,.pptm,.odt,.ods,.odp";
const kilobytes = (bytes) => `${Math.ceil(bytes / 1024)} KB`;

/** @param {File} file
 *  @param {number} most bytes that a message may have */
export async function readOfficeFile(file, most) {
  if (!file.name || file.name.length > 200 || /[\x00-\x1f\x7f/\\]/.test(file.name)) throw new OfficeProblem("Give it a shorter name without special signs.");
  const text = await readOffice(file), bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > most) throw new OfficeProblem(`It holds ${kilobytes(bytes)} of words, and one message takes ${kilobytes(most)}. Save the part that you need as a file of its own, or put the file into the folder and let the AI read it there.`);
  return Object.freeze({ name: file.name, bytes, text, made: "Only its words go along" });
}
