import {
  formatSessionTimelineText,
  readSavedSessionTimeline,
} from './session-timeline.js';

export interface SessionTimelineCommandOptions {
  repoRoot: string;
  githubRepo?: string;
  issueUrl?: string;
  summary?: string;
  harnessLog?: string;
  json?: boolean;
}

export async function runSessionTimelineCommand(
  conductorAgentId: string,
  options: SessionTimelineCommandOptions,
): Promise<void> {
  try {
    const result = await readSavedSessionTimeline({
      repoRoot: options.repoRoot,
      conductorAgentId,
      githubRepo: options.githubRepo,
      issueUrl: options.issueUrl,
      summaryPath: options.summary,
      harnessLogPath: options.harnessLog,
    });
    console.log(
      options.json
        ? JSON.stringify(result, null, 2)
        : formatSessionTimelineText(result),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
