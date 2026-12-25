"""Retrieve fictional notes locally and send one question with context via AMC."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frameworks"))
import httpx
from amc_gateway import PROMPT, gateway, show_reply
from llama_index.core import Document, SummaryIndex
from llama_index.llms.openai import OpenAI


def main() -> None:
    model, settings = gateway()
    base = settings.pop("base_url")
    notes = [Document(text="Box A was checked on May 4."), Document(text="Box B has no date.")]
    index = SummaryIndex.from_documents(notes)
    # A summary index can retrieve these two short notes without remote embeddings.
    rows = index.as_retriever().retrieve(PROMPT)
    context = "\n".join(row.node.get_content() for row in rows)
    with httpx.Client(follow_redirects=False, trust_env=False) as transport:
        llm = OpenAI(model=model, api_base=base, http_client=transport, **settings)
        show_reply(llm.complete(context + "\n" + PROMPT).text)


if __name__ == "__main__":
    main()
