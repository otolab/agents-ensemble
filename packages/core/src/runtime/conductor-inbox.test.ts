import { describe, expect, it, vi } from 'vitest';
import { ConductorInbox } from './conductor-inbox.js';
import type { WorkerAcpSession } from '../dispatch/worker-acp-session.js';
import { takePermissionInputScope } from '../permission/permission-input-scope.js';
import { permissionInputNamespace } from '../permission/permission-input-frame.js';

const selected = { outcome: { outcome: 'selected' as const, optionId: 'allow-once' } };
const request = () => ({ sessionId: 'session', toolCall: { title: 'fixture', rawInput: { method: 'select', title: 'fixture' } },
  _meta: { [permissionInputNamespace]: { version: 2, requestId: 'gate', executionId: 'execution', toolName: 'write', parent: { status: 'root' }, input: { status: 'available', payload: JSON.stringify({ secret: 'not retained by observer' }) } } } });

describe('ConductorInbox response boundary observations', () => {
  it('captures validated references and identifiers before pending scope deletion, not raw input', async () => {
    const inbox = new ConductorInbox(); const observer = vi.fn(); inbox.observePermissionResponses(observer);
    const session = { sessionId: 'session', acpCwd: '/repo', bridge: {} } as WorkerAcpSession;
    inbox.subscribe(message => {
      if (message.type === 'permission.request') {
        expect(takePermissionInputScope(message.request)).toBeDefined();
        inbox.fulfillPermission(message.id, selected);
      }
    });
    expect(await inbox.createPermissionHandler('worker', session)(request())).toEqual(selected); await inbox.drain();
    expect(observer).toHaveBeenCalledOnce(); const [captured, response] = observer.mock.calls[0]!;
    expect(captured).toMatchObject({ workerId: 'worker', sessionId: 'session', scope: { workerId: 'worker', sessionId: 'session', bridge: session.bridge },
      permissionInput: { gateRequestId: 'gate', executionId: 'execution', toolName: 'write', parent: { status: 'root' } } });
    expect(captured).not.toHaveProperty('request'); expect(JSON.stringify(captured.permissionInput)).not.toContain('secret'); expect(response).toEqual(selected);
  });
  it('leaves foreign or replacement-bridge session references unavailable', async () => {
    const inbox = new ConductorInbox(); const observer = vi.fn(); inbox.observePermissionResponses(observer);
    const session = { sessionId: 'session', acpCwd: '/repo', bridge: {} } as WorkerAcpSession;
    const handler = inbox.createPermissionHandler('worker', session); session.bridge = {} as WorkerAcpSession['bridge'];
    inbox.subscribe(message => { if (message.type === 'permission.request') inbox.fulfillPermission(message.id, selected); });
    await handler(request()); await inbox.drain(); expect(observer.mock.calls[0]![0].scope).toBeUndefined();
  });
  it('bounds deferred observations during bulk shutdown without delaying original responses', async () => {
    const inbox = new ConductorInbox(); const observed = vi.fn(); inbox.observePermissionResponses(observed);
    const decisions = Array.from({ length: 1000 }, () => inbox.requestPermission('worker', request()));
    inbox.closePermissionRequests(); expect(inbox.permissionResponseObservationDrops).toBe(900);
    expect(await Promise.all(decisions)).toHaveLength(1000); await inbox.drain(); expect(observed).toHaveBeenCalledTimes(100);
  });
  it('observes automatic shutdown denials too, and contains throwing, rejected and unresolved observers', async () => {
    const inbox = new ConductorInbox(); const observed = vi.fn();
    inbox.observePermissionResponses(() => { throw new Error('must not escape'); });
    inbox.observePermissionResponses(async () => { throw new Error('must not reject permission'); });
    inbox.observePermissionResponses(() => new Promise<void>(() => {}));
    const stop = inbox.observePermissionResponses(observed);
    const pending = inbox.requestPermission('worker', request()); inbox.closePermissionRequests();
    expect((await pending).outcome).toBeDefined(); await inbox.drain(); expect(observed).toHaveBeenCalledOnce();
    expect((await inbox.requestPermission('worker', request())).outcome).toBeDefined(); await inbox.drain(); expect(observed).toHaveBeenCalledTimes(2);
    stop(); await inbox.requestPermission('worker', request()); await inbox.drain(); expect(observed).toHaveBeenCalledTimes(2);
  });
});
