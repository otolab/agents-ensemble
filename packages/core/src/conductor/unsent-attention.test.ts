import { describe, expect, it } from 'vitest';
import { executeRecoveryInboxCommand } from './recovery-inbox-command.js';
import { getUnsentAttentionReferences, retainUnsentAttention } from './unsent-attention.js';

describe('unsent attention inspection', () => {
  it('keeps references out of metadata and shows secured input only on an explicit TTY request', () => {
    const rejected = { invalid: Infinity, toJSON: () => { throw new Error('must not serialize'); } };
    const summary = retainUnsentAttention({
      attemptId: '4', workflow: 'operator', reason: 'invalid-boundary-before-send',
      references: [rejected], inputTexts: ['secret\u001b[2J'],
    });
    const listing = executeRecoveryInboxCommand(undefined, '/recovery list').inspection!.text;
    expect(listing).toContain(summary.id);
    expect(listing).toContain('未送信');
    expect(listing).toContain('invalid-boundary-before-send');
    expect(listing).not.toContain('secret');
    const notTty = executeRecoveryInboxCommand(undefined, `/recovery held-show ${summary.id}`);
    expect(notTty.inspection!.text).not.toContain('secret');
    const tty = executeRecoveryInboxCommand(undefined, `/recovery held-show ${summary.id}`, { canDisplaySensitiveContent: true });
    expect(tty.inspection).toMatchObject({ sensitive: true });
    expect(tty.inspection!.text).toContain('secret\\u001b[2J');
    expect(tty.inspection!.text).not.toContain('\u001b');
    expect(getUnsentAttentionReferences(summary.id)?.[0]).toBe(rejected);
  });
});
