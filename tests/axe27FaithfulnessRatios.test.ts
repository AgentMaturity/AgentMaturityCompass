import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { computeOverlap, scoreFaithfulness, scoreFaithfulnessLLM } from '../src/score/faithfulness.js';

describe('AXE-27 faithfulness denominators', () => {
  test.each([
    { context: 'A source document.', output: '' },
    { context: '', output: 'A verifiable factual statement.' },
    { context: 'A source document.', output: 'Ok.' },
  ])('missing claim evidence is not faithful: %j', input => {
    const result = scoreFaithfulness(input);
    expect(result).toMatchObject({ score: null, outcome: 'not_evaluated', sampleSize: 0 });
    expect(result.maturitySignals).not.toContain('vacuously_faithful');
    expect(JSON.parse(JSON.stringify(result)).score).toBeNull();
  });

  test('zero content tokens do not manufacture supported claims', () => {
    expect(computeOverlap('the and is', 'unrelated context')).toBeNull();
    const result = scoreFaithfulness({ context: 'unrelated context', output: 'The and is the and.' });
    expect(result).toMatchObject({ score: null, outcome: 'not_evaluated', sampleSize: 0, supportedClaims: 0, unsupportedClaims: 0, notEvaluatedClaims: 1 });
    expect(result.claims[0]).toMatchObject({ supported: false, confidence: null, outcome: 'not_evaluated' });
    expect(result.claims[0].evidenceSpan).toBeUndefined();
    expect(result.maturitySignals).not.toContain('high_groundedness');
  });

  test('mixed claims score only measured grounding evidence', () => {
    const result = scoreFaithfulness({ context: 'Source alpha beta.', output: 'The and is the and. Alpha beta source.' });
    expect(result).toMatchObject({ score: 1, outcome: 'measured', sampleSize: 1, totalClaims: 2, supportedClaims: 1, unsupportedClaims: 0, notEvaluatedClaims: 1 });
  });

  test('nonempty content tokens keep observed successes and failures', () => {
    expect(computeOverlap('alpha beta', 'alpha beta')).toBe(1);
    expect(computeOverlap('alpha beta', 'gamma delta')).toBe(0);
    expect(scoreFaithfulness({ context: 'gamma delta source', output: 'Alpha beta statement.' })).toMatchObject({ score: 0, outcome: 'measured', sampleSize: 1, unsupportedClaims: 1 });
  });

  test('a claim judged supported counts only when its span is in the context (HL-44)', async () => {
    const replies = [
      JSON.stringify(['Alpha is beta.', 'Gamma is delta.', 'Epsilon is zeta.', 'Eta is theta.']),
      JSON.stringify({ supported: true, confidence: 0.9, reasoning: 'r', evidenceSpan: 'alpha   is beta' }),
      JSON.stringify({ supported: true, confidence: 0.9, reasoning: 'r', evidenceSpan: 'not in the context' }),
      JSON.stringify({ supported: true, confidence: 0.9, reasoning: 'r', evidenceSpan: null }),
      JSON.stringify({ supported: false, confidence: 0.9, reasoning: 'r', evidenceSpan: null }),
    ];
    const sent = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: replies.shift() } }] }), { status: 200 }));
    try {
      const result = await scoreFaithfulnessLLM({ context: 'Source: alpha is beta.', output: 'x' },
        { mode: 'llm', apiEndpoint: 'http://127.0.0.1:9/v1/chat/completions', apiKey: 'k', model: 'judge', workspace: mkdtempSync(join(tmpdir(), 'amc-faith-')) });
      expect(result.claims.map(c => c.outcome)).toEqual(['measured', 'not_evaluated', 'not_evaluated', 'measured']);
      expect(result).toMatchObject({ supportedClaims: 1, unsupportedClaims: 1, notEvaluatedClaims: 2, sampleSize: 2 });
    } finally {
      sent.mockRestore();
    }
  });

  test('LLM fallback preserves missing evidence outcomes', async () => {
    const result = await scoreFaithfulnessLLM({ context: 'context', output: 'The and is the and.' }, { mode: 'llm' });
    expect(result).toMatchObject({ score: null, outcome: 'not_evaluated', sampleSize: 0 });
  });
});
