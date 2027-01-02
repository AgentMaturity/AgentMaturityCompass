/** See zip.js. Shared with the terminal, so that both read the ZIP file of ChatGPT and Claude in the same way. */
export function isZip(name: string): boolean;
export function chatTexts(file: { size: number; read: (from: number, to: number) => Promise<Uint8Array> }): AsyncGenerator<string, void, void>;
