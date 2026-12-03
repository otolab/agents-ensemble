import {
  AcpClient,
  AcpProcessFailureError,
  AcpSessionConfigOptionError,
  type AcpClientOptions,
  type SessionUpdateHandler,
} from './acp-client.js';
import { spawnAcpProcess, type SpawnAcpProcessOptions } from './acp-process.js';
import type { PermissionHandler, PromptResult } from './types.js';

export interface AcpBridgeConnectOptions extends SpawnAcpProcessOptions {}

export class AcpBridgeCleanupError extends AggregateError {
  constructor(failure: unknown, cleanup: unknown) {
    super([failure, cleanup], failure instanceof AcpProcessFailureError
      ? `${failure.message}; ACP process cleanup could not be confirmed`
      : 'ACP connection and cleanup failed; process shutdown is unconfirmed');
  }
}

export interface AcpBridgeRunSessionOptions {
  cwd: string;
  prompt: string;
  /**
   * 指定した ID で `session/load` を試みる。通常の load 失敗時は新しい
   * session を作って prompt を続行するが、ACP config-option の検証・適用
   * エラーは伝播させ、新しい session は作らない。
   */
  resumeSessionId?: string;
  onUpdate?: SessionUpdateHandler;
  /** 注入 bridge 利用時も worker ごとの handler を渡せる。 */
  permissionHandler?: PermissionHandler;
}

export interface AcpBridgeRunSessionResult {
  sessionId: string;
  promptResult: PromptResult;
}

/**
 * Facade for dispatch: holds a connected ACP client over a child process.
 */
export class AcpBridge {
  private constructor(private readonly client: AcpClient) {}

  static async connect(
    options: AcpBridgeConnectOptions = {},
  ): Promise<AcpBridge> {
    const client = await spawnAcpProcess(options);
    try {
      await client.connect();
      return new AcpBridge(client);
    } catch (error) {
      const failure = await client.processFailure(error);
      try {
        await client.close();
      } catch (cleanupError) {
        throw new AcpBridgeCleanupError(failure, cleanupError);
      }
      throw failure;
    }
  }

  /** 接続済みクライアントから生成（integration / in-process Fake 用）。 */
  static fromClient(client: AcpClient): AcpBridge {
    return new AcpBridge(client);
  }

  async newSession(cwd: string): Promise<string> {
    try {
      return await this.client.newSession(cwd);
    } catch (error) {
      throw await this.client.processFailure(error);
    }
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    permissionHandler?: PermissionHandler,
  ): Promise<void> {
    try {
      if (permissionHandler) {
        return await this.client.withPermissionHandler(permissionHandler, () =>
          this.client.loadSession(sessionId, cwd),
        );
      }
      return await this.client.loadSession(sessionId, cwd);
    } catch (error) {
      throw await this.client.processFailure(error);
    }
  }

  async prompt(
    sessionId: string,
    prompt: string,
    onUpdate?: SessionUpdateHandler,
  ): Promise<PromptResult> {
    return this.promptSession(sessionId, prompt, { onUpdate });
  }

  async promptSession(
    sessionId: string,
    prompt: string,
    options?: {
      permissionHandler?: PermissionHandler;
      onUpdate?: SessionUpdateHandler;
    },
  ): Promise<PromptResult> {
    const run = () => this.client.prompt(sessionId, prompt, options?.onUpdate);
    try {
      if (options?.permissionHandler) {
        return await this.client.withPermissionHandler(options.permissionHandler, run);
      }
      return await run();
    } catch (error) {
      throw await this.client.processFailure(error);
    }
  }

  /** 進行中の prompt ターンを中止する。 */
  cancelSession(sessionId: string): void {
    this.client.cancelSession(sessionId);
  }

  /** Create session and run a single prompt (typical worker dispatch). */
  async runSession(
    options: AcpBridgeRunSessionOptions,
  ): Promise<AcpBridgeRunSessionResult> {
    const runPrompt = async (sessionId: string) =>
      this.prompt(sessionId, options.prompt, options.onUpdate);

    let sessionId = options.resumeSessionId;
    if (sessionId) {
      try {
        if (options.permissionHandler) {
          await this.client.withPermissionHandler(
            options.permissionHandler,
            () => this.loadSession(sessionId!, options.cwd),
          );
        } else {
          await this.loadSession(sessionId, options.cwd);
        }
      } catch (error) {
        if (error instanceof AcpSessionConfigOptionError) throw error;
        sessionId = undefined;
      }
    }

    if (!sessionId) {
      sessionId = await this.newSession(options.cwd);
    }

    const promptResult = options.permissionHandler
      ? await this.client.withPermissionHandler(options.permissionHandler, () =>
          runPrompt(sessionId!),
        )
      : await runPrompt(sessionId);

    return { sessionId, promptResult };
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

export { AcpClient, type AcpClientOptions };
