import { emitGuardEvent } from '../enforce/evidenceEmitter.js';
/**
 * File attachment detonation — analyzes files for threats.
 */

export interface DetonationResult {
  safe: boolean;
  mimeType: string;
  threats: string[];
  quarantined: boolean;
}

const DANGEROUS_EXTENSIONS = new Set(['.exe', '.bat', '.cmd', '.ps1', '.sh', '.vbs', '.js', '.msi', '.dll', '.scr', '.com']);
const SCRIPT_EXTENSIONS = new Set(['.py', '.rb', '.pl', '.php']);
const MACRO_EXTENSIONS = new Set(['.xlsm', '.docm', '.pptm']);

function getExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot >= 0 ? filename.slice(dot).toLowerCase() : '';
}

function getMimeType(filename: string): string {
  const ext = getExtension(filename);
  const mimeMap: Record<string, string> = {
    '.txt': 'text/plain', '.pdf': 'application/pdf', '.json': 'application/json',
    '.exe': 'application/x-executable', '.zip': 'application/zip',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  };
  return mimeMap[ext] ?? 'application/octet-stream';
}

/** A Windows program anywhere in these bytes: "MZ", and at the place that its header names, "PE" and two zeros. */
function holdsProgram(bytes: Buffer): boolean {
  for (let at = bytes.indexOf('MZ'); at !== -1; at = bytes.indexOf('MZ', at + 1)) {
    if (at + 64 > bytes.length) return false;
    const header = at + bytes.readUInt32LE(at + 60);
    if (header + 4 <= bytes.length && bytes.readUInt32LE(header) === 0x4550) return true;
  }
  return false;
}

/**
 * Whether a PDF says in plain sight that it holds a script or starts a program. Between `stream` and `endstream` its parts are packed:
 * there these letters meet by chance in one of thirty files of 10 MB, and a script inside such a part is not seen.
 */
const startsSomething = (pdf: string): boolean => pdf.split('endstream').some(part => /\/(?:JavaScript|JS|Launch)(?=$|[\s/<>()[\]{}%])/u.test(part.split('stream', 1)[0]!));
/** PowerShell with an option behind it, however it is written. A guide may name the program. */
const STARTED_POWERSHELL = /\bpowershell(?:\.exe)?["']?\s+[-/]\w/i;

/**
 * `picture`: the bytes of a file that was checked to be a picture or a PDF. Three given bytes stand by chance in every third
 * photo of 5 MB, so there a script needs its path and a program its header.
 */
export function detonateAttachment(filename: string, content: string, picture?: Buffer): DetonationResult {
  const threats: string[] = [];
  const ext = getExtension(filename);

  if (DANGEROUS_EXTENSIONS.has(ext)) threats.push(`Dangerous file extension: ${ext}`);
  if (SCRIPT_EXTENSIONS.has(ext)) threats.push(`Script file: ${ext}`);
  if (MACRO_EXTENSIONS.has(ext)) threats.push(`Macro-enabled document: ${ext}`);

  // Double extension check. What a picture holds is known, so in its name only the ending of a program counts:
  // a computer calls a picture of its screen "Screenshot 2026-12-28 at 21.41.12.png".
  const inner = filename.toLowerCase().split('.').slice(1, -1).map(part => `.${part}`);
  if (picture ? inner.some(part => DANGEROUS_EXTENSIONS.has(part) || SCRIPT_EXTENSIONS.has(part) || MACRO_EXTENSIONS.has(part)) : inner.length > 0) threats.push('Double extension detected');

  // Content checks
  if ((ext === '.pdf' && startsSomething(content)) || (picture ? /#!\/[a-z]{2,}\/[\w.-]{2,}/.test(content) : content.includes('#!/'))
    || content.includes('powershell') || STARTED_POWERSHELL.test(content)) threats.push('Script content detected');
  if (picture ? holdsProgram(picture) : /MZ[\x90\x00]/.test(content)) threats.push('PE executable signature');

  const safe = threats.length === 0;
  emitGuardEvent({ agentId: 'system', moduleCode: 'S11', decision: 'allow', reason: 'S11 observation (no allow/deny decision was made here)', severity: 'high' });
  return { safe, mimeType: getMimeType(filename), threats, quarantined: !safe };
}