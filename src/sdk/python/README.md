# AMC Bridge client for Python

Use this client when an existing Python app needs to send model requests through a running AMC Bridge. For a new agent, use Studio or the main Python SDK in `sdk/python` in the AMC repository.

Older guides called this client the Python SDK. That name is deprecated for the Bridge client. The `amc_client` and `amc_middleware` imports still work. The main SDK uses `amc_sdk`.

## Install the copy that came with AMC

If you already have this folder, open a terminal in it. Otherwise run `amc python-sdk --out ./amc-bridge-client` and open the new folder. Choose a new name if the folder already exists.

Use a Python virtual environment. Run these commands from the folder containing this file and `pyproject.toml`.

```sh
python -m pip install .
python -I -c "from amc_client import AMCClient"
```

To check the installed copy, run `python -m pip install pytest` and `python -I -m pytest test_amc_client.py -q`. The tests use sample data. The [pip guide](https://pip.pypa.io/en/stable/topics/local-project-installs/) explains local installs.

## Connect

Start AMC Studio. Choose the agent, provider and model. Give the app a short-lived AMC lease for the exact route and model. Store the lease in `AMC_TOKEN` in your app’s environment. Keep provider keys in AMC. Set `AMC_BRIDGE_URL` if the Bridge runs elsewhere. The default is `http://localhost:3212`. Set `AMC_WORKSPACE_ID` when your host requires one.

This example uses a configured local model. Set `AMC_LOCAL_MODEL` to its name. It sends one message to that model.

```python
import os
from amc_client import AMCClient

client = AMCClient.from_env()
response = client.local_chat({
    "model": os.environ["AMC_LOCAL_MODEL"],
    "messages": [{"role": "user", "content": "Suggest a title for a sample note."}],
})
print(response.status, response.request_id, response.correlation_id)
if not response.ok:
    raise RuntimeError("AMC could not complete this request.")
```

The client also exposes `openai_chat`, `openai_responses`, `anthropic_messages`, `gemini_generate_content`, `openrouter_chat` and `xai_chat`. Calling an external service may incur charges. Use fictional data until you have checked where your requests go.

## Optional adapters

Install only the adapters you plan to use. The following example adds FastAPI support.

```sh
python -m pip install ".[fastapi]"
```

```python
from fastapi import FastAPI
from amc_client import AMCFastAPIMiddleware

app = FastAPI()
app.add_middleware(AMCFastAPIMiddleware)
```

Use the `flask` extra with `AMCFlaskMiddleware` or the `langchain` extra with `AMCLangChainCallback`. Review the telemetry fields before connecting a real app. An adapter can continue when telemetry fails. A successful application response alone cannot prove the Bridge recorded an event.

## License

[MIT](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/LICENSE)
