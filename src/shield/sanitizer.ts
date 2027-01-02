import { emitGuardEvent } from '../enforce/evidenceEmitter.js';

export interface SanitizeOptions {
  maxLength?: number;
  stripHtml?: boolean;
  stripUrls?: boolean;
  normalizeUnicode?: boolean;
}

export interface SanitizeResult {
  sanitized: string;
  removedCount: number;
}

const CONFUSABLES: Record<string, string> = {
  '\u0410': 'A', '\u0412': 'B', '\u0421': 'C', '\u0415': 'E', '\u041D': 'H',
  '\u041A': 'K', '\u041C': 'M', '\u041E': 'O', '\u0420': 'P', '\u0422': 'T',
  '\u0425': 'X', '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'p',
  '\u0441': 'c', '\u0443': 'y', '\u0445': 'x',
  '\uff21': 'A', '\uff22': 'B', '\uff23': 'C',
};

export function sanitize(text: string, options: SanitizeOptions = {}): SanitizeResult {
  let result = text;
  let removedCount = 0;

  if (options.normalizeUnicode) {
    result = result.split('').map(ch => CONFUSABLES[ch] ?? ch).join('');
  }

  // This produces text for the CLI and JSON. HTML views must still encode it.
  const remove = (): string => { removedCount++; return ''; };
  for (let pass = 0; ; pass++) {
    const before = result;
    const start = /<script(?=[\s/>]|$)/gi;
    const end = /<\/script(?=[\s/>])[^>]*(?:>|$)/gi;
    const parts: string[] = [];
    let at = 0;
    for (let match = start.exec(result); match; match = start.exec(result)) {
      parts.push(result.slice(at, match.index));
      removedCount++;
      end.lastIndex = start.lastIndex;
      at = end.exec(result) ? end.lastIndex : result.length;
      start.lastIndex = at;
    }
    parts.push(result.slice(at));
    result = parts.join('')
      .replace(/[\s/]on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, remove)
      .replace(/javascript\s*:/gi, remove)
      .replace(/data\s*:[^;\s,]+;[^"'\s)]+/gi, remove)
      .replace(/expression\s*\([^)]*\)/gi, remove);
    if (options.stripHtml) result = result.replace(/<[^<>]+>/g, remove);
    if (options.stripUrls) {
      result = result.replace(/https?:\/\/[^\s<>"']+/gi, () => { removedCount++; return '[URL]'; });
    }
    if (result === before) break;
    // Bound work on deeply nested input. Never return a partially checked string.
    if (pass === 15) { result = ''; break; }
  }

  if (options.maxLength && result.length > options.maxLength) {
    result = result.slice(0, options.maxLength);
  }

  emitGuardEvent({
    agentId: 'system', moduleCode: 'S4',
    decision: removedCount > 0 ? 'warn' : 'allow',
    reason: removedCount > 0 ? `Sanitized ${removedCount} items` : 'Input clean',
    severity: removedCount > 0 ? 'medium' : 'low',
    meta: { removedCount },
  });
  return { sanitized: result, removedCount };
}
