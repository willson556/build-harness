#!/usr/bin/env python3
# Runs one command in a pseudo-terminal for lib/term.mjs (build has no native pty module).
#   pty-helper.py COLS ROWS CMD ARGS...
# stdin -> the terminal, the terminal -> stdout (raw bytes). fd 3 takes resize lines "COLS ROWS\n".
# Ends when the command ends or stdin closes (the page went away); exits with the command's status.
import os, sys, pty, select, fcntl, termios, struct, signal, errno

def main():
    cols, rows, argv = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
    def size(c, r, f=None):
        try: fcntl.ioctl(fd if f is None else f, termios.TIOCSWINSZ, struct.pack('HHHH', max(2, min(r, 500)), max(2, min(c, 1000)), 0, 0))
        except OSError: pass
    pid, fd = pty.fork()
    if pid == 0:
        # the size is set on the child's own terminal before exec, so a command that asks at once never sees 0x0
        # (setting it only from the parent raced the exec: `stty size` printed "0 0" on a busy box)
        try:
            size(cols, rows, 0)
            os.execvp(argv[0], argv)
        finally: os._exit(127)
    size(cols, rows)
    ctl = 3
    try: os.fstat(3)
    except OSError: ctl = None
    watch, buf = [fd, 0] + ([ctl] if ctl is not None else []), b''
    while True:
        try: ready, _, _ = select.select(watch, [], [])
        except InterruptedError: continue
        if fd in ready:
            try: data = os.read(fd, 65536)
            except OSError as e:
                if e.errno == errno.EIO: break   # the command closed the terminal
                raise
            if not data: break
            os.write(1, data)
        if 0 in ready:
            data = os.read(0, 65536)
            if not data: break
            while data:
                n = os.write(fd, data); data = data[n:]
        if ctl is not None and ctl in ready:
            data = os.read(ctl, 4096)
            if not data: watch.remove(ctl); ctl = None; continue
            buf += data
            while b'\n' in buf:
                line, buf = buf.split(b'\n', 1)
                try: c, r = map(int, line.split()); size(c, r)
                except ValueError: pass
    try: os.kill(pid, signal.SIGHUP)
    except ProcessLookupError: pass
    _, status = os.waitpid(pid, 0)
    sys.exit(os.waitstatus_to_exitcode(status) & 0xff if hasattr(os, 'waitstatus_to_exitcode') else 0)

main()
