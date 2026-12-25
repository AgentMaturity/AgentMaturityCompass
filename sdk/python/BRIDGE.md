# Connect a Python app to AMC Bridge

Use this guide if your app already calls models or you want a record of what the app says happened. For an agent that runs inside AMC, see [Run an agent from Python](README.md). One installation includes both clients. The separate `amc-bridge-client` package is deprecated. Use a fresh environment to avoid overlapping imports.

## Install once

With Python 3.10 or later in a virtual environment, open the folder containing this file and run the following commands. If you have the compatible AMC CLI only, use `amc python-sdk --out ./amc-python` to create that folder first. The folder must be new.

```sh
python -m pip install .
python -I -c "from amc_client import AMCClient; from amc_sdk import AmcAgent"
```

## Choose the minimum permission

Set `AMC_BRIDGE_URL` to your own AMC Bridge address. The default is `http://localhost:3212`. Use HTTPS with a trusted certificate outside this computer. The client refuses redirects and unverified TLS.

Supply a short-lived AMC lease through `AMC_TOKEN` using your service's secret manager. Keep provider keys on the server. Use a separate lease for each purpose. Send a workspace ID in `AMC_WORKSPACE_ID` only if your operator requires it.

| Goal | Permission | What the record establishes |
| --- | --- | --- |
| Record application metadata | `bridge:report` | The holder submitted a statement to AMC. It remains self-reported even after signing. |
| Make an approved model request | `gateway:inference` scoped to the exact route and model | The Bridge can record the request and response. Check a receipt against a separately trusted monitor key and compare the response digest. |

For the model call below, approve the gateway path `/openai/v1/chat/completions` and a single model ID. The SDK adds the `/bridge` prefix. The other chat routes are `/local/v1/chat/completions`, `/anthropic/v1/messages` and `/gemini/v1beta/models/{model}:generateContent`. Use the exact Gemini model name in the path. A method being present in the SDK does not grant access. The narrower `gateway:text` permission is for a direct gateway request using a reviewed destination.

On a workspace host include the workspace, for example `https://amc.example.org/w/alpha`. The host checks the permission before proxying. Studio checks the reporting lease or the exact model again. Model calls require an available gateway.

## Record one event

This example uses the reporting lease. It makes no model call. Keep personal data, raw prompts, URLs, tool arguments, keys and exception details out of reports.

```python
from uuid import uuid4
from amc_client import AMCClient

client = AMCClient.from_env()
receipt = client.report_evidence(str(uuid4()), "review_finished", {"items": 2}, complete=True)
if not receipt.ok or not receipt.body.get("received"):
    raise RuntimeError(f"AMC did not confirm delivery (HTTP {receipt.status})")
print(receipt.body["sessionId"], receipt.body["eventId"])
```

`report_evidence` posts to `/bridge/evidence`. To group events, reuse a fresh session ID and the same lease. Set `complete=True` only on the last event. A closed session refuses further writes. `report_telemetry` uses `/bridge/telemetry` for `agent_process_started`, `agent_stdout`, `agent_stderr` and `agent_process_exited`. Reserve the exit event for a process that really exited. Before sending report data, the client masks recognized tokens and private-key blocks in nested strings. It refuses reports whose field names would collide after filtering. The filters cannot guarantee removal of all sensitive content. Model prompts still go to the configured model, so keep private inputs out of examples.

## Send a model request

Use your inference lease for this example. Set `AMC_OPENAI_MODEL` to the approved model. A real request may incur charges.

```python
import os
from amc_client import AMCClient

reply = AMCClient.from_env().openai_chat({
    "model": os.environ["AMC_OPENAI_MODEL"],
    "messages": [{"role": "user", "content": "Suggest a short title for a fictional note."}],
})
if not reply.ok:
    raise RuntimeError(f"Request failed (HTTP {reply.status})")
print(reply.request_id, reply.correlation_id, reply.body_sha256)
```

The digest covers the exact bytes received, including whitespace. `reply.receipt` holds the monitor's receipt when provided. A successful call alone proves neither a correct answer nor compliance. Avoid logging the body or the lease.

## Speech, images and embeddings

These calls are off by default. Each needs an explicit entry in the signed prompt policy and a fresh `gateway:inference` lease for exactly one path and model. Send these requests to the Bridge in the same Studio process as the gateway. The gateway refuses direct requests with this grant. Keep chat, application reports and each additional operation on separate leases. The workspace still checks the data policy before sending a request to a provider.

| Task | Python method | Operation in the signed policy | Path to grant |
| --- | --- | --- | --- |
| Read text aloud | `openai_audio_speech` | `audio` | `/openai/v1/audio/speech` |
| Create one image | `openai_images` | `images` | `/openai/v1/images/generations` |
| Get vectors for text | `openai_embeddings` | `embeddings` | `/openai/v1/embeddings` |

Use small, non-streaming JSON requests. Send text and a voice ID for speech, a text prompt for one image, or a string or list of strings for embeddings. Keep requests within 512 KiB. The speech client returns audio as `bytes` and keeps JSON errors readable. Compare `hashlib.sha256(reply.body).hexdigest()` with the verified receipt on a successful audio call.

These operations do not take a chat system message. AMC records a successful response as `output_validation == "unchecked"`. Required text output validation blocks the request before the provider call. Review the actual output and its intended use separately.

## Optional application adapters

Install just the extra you need with `python -m pip install '.[fastapi]'`, `'.[flask]'` or `'.[langchain]'`. Supply a reporting lease. Each adapter reports only metadata. Web requests include a generated correlation ID, method, status, interruption flag and elapsed time. LangChain events carry counts and an optional run ID. These callbacks observe the app. Route the model call through the Bridge separately to enforce a model policy.

```python
from amc_middleware import AMCFastAPIMiddleware, AMCFlaskMiddleware, AMCLangChainCallback

# Use the line that matches your existing app.
fastapi_app.add_middleware(AMCFastAPIMiddleware)
flask_reports = AMCFlaskMiddleware(flask_app)
callback = AMCLangChainCallback()
```

By default, each event has its own sealed reporting session. To group events, supply a nonempty `session_id` of up to 160 characters when constructing the adapter and call `finish()` after the last event. Check the returned status and acknowledgement. In FastAPI, keep a reference to the wrapper if you plan to call `finish()`. The adapters warn on delivery failure and let the application continue. Use explicit acknowledgement checks in any flow that must stop when recording fails. Flask reports when a response is prepared. FastAPI reports after the app returns and flags interruptions. The default timeout for adapter reporting is three seconds.
