import { describe, expect, it } from 'vitest';
import { executeRecoveryInboxCommand } from './recovery-inbox-command.js';
import { getUnsentAttentionReferences, retainUnsentAttention } from './unsent-attention.js';

describe('unsent attention inspection', () => {
  it('shows a lease-free rejection without fabricating an attempt', () => {
    const summary = retainUnsentAttention({
      workflow: 'issue', references: ['invalid'], inputTexts: ['retained input'],
      reason: 'invalid-boundary-before-send',
    });
    expect(summary.attemptId).toBeUndefined();
    const listing = executeRecoveryInboxCommand(undefined, '/recovery list').inspection!.text;
    const line = listing.split('\n').find(item => item.includes(summary.id));
    expect(line).toContain('lease 未受理');
    expect(line).not.toContain('attempt');
    const held = executeRecoveryInboxCommand(undefined, `/recovery held-show ${summary.id}`, { canDisplaySensitiveContent: true });
    expect(held.inspection!.text).toContain('retained input');
  });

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
