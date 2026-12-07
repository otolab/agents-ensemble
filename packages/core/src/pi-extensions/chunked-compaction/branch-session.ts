import { SessionManager, type AgentSession, type SessionEntry } from '@earendil-works/pi-coding-agent';

/**
 * Fork the frozen active path without replacing, writing, or disposing the
 * conductor's session. This is Pi's history fork, not its full clone lifecycle.
 */
export function createCompactionBranchSessionManager(
  cwd: string,
  branch: readonly SessionEntry[],
  leafId: string,
): SessionManager {
  if (!leafId || branch.at(-1)?.id !== leafId) {
    throw new Error('Compaction branch leaf does not match snapshot.');
  }
  // Do not include the original session header: the temporary source and the
  // resulting official branch must both have identities independent of it.
  const manager = SessionManager.inMemory(cwd, undefined, structuredClone([...branch]));
  if (manager.getLeafId() !== leafId || manager.getBranch().length !== branch.length) {
    throw new Error('Compaction branch snapshot is not an active path.');
  }
  manager.createBranchedSession(leafId);
  return manager;
}

/** The factory must create a session with its own extension runtime/loader. */
export async function createCompactionBranchSession(input: {
  cwd: string;
  branch: readonly SessionEntry[];
  leafId: string;
  mainSessionId: string;
  createSession: (manager: SessionManager) => Promise<AgentSession>;
}): Promise<AgentSession> {
  const manager = createCompactionBranchSessionManager(input.cwd, input.branch, input.leafId);
  const session = await input.createSession(manager);
  try {
    // Keep the tool declarations for the cached prefix, but never execute a
    // tool or allow a follow-up model request after a tool-use response.
    session.agent.beforeToolCall = async () => {
      session.agent.abort();
      return { block: true, reason: 'Tools are disabled for compaction.' };
    };
    const stream = session.agent.streamFunction;
    session.agent.streamFunction = (model, context, options) => stream(model, context, {
      ...options,
      onPayload: async (payload, selectedModel) => {
        const replacement = await options?.onPayload?.(payload, selectedModel);
        const value = replacement === undefined ? payload : replacement;
        // Do not add cache options to APIs or requests that did not provide one.
        if (selectedModel.api !== 'openai-responses' || !value || typeof value !== 'object' || Array.isArray(value) ||
            typeof (value as Record<string, unknown>).prompt_cache_key !== 'string') return replacement;
        return { ...value, prompt_cache_key: input.mainSessionId };
      },
    });
    return session;
  } catch (error) {
    try { await disposeCompactionBranchSession(session); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Compaction session setup and cleanup failed.'); }
    throw error;
  }
}

/** Mirror Pi runtime shutdown for this session only, including extension cleanup. */
export async function disposeCompactionBranchSession(session: AgentSession): Promise<void> {
  const errors: unknown[] = [];
  try { await session.abort(); } catch (error) { errors.push(error); }
  try {
    if (session.extensionRunner.hasHandlers('session_shutdown')) {
      await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    }
  } catch (error) { errors.push(error); }
  try { session.dispose(); } catch (error) { errors.push(error); }
  if (errors.length) throw new AggregateError(errors, 'Compaction session cleanup failed.');
}
