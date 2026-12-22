"""Runs a program in a terminal of its own and types stdin into it, for what a program only asks there."""
import os
import pty
import select
import sys

pid, terminal = pty.fork()
if not pid:
    os.execv(sys.argv[1], sys.argv[1:])
os.write(terminal, sys.stdin.buffer.read())
ended = None
while True:
    if select.select([terminal], [], [], 0.1)[0]:
        try:
            data = os.read(terminal, 65536)
        except OSError:
            data = b""
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    # macOS never reports the end of a terminal nobody writes to any more.
    elif ended is not None:
        break
    if ended is None and os.waitpid(pid, os.WNOHANG)[0]:
        ended = True
    elif ended and not data:
        break
