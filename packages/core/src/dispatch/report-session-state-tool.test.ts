import { describe, expect, it } from 'vitest';
import {
  createReportSessionStateTool,
  REPORT_SESSION_STATE_MAX_LENGTH,
} from './report-session-state-tool.js';

describe('createReportSessionStateTool', () => {
  const tool = createReportSessionStateTool().report_session_state!;

  it('requires a statusLine argument and returns the minimal snapshot shape', async () => {
    expect(tool.inputSchema).toMatchObject({
      required: ['statusLine'],
      properties: {
        statusLine: {
          type: 'string',
          maxLength: REPORT_SESSION_STATE_MAX_LENGTH,
        },
        workUnitStart: { type: 'boolean', default: false },
      },
    });

    const result = await tool.execute({
      statusLine: 'レビュー中：CIテスト待ち',
    });

    expect(result.structuredContent).toEqual({
      statusLine: 'レビュー中：CIテスト待ち',
    });
    expect(result.content[0]?.text).toContain(
      'statusLine: レビュー中：CIテスト待ち',
    );
  });

  it('accepts a statusLine at the 80-character limit using Unicode code points', async () => {
    const statusLine = '🧪'.repeat(REPORT_SESSION_STATE_MAX_LENGTH);

    const result = await tool.execute({ statusLine });

    expect(result.structuredContent).toEqual({ statusLine });
  });

  it('waits for persistence before reporting success', async () => {
    const reported: string[] = [];
    const persistentTool = createReportSessionStateTool({
      onReport: async (statusLine) => {
        reported.push(statusLine);
      },
    }).report_session_state!;

    const result = await persistentTool.execute({
      statusLine: '調査中：再現条件を確認',
    });

    expect(reported).toEqual(['調査中：再現条件を確認']);
    expect(result.structuredContent).toEqual({
      statusLine: '調査中：再現条件を確認',
    });
  });

  it('defaults workUnitStart to false, accepts booleans, and rejects other values', async () => {
    const reports: Array<[string, boolean]> = [];
    const persistentTool = createReportSessionStateTool({
      onReport: async (statusLine, workUnitStart) => {
        reports.push([statusLine, workUnitStart]);
      },
    }).report_session_state!;

    for (const args of [
      { statusLine: 'start', workUnitStart: true },
      { statusLine: 'update', workUnitStart: false },
      { statusLine: 'default' },
    ]) {
      expect((await persistentTool.execute(args)).structuredContent).toEqual({ statusLine: args.statusLine });
    }
    expect(reports).toEqual([['start', true], ['update', false], ['default', false]]);
    for (const workUnitStart of ['true', 1, null]) {
      await expect(persistentTool.execute({ statusLine: 'invalid', workUnitStart }))
        .rejects.toThrow('workUnitStart must be a boolean');
    }
    expect(reports).toHaveLength(3);
  });

  it('rejects an empty, missing, multiline, or overlong statusLine', async () => {
    await expect(tool.execute({})).rejects.toThrow(
      'report_session_state requires statusLine',
    );
    await expect(tool.execute({ statusLine: ' \t ' })).rejects.toThrow(
      'statusLine must not be empty',
    );
    await expect(
      tool.execute({ statusLine: 'first line\nsecond line' }),
    ).rejects.toThrow('statusLine must be one line');
    await expect(
      tool.execute({
        statusLine: '🧪'.repeat(REPORT_SESSION_STATE_MAX_LENGTH + 1),
      }),
    ).rejects.toThrow('must be at most 80 characters');
  });
});
