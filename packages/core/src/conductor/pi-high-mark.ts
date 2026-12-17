import type { AgentSession, ExtensionFactory, SettingsManager } from '@earendil-works/pi-coding-agent';

/** Pi's manual API aborts a live run. Only invoke it at the final settlement boundary. */
export function createPiHighMark(options: {
  highMark: number;
  settings: SettingsManager;
  getSession: () => AgentSession | undefined;
  warn: (message: string) => void;
}): { extension: ExtensionFactory; checkWall: () => void; isTriggering: () => boolean } {
  let triggering = false;
  const warned = new Set<string>();
  const checkWall = () => {
    const session = options.getSession();
    const selected = session?.model;
    if (!session || !selected) return;
    // Pi uses the selected model's override for settings, even when a virtual
    // selection uses the routed physical model's context window.
    const limits = session.routedModel?.model ?? selected;
    const window = session.getContextUsage()?.contextWindow ?? limits.contextWindow;
    if (!window || window <= 0) return;
    const reserve = options.settings.getCompactionSettings(selected).reserveTokens;
    if (options.highMark < window - reserve) return;
    const key = `${selected.provider}/${selected.id}|${limits.provider}/${limits.id}|${window}|${reserve}`;
    if (warned.has(key)) return;
    warned.add(key);
    options.warn(`Pi compaction highMark=${options.highMark} は ${limits.provider}/${limits.id} の壁 contextWindow=${window} − reserveTokens=${reserve} 以上です（settings model: ${selected.provider}/${selected.id}）。標準 compaction が先に発動する可能性があります。`);
  };
  const extension: ExtensionFactory = pi => {
    let ended = false;
    let compactedSinceEnd = false;
    pi.on('agent_end', () => { ended = true; compactedSinceEnd = false; });
    pi.on('session_before_compact', () => { if (ended) compactedSinceEnd = true; });
    pi.on('session_compact_failed', () => { if (ended) compactedSinceEnd = true; });
    pi.on('model_select', checkWall);
    pi.on('agent_settled', async (_event, ctx) => {
      checkWall();
      const shouldCheck = ended && !compactedSinceEnd;
      ended = false;
      compactedSinceEnd = false;
      if (!shouldCheck || triggering) return;
      const tokens = ctx.getContextUsage()?.tokens;
      if (tokens == null || tokens <= options.highMark) return;
      triggering = true;
      try {
        // Await callbacks: the settlement boundary holds subsequent Pi prompts
        // until compaction has completed or failed.
        await new Promise<void>((resolve, reject) => {
          try { ctx.compact({ onComplete: () => resolve(), onError: () => resolve() }); }
          catch (error) { reject(error); }
        });
      } finally {
        triggering = false;
      }
    });
  };
  return { extension, checkWall, isTriggering: () => triggering };
}
