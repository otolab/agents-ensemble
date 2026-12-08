#!/usr/bin/env python3
"""Instrument only the session test's final CLI spawn on an isolated runner."""
from pathlib import Path
import sys

path = Path(sys.argv[1])
source = path.read_text()
old_import = "import { spawnSync } from 'node:child_process';\n"
new_import = old_import + "import { appendFileSync } from 'node:fs';\n"
old_call = """    return spawnSync(process.execPath, [cliEntry, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...extraEnv,
        HOME: homeRoot,
        ENSEMBLE_USER_ROOT: userRoot,
      },
      timeout: 10_000,
    });"""
new_call = """    const countPath = process.env.ISSUE1076_COUNT_FILE;
    const category = args.some((arg) => /session-summary-(?:malformed|wrong-agent-id|wrong-issue-url|invalid-repo-root-format|negative-duration|unrepresentable-duration|fractional-started-at|unrepresentable-end)\\.json$/u.test(arg))
      ? 'summary-invalid' : 'other';
    if (countPath) appendFileSync(countPath, `${JSON.stringify({ event: 'start', category })}\\n`);
    const result = spawnSync(process.execPath, [cliEntry, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...extraEnv,
        HOME: homeRoot,
        ENSEMBLE_USER_ROOT: userRoot,
      },
      timeout: 10_000,
    });
    if (countPath) appendFileSync(countPath, `${JSON.stringify({ event: 'end', category, status: result.status, signal: result.signal, hasError: !!result.error, stderrEmpty: result.stderr === '' })}\\n`);
    return result;"""
if source.count(old_import) != 1 or source.count(old_call) != 1:
    raise SystemExit('counter patch does not match exactly once; stopping')
path.write_text(source.replace(old_import, new_import).replace(old_call, new_call))
