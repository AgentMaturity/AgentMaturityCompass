"""
AMC Bridge Client — Agent Maturity Compass

Part of amc-sdk. Connect existing Python applications to AMC Bridge.
Use amc_sdk.AmcAgent to drive a native agent.

Usage:
    from amc_client import AMCClient
    client = AMCClient(bridge_url="http://localhost:3212", token="your-token")
"""

from amc_sdk import __version__ as __version__

from .client import (
    AMCBridgeResponse,
    AMCClient,
    AMCClientConfig,
    create_amc_client,
    hash_value,
    redact_text,
)

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .middleware import AMCFastAPIMiddleware, AMCFlaskMiddleware, AMCLangChainCallback


def __getattr__(name: str):
    # Keep optional frameworks outside the client import path.
    if name in {"AMCFastAPIMiddleware", "AMCFlaskMiddleware", "AMCLangChainCallback"}:
        from . import middleware

        return getattr(middleware, name)
    raise AttributeError(name)

__all__ = [
    # Client
    "AMCBridgeResponse",
    "AMCClient",
    "AMCClientConfig",
    "create_amc_client",
    "hash_value",
    "redact_text",
    # Middleware
    "AMCFastAPIMiddleware",
    "AMCFlaskMiddleware",
    "AMCLangChainCallback",
]
