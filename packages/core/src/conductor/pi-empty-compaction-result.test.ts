import { describe, expect, it, vi } from 'vitest';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { normalizeEmptyCompactionResult } from './pi-empty-compaction-result.js';

function fixture(saved: Array<{ id: string; summary: string; tokensBefore: number; firstKeptEntryId: string; fromHook: boolean }>, firstKeptEntryId: string | null = null) {
  const old = { type: 'message', id: 'old' };
  const entries: object[] = [old];
  const original = vi.fn(async () => {
    entries.push(...saved.map(entry => ({ type: 'compaction', ...entry })));
    return { summary: 'summary', tokensBefore: 10, firstKeptEntryId };
  });
  const session = { compact: original, sessionManager: { getEntries: () => entries } } as unknown as AgentSession;
  normalizeEmptyCompactionResult(session);
  return { session, original };
}
const saved = { id: 'saved', summary: 'summary', tokensBefore: 10, firstKeptEntryId: 'saved', fromHook: true };

describe('empty-tail compaction result', () => {
  it('returns the actual new saved entry ID', async () => {
    const f = fixture([saved]);
    expect(await f.session.compact()).toMatchObject({ summary: 'summary', firstKeptEntryId: 'saved' });
    expect(f.original).toHaveBeenCalledOnce();
  });
  it('does not change a non-null Pi result', async () => {
    const f = fixture([], 'original');
    expect((await f.session.compact()).firstKeptEntryId).toBe('original');
  });
  it('refuses missing or ambiguous matches instead of guessing', async () => {
    for (const entries of [[], [{ ...saved, summary: 'other' }], [saved, { ...saved, id: 'second', firstKeptEntryId: 'second' }]]) {
      await expect(fixture(entries).session.compact()).rejects.toThrow('Could not identify');
    }
  });
});
