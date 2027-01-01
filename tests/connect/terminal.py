"""Runs a program in a terminal of its own and types stdin into it, for what a program only asks there."""
import os
import pty
import select
import sys

pid, terminal = pty.fork()
if not pid:
    os.environ["SSH_TTY"] = os.ttyname(0)  # Exercise the terminal fallback even on a Mac with a display.
    os.execv(sys.argv[1], sys.argv[1:])
lines = sys.stdin.buffer.read().splitlines(keepends=True)
ended, asked = None, False
while True:
    if select.select([terminal], [], [], 0.1)[0]:
        try:
            data = os.read(terminal, 65536)
        except OSError:
            data = b""
        # A line is typed once its question is there: whoever asks reads everything that was typed before.
        asked = not data.rstrip(b"\x1b[0123456789;GJK").endswith(b"\n") if data else asked
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    elif asked and lines and ended is None:
        os.write(terminal, lines.pop(0))
        asked = False
    # macOS never reports the end of a terminal nobody writes to any more.
    elif ended is not None:
        break
    if ended is None and os.waitpid(pid, os.WNOHANG)[0]:
        ended = True
    elif ended and not data:
        break
