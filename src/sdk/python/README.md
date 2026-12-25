# The Python SDK moved

The separate `amc-bridge-client` distribution is deprecated. The Python SDK now includes the Bridge client. Start in a fresh Python 3.10 or later virtual environment so the old and new installations cannot overwrite one another. From the root of this checkout, run `python -m pip install ./sdk/python`.

Keep your existing `amc_client` and `amc_middleware` imports. To run an agent, import `AmcAgent` from `amc_sdk`.

See the [Python SDK](../../../sdk/python/README.md) and [Bridge integration guide](../../../sdk/python/BRIDGE.md).
