import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The child owns a real PTY. Its fixture ends Node's stdin ReadStream after the
// first leased send starts, rather than closing the master (which also loses
// stdout) or pretending Ctrl-D in raw mode is an EOF event.
const runner = String.raw`
import fcntl, os, pty, select, signal, struct, subprocess, sys, termios, time
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
child = subprocess.Popen([sys.argv[1], sys.argv[2]], stdin=slave, stdout=slave, stderr=slave,
    start_new_session=True, env={**os.environ, 'TERM': 'xterm-256color', 'ENSEMBLE_TUI_LAYOUT': sys.argv[3]})
os.close(slave)
out = bytearray()
try:
    deadline = time.monotonic() + 20
    while child.poll() is None and time.monotonic() < deadline:
        ready, _, _ = select.select([master], [], [], 0.05)
        if ready:
            try: out.extend(os.read(master, 65536))
            except OSError: break
    if child.poll() is None:
        raise RuntimeError('fixture timed out: ' + out.decode('utf8', errors='replace')[-6000:])
    while True:
        ready, _, _ = select.select([master], [], [], 0)
        if not ready: break
        try:
            chunk = os.read(master, 65536)
            if not chunk: break
            out.extend(chunk)
        except OSError: break
    sys.stdout.buffer.write(out)
    if child.returncode != 0: raise RuntimeError('fixture exit ' + str(child.returncode) + ': ' + out.decode('utf8', errors='replace')[-6000:])
finally:
    if child.poll() is None:
        os.killpg(child.pid, signal.SIGKILL)
        child.wait()
    os.close(master)
`;

describe('Issue TUI stdin stream EOF', () => {
  it.skipIf(process.platform === 'win32').each(['pane', 'stream'])(
    'keeps the actual session binding alive after stream end in %s mode', (mode) => {
      const fixture = fileURLToPath(new URL('../process-fixtures/tty-stream-eof-process.mjs', import.meta.url));
      const output = execFileSync('python3', ['-c', runner, process.execPath, fixture, mode], {
        timeout: 25_000, encoding: 'utf8', maxBuffer: 5_000_000,
      });
      expect(output).toContain('TTY_EOF_FIRST_SEND');
      expect(output).toContain('TTY_EOF_ACCEPTED_LATER');
      expect(output).toContain('TTY_EOF_LATER_SEND');
      expect(output).toContain('TTY_EOF_FIXTURE_DONE');
    },
  );
});
