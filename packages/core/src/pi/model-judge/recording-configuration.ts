import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { JUDGE_CONFIG_MAX_BYTES } from './configuration.js';

export type JudgeRecordingSetting =
  | { enabled: true }
  | { enabled: false; reason: 'disabled' | 'configuration_unavailable' | 'invalid_recording_configuration' };

/** Only the judge's recording switch; provider/model and permission-system policy are not resolved here. */
export function parseJudgeRecordingSetting(source: string): JudgeRecordingSetting {
  try {
    const value: unknown = JSON.parse(source);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const recording = (value as Record<string, unknown>).recording;
    if (recording === undefined || recording === true) return { enabled: true };
    if (recording === false) return { enabled: false, reason: 'disabled' };
  } catch { /* Invalid configuration is not an instruction to enable recording. */ }
  return { enabled: false, reason: 'invalid_recording_configuration' };
}

/** Called by each recorder's asynchronous queue, never awaited by a permission decision. */
export async function readJudgeRecordingSetting(agentDir: string): Promise<JudgeRecordingSetting> {
  try {
    const file = await open(join(agentDir, 'extensions', 'ensemble-model-judge', 'config.json'), 'r');
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > JUDGE_CONFIG_MAX_BYTES) return { enabled: false, reason: 'invalid_recording_configuration' };
      const buffer = Buffer.alloc(JUDGE_CONFIG_MAX_BYTES + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead > JUDGE_CONFIG_MAX_BYTES) return { enabled: false, reason: 'invalid_recording_configuration' };
      return parseJudgeRecordingSetting(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)));
    } finally { await file.close(); }
  } catch { return { enabled: false, reason: 'configuration_unavailable' }; }
}
