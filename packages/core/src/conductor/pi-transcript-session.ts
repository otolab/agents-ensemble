import { SessionManager, type FileEntry } from '@earendil-works/pi-coding-agent';

/** Parse a validated transcript in memory without opening or modifying its source. */
export function createPiTranscriptSession(contents: Buffer, cwd: string): SessionManager {
  const entries = contents.toString('utf8').split('\n')
    .filter((line) => line.trim()).map((line) => JSON.parse(line)) as FileEntry[];
  return SessionManager.inMemory(cwd, undefined, entries);
}
