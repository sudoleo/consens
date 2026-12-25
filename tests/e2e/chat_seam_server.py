"""The app of connect_real_server.py for tests/e2e/test_chat_seam_real.py: consens' own
agent answers here too, with words of the question deciding how, as
tests/connect/fake_driver.mjs does for the plans of a computer. Never imported by
production; the E2E profile rejects live projects.

    slow   a word every 200 ms, 60 words      busy   the provider fails
    recall says which messages it was told of

The words are long: the agent holds the first of an answer back until it can
tell them from a line about a step.
"""
import re
import time

from tests.e2e.connect_real_server import app  # noqa: F401 - uvicorn serves it
from app.api.routers import agent
from app.services.llm.agent_client import AgentCompletion, measured_usage


def said(message):
    content = message.get("content") or ""
    return content if isinstance(content, str) else " ".join(part.get("text") or "" for part in content if isinstance(part, dict))


class Completion(AgentCompletion):
    def stream(self, *, model, messages, **_kwargs):
        self.usage = measured_usage({"prompt_tokens": 100, "completion_tokens": 50, "cost": "0.0001725"}, model)
        asked = said([message for message in messages if message.get("role") == "user"][-1])
        if re.search(r"\bbusy\b", asked):
            raise RuntimeError("The provider of the test is busy")
        told = [said(message).strip().splitlines()[-1][:80] for message in messages if message.get("role") == "user" and said(message).strip()][:-1]
        parts = ([f"Told: {' / '.join(told)}. "] if re.search(r"\brecall\b", asked) else []) + ["Hello"] + ([f" consens-{i:03}-and-on" for i in range(60)] if re.search(r"\bslow\b", asked) else []) + [" from consens."]
        for part in parts:
            self.text += part
            yield {"type": "delta", "text": part}
            if len(parts) > 3:
                time.sleep(0.2)
        self.finish_reason = "stop"


# Only the provider is replaced; everything the agent does around it is shipped.
agent.AgentCompletion = Completion
agent.mock_llm_enabled = lambda: False
