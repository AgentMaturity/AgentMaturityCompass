// A Word, Excel, PowerPoint or OpenDocument file beside a message: AMC takes the words out here in the page, and they go
// along as a text file does. The file itself is not sent. For an AI that takes no PDF the same happens with a PDF: a program of
// this computer reads its words for AMC (src/documents/pdfWords.ts), and the pages of a scan come back as pictures.
import { OfficeProblem, readOffice } from "../officeText.js";
import { plainErrorText } from "../plainError.js";
import { pdfWords } from "./server.js";
import { inKB } from "./setup.js";

export { isOffice } from "../officeText.js";
export const OFFICE = ".docx,.docm,.xlsx,.xlsm,.pptx,.pptm,.odt,.ods,.odp";
const kilobytes = (bytes) => `${Math.ceil(bytes / 1024)} KB`;

function assertName({ name }) {
  if (!name || name.length > 200 || /[\x00-\x1f\x7f/\\]/.test(name)) throw new OfficeProblem("Give it a shorter name without special signs.");
}
/** Words beside a message. `most`: the bytes that a message may have. */
function asText({ name }, text, most, made) {
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > most) throw new OfficeProblem(`It holds ${kilobytes(bytes)} of words, and one message takes ${kilobytes(most)}. Save the part that you need as a file of its own, or put the file into the folder and let the AI read it there.`);
  return Object.freeze({ name, bytes, text, made });
}

/** @param {File} file
 *  @param {number} most bytes that a message may have */
export async function readOfficeFile(file, most) {
  assertName(file);
  return asText(file, await readOffice(file), most, "Only its words go along");
}

const base64 = (file) => new Promise((done, fail) => {
  const reader = Object.assign(new FileReader(), { onload: () => done(reader.result.split(",")[1] ?? ""), onerror: () => fail(new OfficeProblem("AMC cannot open it. Choose it again.")) });
  reader.readAsDataURL(file);
});

/** @param {File} file */
async function readPdf(file, { most, largest, sees }) {
  assertName(file);
  if (file.size > largest) throw new OfficeProblem(`This PDF has ${inKB(file.size)}. Up to ${inKB(largest)} fit.`);
  const { pages, read, text, pictures } = await pdfWords(await base64(file), sees).catch((error) => {
    const why = plainErrorText(error);
    throw new OfficeProblem(error.code === "NATIVE_PDF_NO_WORDS" ? `${why} ${sees ? "Send a page as a picture." : "This AI cannot see pictures."}` : why);
  });
  if (!pictures) return asText(file, text, most, read < pages ? `The first ${read} pages. Only their words go along` : `${pages === 1 ? "1 page" : `${pages} pages`}. Only its words go along`);
  const name = file.name.replace(/\.pdf$/i, "").slice(0, 150);
  return { pictures: pictures.map((data, at) => new File([Uint8Array.from(atob(data), (sign) => sign.charCodeAt(0))], `${name}, page ${at + 1}.jpg`, { type: "image/jpeg" })),
    said: `“${file.name}” holds no words, so ${read < pages ? `its first ${read} of ${pages} pages go` : pages === 1 ? "its page goes" : "its pages go"} along as ${pages === 1 ? "a picture" : "pictures"}.` };
}

/** PDFs for an AI that takes none, one after the other. Gives for each how it ended: its words, or `pictures` to add in its place, or why not.
 *  @param {File[]} files
 *  @param {{ most: number, largest: number, sees: boolean }} fits
 *  @returns {Promise<Map<File, PromiseSettledResult<object> | { pictures: File[], said: string }>>} */
export async function readPdfs(files, fits) {
  const got = new Map();
  for (const file of files) {
    const [one] = await Promise.allSettled([readPdf(file, fits)]);
    got.set(file, one.value?.pictures ? one.value : one);
  }
  return got;
}

/** What stands beside the pages of a scan as long as one of them waits, each sentence once. */
export const aboutScans = (files) => [...new Set(files.flatMap(({ said }) => said ?? []))];
