"""`ask()` and `watch_approvals()` against small programs in the place of AMC. The TypeScript tests hold the words of the real command."""
from __future__ import annotations

import json
import sys
import threading

import pytest

from amc_sdk import AmcProtocolError, AmcRefusedError, ask, watch_approvals

CLI = r'''
import json, os, sys
from pathlib import Path
reply = json.loads(Path(sys.argv[1]).read_text())
question = "" if reply.get("deaf") else sys.stdin.read()
shape = next((a[8:] for a in sys.argv if a.startswith("--shape=")), None)
Path(sys.argv[1] + ".asked").write_text(json.dumps({"args": sys.argv[2:], "question": len(question) if len(question) > 99 else question,
    "shape": json.loads(Path(shape).read_text()) if shape else None, "cwd": os.getcwd()}))
print(reply.get("says", ""), file=sys.stderr)
print(reply["out"] if isinstance(reply["out"], str) else json.dumps(reply["out"], ensure_ascii=False))
sys.exit(reply.get("code", 0))
'''
SAID = {"answer": "Grüße", "ended": "completed", "record": "r-1", "ai": "ollama/small", "usage": {"inputTokens": 5}}


@pytest.fixture
def amc(tmp_path):
    cli, reply = tmp_path / "cli.py", tmp_path / "reply.json"
    cli.write_text(CLI)

    def answer(out, **more):
        reply.write_text(json.dumps({"out": out, **more}))
        return {"workspace": str(tmp_path), "amc_bin": [sys.executable, str(cli), str(reply)]}
    answer.asked = lambda: json.loads((tmp_path / "reply.json.asked").read_text())
    return answer


def test_a_question_gets_its_answer_and_its_record(amc):
    got = ask("What?\n--json", **amc(SAID), ai="ollama/small", files=["a.txt", "b.txt"], stop=["max-steps:2"])
    assert (got.answer, got.value, got.record, got.problem, got.usage) == ("Grüße", None, "r-1", None, {"inputTokens": 5})
    assert amc.asked()["question"] == "What?\n--json"
    assert amc.asked()["args"] == ["ask", "--json", "--ai=ollama/small", "--file=a.txt", "--file=b.txt", "--stop=max-steps:2", "--", "-"]


def test_a_shape_gives_an_object(amc):
    shape = {"type": "object", "properties": {"total": {"type": "number"}}}
    got = ask("How much?", **amc({**SAID, "answer": {"total": 3}}), shape=shape)
    assert (got.value, json.loads(got.answer), amc.asked()["shape"]) == ({"total": 3}, {"total": 3}, shape)


def test_a_limit_gives_what_there_is_and_says_why(amc):
    got = ask("Tell me all", **amc({**SAID, "ended": "max-tokens"}, code=4, says="note\nThe answer reached a limit and stops there."))
    assert (got.ended, got.problem) == ("max-tokens", "The answer reached a limit and stops there.")


def test_no_answer_raises_with_the_sentence_of_amc(amc):
    with pytest.raises(AmcRefusedError, match="AMC does not know which AI to ask") as refused:
        ask("What?", **amc({"answer": None, "record": None, "refusal": "AMC does not know which AI to ask."}, code=1))
    assert refused.value.data == {"record": None}
    with pytest.raises(AmcRefusedError, match="The AI took too long") as refused:
        ask("What?", **amc({**SAID, "answer": ""}, code=1, says="The AI did not finish this answer. The AI took too long."))
    assert refused.value.data == {"record": "r-1"}
    with pytest.raises(AmcProtocolError, match="without an answer"):
        ask("What?", **amc("words", code=0))


def test_five_megabytes_go_through_and_a_program_that_stops_reading_is_heard(amc):
    assert ask("x" * 5_000_000, **amc(SAID)).answer == "Grüße"
    assert amc.asked()["question"] == 5_000_000
    with pytest.raises(AmcRefusedError, match="too long"):
        ask("x" * 5_000_000, **amc({"answer": None, "refusal": "This is too long."}, code=1, deaf=True))


@pytest.mark.parametrize("bad", [{"question": " "}, {"tools": "ask"}, {"ai": ""}, {"files": ["\0"]}, {"timeout": 0}])
def test_a_wrong_call_starts_nothing(amc, bad):
    options = {"question": "What?", **amc(SAID), **bad}
    with pytest.raises(ValueError):
        ask(options.pop("question"), **options)
    with pytest.raises(FileNotFoundError):
        amc.asked()


RUNTIME = r'''
import json, sys, time
from pathlib import Path
mode, log = sys.argv[1], Path(sys.argv[2])
if sys.argv[3] == "approvals":
    with log.open("a") as file: file.write(json.dumps(sys.argv[4:]) + "\n")
    if sys.argv[4] == "list":
        print("words" if mode == "broken" else json.dumps({"requests": [] if mode == "answered" else [{"approvalRequestId": "apr_1", "requestDigestSha256": "d", "actionClass": "WRITE_LOW", "riskTier": "low"}]}))
    sys.exit(0)
def send(**value): print(json.dumps({"jsonrpc": "2.0", **value}), flush=True)
def sign(wait): send(method="_amc/session/person_wait", params={"sessionId": "s-1", "wait": wait})
for line in sys.stdin:
    request = json.loads(line)
    if request["method"] == "initialize":
        asked = request["params"]["clientCapabilities"]["_meta"]["dev.agentmaturity.amc"]["personWaits"]
        assert asked == {"format": "amc-person-wait-v1", "heartbeatMs": 15000}
        send(id=request["id"], result={"protocolVersion": 1, "agentInfo": {"version": "1.2.0"}, "agentCapabilities": {"_meta": {"dev.agentmaturity.amc": {
            "executionApi": 1, **({} if mode == "old" else {"personWaits": "amc-person-wait-v1"})}}}})
    elif request["method"] == "session/new": send(id=request["id"], result={"sessionId": "s-1"})
    elif request["method"] == "session/prompt":
        for _ in range(3): sign({"kind": "approval", "approvalRequestId": "apr_1", "expiresTs": 1900000000000})
        sign({"kind": "approval"}); sign(None)
        time.sleep(1.5)
        send(id=request["id"], result={"stopReason": "end_turn"})
'''


@pytest.fixture
def runtime(tmp_path):
    program, log = tmp_path / "runtime.py", tmp_path / "log"
    program.write_text(RUNTIME)
    options = lambda mode: {"workspace": str(tmp_path), "amc_bin": [sys.executable, str(program), mode, str(log)], "timeout": 20}
    options.calls = lambda: [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    return options


@pytest.mark.parametrize("mode", ["normal", "broken"])
def test_the_function_is_called_once_for_a_question_that_waits(runtime, mode):
    heard, came = [], threading.Event()
    with watch_approvals(lambda question: (heard.append(question), came.set(), True), **runtime(mode)) as agent:
        agent.new_session().prompt("Tidy up")
        assert came.wait(5)
    assert [(one.session_id, one.approval_request_id, one.expires_at.year) for one in heard] == [("s-1", "apr_1", 2030)]
    assert (heard[0].step and heard[0].step.action_class) == ("WRITE_LOW" if mode == "normal" else None)
    assert [call[0] for call in runtime.calls()] == ["list"]  # What the function gave back said yes to nothing.


def test_an_answered_question_and_an_old_runtime_call_nobody(runtime):
    heard = []
    with watch_approvals(heard.append, **runtime("answered")) as agent:
        agent.new_session().prompt("Tidy up")
    assert heard == []
    with pytest.raises(AmcRefusedError, match="install a newer one"):
        watch_approvals(heard.append, **runtime("old"))
    with pytest.raises(TypeError):
        watch_approvals(None, **runtime("normal"))


def test_a_no_carries_the_name_the_role_and_the_reason(runtime):
    who = {"username": "ana", "roles": ["APPROVER"]}
    with watch_approvals(print, **runtime("normal")) as agent:
        agent.deny("apr_1", reason="Not today", **who)
        for bad in ({"reason": " "}, {"username": ""}, {"roles": []}):
            with pytest.raises(ValueError):
                agent.deny("apr_1", **{"reason": "Not today", **who, **bad})
        with pytest.raises(ValueError):
            agent.approve("apr_1", reason="Yes", mode="", **who)
    assert runtime.calls() == [["deny", "apr_1", "--agent=default", "--reason=Not today", "--username=ana", "--roles=APPROVER"]]
