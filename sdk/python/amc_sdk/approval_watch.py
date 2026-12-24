"""A program that lets an agent work is called when a step waits for the yes of a person.

    from amc_sdk import watch_approvals

    with watch_approvals(show_to_a_person, workspace=".", provider="anthropic", model="…", tools="workspace") as agent:
        agent.new_session().prompt("Tidy up the notes", timeout=900)

The function only tells: what it returns counts for nothing. A person answers, with a name, a role and a reason, through
``agent.approve`` or ``agent.deny``.
"""
from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from .client import AmcAgent, AmcError, AmcRefusedError
from .execution import PendingApproval

_FORMAT, _METHOD = "amc-person-wait-v1", "_amc/session/person_wait"


@dataclass(frozen=True)
class WaitingQuestion:
    session_id: str
    approval_request_id: str
    #: When the question ends by itself, and the step is refused.
    expires_at: datetime
    #: The kind of the step and its risk, never the tool or its files: the page Approvals and `amc approvals show` have those.
    #: None when AMC could not read its list of open questions.
    step: Optional[PendingApproval]


class _WatchedAgent(AmcAgent):
    _ASKS_FOR = {"personWaits": {"format": _FORMAT, "heartbeatMs": 15_000}}

    def __init__(self, on_question: Callable[[WaitingQuestion], Any], **options: Any) -> None:
        if not callable(on_question):
            raise TypeError("give a function that shows the question to a person")
        self._on_question, self._told = on_question, set[str]()
        super().__init__(**options)
        if self._extension().get("personWaits") != _FORMAT:
            self.close()
            raise AmcRefusedError(-32601, "this AMC does not say when it waits for a person; install a newer one")

    def _route(self, message: Any) -> None:
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or message.get("method") != _METHOD or "id" in message:
            super()._route(message)
            return
        params = message.get("params")
        wait, session_id = (params.get("wait"), params.get("sessionId")) if isinstance(params, dict) else (None, None)
        if not isinstance(wait, dict) or wait.get("kind") != "approval" or not isinstance(session_id, str) or session_id not in self._sessions:
            return
        request_id, expires = wait.get("approvalRequestId"), wait.get("expiresTs")
        # The runtime repeats the sign while it waits, and each look at the list starts a whole amc.
        if not isinstance(request_id, str) or not 0 < len(request_id) <= 256 or type(expires) is not int or not 0 < expires < 10**14 or request_id in self._told:
            return
        self._told.add(request_id)
        question = (session_id, request_id, datetime.fromtimestamp(expires / 1000, timezone.utc))
        # Beside the reader, so a slow function does not hold up the agent. An error in it is printed as in any thread.
        threading.Thread(target=self._tell, args=question, daemon=True).start()

    def _tell(self, session_id: str, request_id: str, expires_at: datetime) -> None:
        step: Optional[PendingApproval] = None
        try:
            step = next((one for one in self.pending_approvals() if one.approval_request_id == request_id), None)
            if step is None:
                return  # Somebody has answered already.
        except AmcError:
            pass  # The question waits all the same, so the program hears of it.
        if not self._close_started and self._fatal is None:
            self._on_question(WaitingQuestion(session_id, request_id, expires_at, step))


def watch_approvals(on_question: Callable[[WaitingQuestion], Any], **options: Any) -> AmcAgent:
    """Start an agent (the options of ``AmcAgent``) and call ``on_question`` once for each question that it waits on."""
    return _WatchedAgent(on_question, **options)
