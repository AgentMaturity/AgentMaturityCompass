"""Drive a governed AMC agent from Python, and prove afterwards that it ran.

    from amc_sdk import AmcAgent, export_proof

    with AmcAgent(workspace=".", provider="stub") as agent:
        session = agent.new_session()
        result = session.prompt("summarise the changelog")
        print(result.stop_reason, result.text)

    proof = export_proof(session.session_id, "run.amcproof.json")

No dependencies: the transport is `subprocess` + `json` + `threading`.

Read `RunResult`'s notes before treating `stop_reason == "end_turn"` as success.
Three different AMC turn endings arrive under that name, one of which is a
governance veto.
"""

from .approval_watch import WaitingQuestion, watch_approvals
from .ask import Answer, ask
from .client import (
    AmcAgent,
    AmcError,
    AmcProtocolError,
    AmcRefusedError,
    AmcStartupRefusedError,
    AmcTimeoutError,
    AmcResyncRequiredError,
    NativeImageInput,
    NativeInputPart,
    NATIVE_ORDERED_INPUT_FORMAT,
    NativeAudioInput,
    NativeAudioPart,
    NATIVE_AUDIO_INPUT_FORMAT,
    NativeValidationStatus,
    NativeValidationCheckStatus,
    NativeValidationCheckResult,
    NativeValidationResult,
    RunResult,
    Session,
    SessionUpdate,
    SessionEventPage,
    SessionPageUpdate,
    MCP_STATUS_FORMAT,
    Turn,
    ToolCall,
)
from .execution import (
    EXECUTION_API_VERSION,
    EXECUTION_PHASES,
    EXECUTION_VERBS,
    PHASE_STATES,
    ExecutionStatus,
    PendingApproval,
    VerificationReceipt,
)
from .proof import (
    AmcProofError,
    SessionProof,
    anchor_session,
    export_proof,
    verify_proof,
)

__version__ = "0.2.0"

__all__ = [
    "ask",
    "Answer",
    "watch_approvals",
    "WaitingQuestion",
    "AmcAgent",
    "Session",
    "SessionUpdate",
    "SessionEventPage",
    "SessionPageUpdate",
    "Turn",
    "RunResult",
    "NativeImageInput",
    "NativeInputPart",
    "NATIVE_ORDERED_INPUT_FORMAT",
    "NativeAudioInput",
    "NativeAudioPart",
    "NATIVE_AUDIO_INPUT_FORMAT",
    "MCP_STATUS_FORMAT",
    "NativeValidationStatus",
    "NativeValidationCheckStatus",
    "NativeValidationCheckResult",
    "NativeValidationResult",
    "ToolCall",
    "AmcError",
    "AmcProtocolError",
    "AmcRefusedError",
    "AmcStartupRefusedError",
    "AmcTimeoutError",
    "AmcResyncRequiredError",
    "SessionProof",
    "anchor_session",
    "export_proof",
    "verify_proof",
    "AmcProofError",
    "EXECUTION_API_VERSION",
    "EXECUTION_PHASES",
    "EXECUTION_VERBS",
    "PHASE_STATES",
    "ExecutionStatus",
    "PendingApproval",
    "VerificationReceipt",
]
