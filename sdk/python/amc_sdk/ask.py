"""``ask()``: one question from a program, answered by ``amc ask`` with the same rules and the same signed record.

    from amc_sdk import ask

    print(ask("Why did this fail?", ai="ollama/llama3.2", files=["error.log"]).answer)
"""
from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Optional

from .client import AmcProtocolError, AmcRefusedError, _launch_command, _timeout_seconds
from .execution import run_cli

#: The end codes with an answer: whole, cut at a limit, and whole with a step that was refused.
_ANSWERED = (0, 4, 6)


@dataclass(frozen=True)
class Answer:
    #: The words of the AI. With a shape, the object as JSON.
    answer: str
    #: With a shape: the object, which AMC checked against it.
    value: Optional[dict[str, Any]]
    ai: Optional[str]
    #: The signed record of this answer, for ``amc agent-loop verify``.
    record: Optional[str]
    ended: Optional[str]
    #: Why the answer is not whole, in one sentence. None when it is.
    problem: Optional[str]
    usage: Any


def _flags(pairs: list[tuple[str, Any]]) -> list[str]:
    for flag, value in pairs:
        if value is not None and (not isinstance(value, str) or not value.strip() or "\0" in value):
            raise ValueError(f"give {flag[2:]} as text")
    return [f"{flag}={value}" for flag, value in pairs if value is not None]  # A value can never be read as another option.


def ask(question: str, *, workspace: str = ".", ai: Optional[str] = None, shape: Optional[str | dict[str, Any]] = None,
        files: Optional[list[str]] = None, images: Optional[list[str]] = None, tools: Optional[Literal["none", "read"]] = None,
        stop: Optional[list[str]] = None, continue_from: Optional[str] = None, base_url: Optional[str] = None,
        credential: Optional[str] = None, timeout: float = 600.0, amc_bin: Optional[str | list[str]] = None,
        env: Optional[dict[str, str]] = None) -> Answer:
    """Ask one question and get the answer. Raises ``AmcRefusedError`` with AMC's own sentence when there is none.

    ``shape`` is a JSON schema that describes an object, or the name of a file with one. ``continue_from`` is a record
    whose words the AI gets as well. ``credential`` is the name of a key, never the key. ``tools="read"`` lets the AI
    read the files of the folder; a program cannot say yes, so nothing is changed.
    """
    if not isinstance(question, str) or not question.strip() or "\0" in question:
        raise ValueError("give the question as text")
    if tools not in (None, "none", "read"):
        raise ValueError("choose none or read for tools; a program cannot say yes")
    limit, command = _timeout_seconds(timeout), _launch_command(amc_bin)
    with tempfile.TemporaryDirectory(prefix="amc-shape-") as own:
        if isinstance(shape, dict):
            file = Path(own, "shape.json")
            file.write_text(json.dumps(shape), encoding="utf-8")
            shape = str(file)
        flags = _flags([("--ai", ai), ("--shape", shape), *(("--file", one) for one in files or []), *(("--image", one) for one in images or []),
                        ("--tools", tools), *(("--stop", one) for one in stop or []), ("--from", continue_from),
                        ("--base-url", base_url), ("--credential", credential)])
        run = run_cli(command, ["ask", "--json", *flags, "--", "-"], cwd=os.path.realpath(workspace),
                      env={**os.environ, **(env or {})}, timeout=limit, text=question)
    try:
        said = json.loads(run.stdout)
    except ValueError:
        said = None
    if not isinstance(said, dict):
        raise AmcProtocolError("AMC ended without an answer")
    lines = run.stderr.strip().splitlines()
    problem = lines[-1].strip() if lines and run.returncode != 0 else None
    answer = said.get("answer")
    if "refusal" in said or run.returncode not in _ANSWERED or not isinstance(answer, (str, dict)):
        raise AmcRefusedError(run.returncode, str(said.get("refusal") or problem or "AMC ended without an answer"), {"record": said.get("record")})
    return Answer(answer if isinstance(answer, str) else json.dumps(answer, ensure_ascii=False), answer if isinstance(answer, dict) else None,
                  said.get("ai"), said.get("record"), said.get("ended"), problem, said.get("usage"))
