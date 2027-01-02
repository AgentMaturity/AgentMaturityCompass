"""Run the installed entry with a real terminal. Never echo the private addresses to the test runner."""
from pathlib import Path
import json
import fcntl, struct, termios
import os, pty, re, select, socket, subprocess, sys, time

sockets = []
for name in ("STUDIO", "GATEWAY", "PROXY", "DASHBOARD", "METRICS", "TOOLHUB"):
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    sockets.append(listener)
    os.environ["AMC_" + name + "_PORT"] = str(listener.getsockname()[1])
for listener in sockets:
    listener.close()

def run(*args, answer=b"y", code=0):
    fd, tty = pty.openpty()
    fcntl.ioctl(tty, termios.TIOCSWINSZ, struct.pack("HHHH", 60, 60 if os.environ.get("FIRST_UP") else 80, 0, 0))
    accepted = declined = skipped = False
    child = subprocess.Popen(sys.argv[1:] + list(args), stdin=tty, stdout=tty, stderr=tty, cwd=os.environ.get("CHECK_FIRST_CHAT", os.environ.get("CHECK_ENDED_IN", os.environ["HOME"])))
    os.close(tty)
    data, deadline = b"", time.monotonic() + 100
    try:
        while time.monotonic() < deadline:
            if not select.select([fd], [], [], 0.2)[0]:
                if child.poll() is not None:
                    break
                continue
            try:
                part = os.read(fd, 65536)
            except OSError:
                break
            if not part:
                break
            data += part
            if "CHECK_ENDED_IN" in os.environ:
                assert b"passphrase" not in data.lower(), "asked for a passphrase after confirmation ended"
            if args[:1] == ("chat",) and b"you> " in data and not accepted:
                accepted = True
                os.write(fd, b"/exit\r")
            if args == ("account",) and not accepted and b"AMC signs your account with" in data:
                accepted = True
                os.write(fd, answer + b"\r")
            if not skipped and b"empty to continue without" in data:
                assert answer != b"n", "declining account setup must not ask for a passphrase"
                skipped = True
                os.write(fd, b"\r")
            if not declined and b"Type yes to confirm this key" in data:
                declined = True
                os.write(fd, b"\r")
        assert child.wait(timeout=2) == code, "command failed"
        return data
    finally:
        if child.poll() is None:
            child.terminate()
        os.close(fd)

if "CHECK_FIRST_CHAT" in os.environ:
    for expected in (1, 0):
        output = run("chat", "--provider", "stub", "--tools", "none")
        assert b"you> " in output
        assert output.count(b"AMC makes this folder ready.") == expected
    sys.exit(0)

if "CHECK_ENDED_IN" in os.environ:
    workspace = Path(os.environ["CHECK_ENDED_IN"])
    record = workspace / ".amc"
    def snapshot():
        return {str(p): p.read_bytes() for p in record.rglob("*") if p.is_file() and not p.name.endswith("-shm")}
    before = snapshot()
    for args in [(), ("chat",), ("ask", "Hello"), ("review", "--diff", "sample.diff"), ("up", "--no-open"), ("init",)]:
        output = b" ".join(run(*args, code=1).split())
        assert output.count(os.environ["ENDED_WORDS"].encode()) == 1, args
        assert snapshot() == before, args
    sys.exit(0)

original_pass_dates = None
try:
    first_up = os.environ.get("FIRST_UP") == "1"
    if not first_up:
        os.environ["AMC_OPEN_CHAT"] = "1"
    started = run("up")
    os.environ.pop("AMC_OPEN_CHAT", None)
    if first_up:
        assert b"Measure now: amc run --score-only" in started
        assert b"AMC Full Assessment" not in started and b"Vault passphrase:" not in started
    assert started.count(b"AMC starts on this computer.") == 1
    assert b"Folder: ~/AMC" in started and (first_up or b"remote session" in started) and b"amc down" in started
    link = re.compile(rb"/console/chat#start=([a-zA-Z0-9_-]{32})")
    first = link.search(started)
    assert first and b"setup code" not in started
    if first_up:
        meta = Path.home() / "AMC/.amc/studio/admin.token.meta.json"
        original_pass_dates = meta.read_text()
        issued = int(time.time() * 1000) - 7_200_000
        meta.write_text(json.dumps({**json.loads(original_pass_dates), "issuedTs": issued, "expiresTs": issued + 3_600_000}))
    repeated = run("up")
    assert b"AMC starts on this computer." not in repeated
    assert repeated.count(b"AMC is already running in this folder.") == 1
    assert b"Measure now: amc run --score-only" in repeated
    assert b"AMC Full Assessment" not in repeated
    assert b"AMC has not measured this agent yet." in repeated and b"Nothing waits for your yes." in repeated
    port = os.environ["AMC_STUDIO_PORT"].encode()
    assert b"ssh -L " + port + b":127.0.0.1:" + port in repeated
    assert b"Then open the link above there." in repeated
    assert b"Is port " + port + b" in use" in repeated
    assert len(repeated.strip().splitlines()) <= 9
    again = link.search(repeated)
    assert again and again[1] != first[1]
    assert b"you> " in run("chat", "--provider", "stub", "--tools", "none")
    assert b"Type amc account again. Then answer y" in run("account", answer=b"n", code=1)
    owner = re.search(rb"/console/login#owner=([a-zA-Z0-9_-]{32})", run("account"))
    assert owner
    for path in (Path.home() / "AMC/.amc/studio/logs").rglob("*"):
        if path.is_file():
            output = path.read_bytes()
            assert all(secret not in output for secret in (first[1], again[1], owner[1]))
finally:
    if original_pass_dates is not None:
        meta.write_text(original_pass_dates)
    stopped = run("down")
    if b"Could not read the command line" in stopped:
        print("pid inspection refused")
    else:
        assert b"AMC closes now. To open it again, type: amc up" in stopped
