/**
 * The words of a PDF, for an AI that takes no PDF. A program of this computer reads them: PDFKit through osascript on a Mac,
 * pdftotext on Linux when it and bwrap are installed. The file comes from a stranger, so the reader sees this one file and the system and
 * nothing else. It writes nothing, has no network, starts no other program and ends after ten seconds. AMC keeps nothing of the
 * file, and no word of it reaches a log or an error text.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_NATIVE_IMAGES, MAX_NATIVE_PDF_BYTES } from "../attachments/nativeImageInput.js";
import { runProcess } from "../exec/runProcess.js";
import { bwrapBackend } from "../sandbox/bwrapBackend.js";
import { seatbeltPrerequisites } from "../sandbox/seatbeltNativeShell.js";
import { sbplString } from "../sandbox/seatbeltRules.js";
import { detonateAttachment } from "../shield/attachmentDetonation.js";

const OSASCRIPT = "/usr/bin/osascript", PDFTOTEXT = "/usr/bin/pdftotext";
const MOST_PAGES = 200, MOST_MS = 10_000, MOST_OUTPUT = 9 * 1024 * 1024;
/** The pages of a scan as pictures: the longest side in pixels, and how much base64 fits into one message beside its words. */
const SIDE = 1600, MOST_PICTURES = 8 * 1024 * 1024;

/** A reason in the words of a person. */
export class PdfProblem extends Error {
  constructor(message: string, readonly noWords = false) { super(message); this.name = "PdfProblem"; }
}
const UNREADABLE = "AMC cannot read this PDF. Open it in its own program and save it again.";
const LOCKED = "This PDF has a password. Save it without one, then add it again.";
const NO_WORDS = "This PDF holds no words. Its pages may be pictures, as from a scanner.";

export interface PdfWords {
  readonly text: string;
  /** How many pages the PDF has, and how many of them AMC read. On Linux AMC counts one page more than it reads, and no further. */
  readonly pages: number;
  readonly read: number;
}
export interface PdfPages extends Omit<PdfWords, "text"> {
  /** The first pages as JPEG, in base64. */
  readonly pictures: readonly string[];
}

/** Whether a program of this computer can read a PDF for AMC. */
export const readsPdfHere = (): boolean => process.platform === "darwin" ? seatbeltPrerequisites().ok && existsSync(OSASCRIPT)
  : process.platform === "linux" && existsSync(PDFTOTEXT) && bwrapBackend().available().ok;

/**
 * The fence for commands never starts osascript, because a command could ask other programs with it. Here the script is AMC's own
 * and cannot ask anybody: every system service is closed, and reading is open for the system and for the one folder only.
 */
const macFence = (folder: string): string => `(version 1)
(allow default)
(deny network* file-write* process-fork process-exec* mach-lookup lsopen appleevent-send job-creation ipc-posix-shm* ipc-sysv* iokit-open)
(allow process-exec (literal "${OSASCRIPT}"))
(deny signal process-info* (target others))
(deny file-read-data file-read-xattr)
(allow file-read-data (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Fonts")
  (literal "${OSASCRIPT}") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom") (subpath "${sbplString(folder)}"))
`;
const OPEN = `ObjC.import("PDFKit"); ObjC.import("AppKit");
function open(file) { const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(file)); return doc.isNil() ? null : doc; }`;
const WORDS = `${OPEN}
function run([file, most]) {
  const doc = open(file);
  if (!doc || doc.isLocked) return JSON.stringify({ locked: Boolean(doc) });
  const pages = Number(doc.pageCount), words = [];
  for (let at = 0; at < pages && at < Number(most); at += 1) words.push(ObjC.unwrap(doc.pageAtIndex(at).string) || "");
  return JSON.stringify({ pages, words });
}`;
const PICTURES = `${OPEN}
function run([file, most, side, room]) {
  const doc = open(file), pages = Number(doc.pageCount), pictures = [];
  for (let at = 0, sum = 0; at < pages && at < Number(most); at += 1) {
    const page = doc.pageAtIndex(at), box = page.boundsForBox(1).size, scale = Number(side) / Math.max(box.width, box.height);
    const image = page.thumbnailOfSizeForBox($.NSMakeSize(box.width * scale, box.height * scale), 1);
    const jpeg = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation).representationUsingTypeProperties(3, $({ NSImageCompressionFactor: 0.7 }));
    const data = ObjC.unwrap(jpeg.base64EncodedStringWithOptions(0));
    if ((sum += data.length) > Number(room)) break;
    pictures.push(data);
  }
  return JSON.stringify({ pages, pictures });
}`;

type Reader = (folder: string, file: string, signal?: AbortSignal) => Promise<unknown>;
/** What one of the scripts above says about the file. */
const onMac = (script: string, ...words: readonly string[]): Reader => async (folder, file, signal) => {
  const { stdout, terminatedBy, exitCode } = await runProcess({ argv: ["/usr/bin/sandbox-exec", "-p", macFence(folder), OSASCRIPT, "-l", "JavaScript", "-e", script, file, ...words],
    cwd: folder, env: { HOME: folder, TMPDIR: folder, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" }, stdin: "ignore", stdout: "capture", stderr: "ignore",
    maxCaptureBytes: MOST_OUTPUT, scrubValues: [], graceMs: 500, timeoutMs: MOST_MS, ...(signal ? { signal } : {}) }).done;
  ended(terminatedBy === "timeout", stdout.droppedBytes ?? 0);
  if (exitCode !== 0) throw new PdfProblem(UNREADABLE);
  return JSON.parse(stdout.text);
};
/** The fence for commands shows /usr and this folder. pdftotext ends each page with a form feed. */
const onLinux: Reader = async (folder, file, signal) => {
  const { confined, exitCode, timedOut, stdout, stderr, droppedBytes } = await bwrapBackend().run([PDFTOTEXT, "-enc", "UTF-8", "-l", String(MOST_PAGES + 1), file, "-"], folder,
    { writableRoots: [], timeoutMs: MOST_MS, outputBytes: MOST_OUTPUT, ...(signal ? { signal } : {}) });
  ended(timedOut, droppedBytes ?? 0);
  if (confined && /incorrect password/i.test(stderr)) return { locked: true };
  if (exitCode === 3) throw new PdfProblem("The maker of this PDF does not let its words be taken out.");
  if (!confined || exitCode !== 0) return {};
  const words = stdout.split("\f").slice(0, -1);
  return { pages: words.length, words: words.slice(0, MOST_PAGES) };
};
function ended(late: boolean, lost: number): void {
  if (late) throw new PdfProblem(`AMC stopped reading this PDF after ${MOST_MS / 1000} seconds. Save the pages that you need as a PDF of their own.`);
  if (lost > 0) throw new PdfProblem("This PDF is much larger inside than it looks. AMC stopped reading it.");
}

let before: Promise<unknown> = Promise.resolve(), waiting = 0;
const MOST_WAITING = 20;
/** Gives the bytes to a reader in a folder of their own, one file after the other, and takes the folder away again. */
async function read(bytes: Buffer, reader: Reader, signal?: AbortSignal): Promise<Record<string, unknown>> {
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new PdfProblem("This file is not a PDF.");
  if (bytes.length > MAX_NATIVE_PDF_BYTES) throw new PdfProblem(`This PDF is larger than ${MAX_NATIVE_PDF_BYTES / 1024 / 1024} MB.`);
  if (!detonateAttachment("file.pdf", bytes.toString("latin1"), bytes).safe) throw new PdfProblem("This PDF holds a program or the words of a script, so AMC does not read it.");
  if (waiting >= MOST_WAITING) throw new PdfProblem("AMC still reads other PDFs. Try again in a moment.");
  waiting += 1;
  const run = before.then(async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-pdf-"))); // 0700
    try {
      const file = join(folder, "file.pdf");
      writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
      return await reader(folder, file, signal) as Record<string, unknown> | null;
    } catch (error) {
      throw error instanceof PdfProblem ? error : new PdfProblem(UNREADABLE);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  }).finally(() => { waiting -= 1; });
  before = run.catch(() => undefined);
  const said = await run ?? {};
  if (said["locked"] === true) throw new PdfProblem(LOCKED);
  if (!Number.isSafeInteger(said["pages"]) || Number(said["pages"]) < 1) throw new PdfProblem(UNREADABLE);
  return said;
}

/** Signs that nobody sees, and halves of signs, would make a message invalid. */
const plain = (words: unknown): string => Buffer.from(String(words).replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ""), "utf8").toString("utf8")
  .split("\n").map(line => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();

/** The words of the first 200 pages, each page with its number. Throws a PdfProblem in the words of a person. */
export async function pdfWords(bytes: Buffer, signal?: AbortSignal): Promise<PdfWords> {
  const said = await read(bytes, process.platform === "darwin" ? onMac(WORDS, String(MOST_PAGES)) : onLinux, signal);
  const words = Array.isArray(said["words"]) ? said["words"].map(plain) : [], pages = Number(said["pages"]);
  if (words.every(page => page === "")) throw new PdfProblem(NO_WORDS, true);
  const text = pages === 1 ? words[0]! : [...words.map((page, at) => `[Page ${at + 1}]\n${page || "(no words)"}`),
    ...(words.length < pages ? [`[AMC read the first ${words.length} pages. The PDF has more.]`] : [])].join("\n\n");
  return { text, pages, read: words.length };
}

/** The first pages of a scan as pictures, as many as one message takes. Null where this computer cannot make them. */
export async function pdfPages(bytes: Buffer, signal?: AbortSignal): Promise<PdfPages | null> {
  if (process.platform !== "darwin") return null;
  const said = await read(bytes, onMac(PICTURES, String(MAX_NATIVE_IMAGES), String(SIDE), String(MOST_PICTURES)), signal);
  const pictures = Array.isArray(said["pictures"]) ? said["pictures"].map(String) : [];
  return pictures.length === 0 ? null : { pictures, pages: Number(said["pages"]), read: pictures.length };
}
