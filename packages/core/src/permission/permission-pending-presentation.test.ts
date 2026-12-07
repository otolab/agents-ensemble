import { describe, expect, it } from 'vitest';
import { buildPermissionBrief } from './permission-brief.js';
import { formatPermissionSummaryForOperator } from './format-permission-summary-for-operator.js';
import { parsePermissionRequest } from './permission-request.js';
import { presentPendingPermission } from './permission-pending-presentation.js';
import { classifyExtensionSelect, visiblePermissionOptions } from './extension-permission.js';
import { formatSessionEventForConductor } from '../conductor/session/format-session-event.js';
import { SessionLogger } from '../conductor/session/session-logger.js';
import { encode, encodeVersion, gateDisplay, gateFrameBody, selectOptions } from '../../test/fixtures/permission-title-frame.js';

const title = encode(gateDisplay, gateFrameBody);
const payload = Buffer.from(JSON.stringify(gateFrameBody), 'utf8').toString('base64');
const options = selectOptions.map((name, index) => ({ name, optionId: `choice-${index}`, kind: 'allow_once' }));
function pending(outer: unknown, inner: unknown = outer) {
  const raw = { sessionId: 'session', toolCall: { toolCallId: 'pi-ui', title: outer,
    rawInput: { method: 'select', title: inner, options: selectOptions } }, options };
  return { id: 'pending-id', workerId: 'worker', createdAt: 1, request: parsePermissionRequest(raw) };
}
function shownTitles(value: ReturnType<typeof pending>) {
  const raw = value.request.raw as { toolCall: { title: string; rawInput: { title: string } } };
  return [raw.toolCall.title, raw.toolCall.rawInput.title];
}

describe('permission pending presentation', () => {
  it('restores only a strictly valid display and leaves internal raw and options untouched', () => {
    const original = pending(title);
    const originalRaw = original.request.raw;
    const before = JSON.stringify(originalRaw);
    const { permission: shown, rawIsFrameRedacted } = presentPendingPermission(original);
    expect(rawIsFrameRedacted).toBe(true);
    expect(shown).not.toBe(original);
    expect(original.request.raw).toBe(originalRaw);
    expect(JSON.stringify(original.request.raw)).toBe(before);
    expect(shownTitles(shown)).toEqual([`${gateDisplay}\n[Permission input frame hidden; use get_permission_input]`,
      `${gateDisplay}\n[Permission input frame hidden; use get_permission_input]`]);
    expect(JSON.stringify(shown)).not.toContain(payload);
    expect(shown.request.options).toEqual(original.request.options);
    expect(classifyExtensionSelect(shown.request)).toEqual(classifyExtensionSelect(original.request));
    expect(visiblePermissionOptions(shown.request)).toEqual(visiblePermissionOptions(original.request));
    // Fake markers inside the escaped original display are restored as text;
    // they are not treated as a second candidate for input.
    expect(shownTitles(shown)[0]).toContain('偽の表示\n          @@ENS-DATA@@');
  });

  it('redacts both available and unavailable v2 payloads without changing the raw request', () => {
    for (const input of [{ status: 'available', payload: JSON.stringify({ path: '/full-secret-fixture' }) },
      { status: 'unavailable', reason: 'input_not_lossless_json' }]) {
      const body = { version: 2, requestId: 'gate', executionId: 'child', toolName: 'read', parent: { status: 'root' }, input };
      const frame = encodeVersion('Permission Required\nshort display', body, 2);
      const original = pending(frame);
      const view = presentPendingPermission(original);
      expect(view.rawIsFrameRedacted).toBe(true);
      expect(shownTitles(view.permission)[0]).toContain('[Permission input frame hidden; use get_permission_input]');
      expect(JSON.stringify(view.permission)).not.toContain(Buffer.from(JSON.stringify(body)).toString('base64'));
      expect(shownTitles(original)[0]).toBe(frame);
    }
  });

  it('replaces both titles when a structural frame is corrupt, unknown or mismatched', () => {
    const other = encode(gateDisplay, { ...gateFrameBody, requestId: 'other' });
    const unknown = title.replace(/@@ENS-END v=1 bytes=(\d+)@@$/u, '@@ENS-END v=2 bytes=$1@@');
    const badLength = title.replace(/@@ENS-END v=1 bytes=(\d+)@@$/u, (_m, n: string) => `@@ENS-END v=1 bytes=${Number(n) + 1}@@`);
    const badMarker = title.replace('\n@@ENS-DATA@@\n', '\n@@ENS-BAD@@\n');
    const bothMarkersBad = badMarker.replace('@@ENS-END v=1', '@@ENS-BROKEN v=1');
    for (const [outer, inner] of [[title.slice(0, -1), title.slice(0, -1)], [unknown, unknown],
      [badLength, badLength], [badMarker, badMarker], [bothMarkersBad, bothMarkersBad], [title, other], ['ordinary', title], [title, 'ordinary'],
      [undefined, title], [title, null], [title.replace('\n@@ENS-DATA@@\n', '\n@@ENS-DATA@@\r\n'), title.replace('\n@@ENS-DATA@@\n', '\n@@ENS-DATA@@\r\n')]]) {
      const original = pending(outer, inner);
      const before = JSON.stringify(original.request.raw);
      const { permission: shown, rawIsFrameRedacted } = presentPendingPermission(original);
      expect(rawIsFrameRedacted).toBe(true);
      expect(shownTitles(shown)[0]).toContain('[Permission input frame unavailable; use get_permission_input]');
      expect(shownTitles(shown)[0]).toBe(shownTitles(shown)[1]);
      expect(JSON.stringify(shown)).not.toContain(payload);
      expect(JSON.stringify(original.request.raw)).toBe(before);
      expect(classifyExtensionSelect(shown.request)).toEqual(classifyExtensionSelect(original.request));
      expect(visiblePermissionOptions(shown.request)).toEqual(visiblePermissionOptions(original.request));
    }
  });

  it('does not classify inline, escaped or ordinary marker text as a frame', () => {
    for (const ordinary of ['Unknown select', 'Unknown @@ENS-DATA@@ inline', 'Unknown @@ENS-END v=2 bytes=4@@ inline',
      'Unknown\n\\@@ENS-DATA@@\ntext\n\\@@ENS-END v=1 bytes=3@@']) {
      const original = pending(ordinary);
      const view = presentPendingPermission(original);
      expect(view.rawIsFrameRedacted).toBe(false);
      expect(view.permission).toBe(original);
      expect(shownTitles(view.permission)).toEqual([ordinary, ordinary]);
    }
    // A bare marker is not enough; a complete, unescaped marker on its own
    // line is intentionally treated as a structural candidate.
    expect(presentPendingPermission(pending('Unknown\n@@ENS-DATA@@\ncontents')).rawIsFrameRedacted).toBe(true);
  });

  it('keeps encoded frame out of the visible brief, summary, logger event and formatted event', () => {
    for (const frame of [title, title.slice(0, -1), title.replace(/@@ENS-END v=1 bytes=(\d+)@@$/u, '@@ENS-END v=9 bytes=$1@@')]) {
      const original = pending(frame);
      const view = presentPendingPermission(original);
      const brief = buildPermissionBrief(view.permission.request);
      const operatorSummary = formatPermissionSummaryForOperator(view.permission);
      const inputRetrieval = { tool: 'get_permission_input' as const, pendingId: original.id,
        statusAtNotification: 'unavailable' as const };
      const event = { type: 'permission.pending' as const, permission: view.permission,
        workerLabel: 'fixture', rawIsFrameRedacted: true as const, inputRetrieval, brief, operatorSummary };
      const logger = new SessionLogger({ issueUrl: 'fixture', repoRoot: '/fixture' });
      let logged = '';
      logger.subscribe((value) => { logged = JSON.stringify(value); });
      logger.emit(event);
      const formatted = formatSessionEventForConductor(event);
      for (const text of [JSON.stringify(brief), operatorSummary, logged, formatted]) expect(text).not.toContain(payload);
      expect(formatted).toContain('rawIsFrameRedacted: true');
      expect(formatted).toContain('rawIsFiltered: true');
      expect(formatted).toContain('get_permission_input');
      expect(formatted).toContain('pendingId: pending-id');
      expect(formatted).toContain('statusAtNotification: unavailable');
      expect(original.request.raw).toEqual((pending(frame)).request.raw);
    }
  });
});
