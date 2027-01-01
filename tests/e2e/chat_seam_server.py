"""The app of connect_real_server.py for tests/e2e/test_chat_seam_real.py: consens' own
agent answers here too, over the shipped client and a provider on this computer, with
words of the question deciding how, as tests/connect/fake_driver.mjs does for the plans
of a computer. Never imported by production; the E2E profile rejects live projects.

    reel   a paragraph every 150 ms, 40 of them
    slow   a word every 200 ms, 60 words      busy   the provider fails
    hush   the same words at once, then nothing more      mute   no answer at all
    recall says which messages it was told of
    linger takes a second and a half to save its end, stuck ten

The words are long: the agent holds the first of an answer back until it can
tell them from a line about a step.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
import threading
import time

from tests.e2e.connect_real_server import app  # noqa: F401 - uvicorn serves it
from app.api.routers import agent
from app.services.agent_runs import AgentRunStore
from app.services.llm import agent_client


def said(message):
    content = message.get("content") or ""
    return content if isinstance(content, str) else " ".join(part.get("text") or "" for part in content if isinstance(part, dict))


class Provider(BaseHTTPRequestHandler):
    """A closed connection ends it, as it does the real one."""

    def log_message(self, *_args):
        pass

    def event(self, delta, **more):
        self.wfile.write(f"data: {json.dumps({'id': 'gen-seam', 'choices': [{'index': 0, 'delta': delta, **more.pop('choice', {})}], **more})}\n\n".encode())
        self.wfile.flush()

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        asked = said([message for message in body["messages"] if message.get("role") == "user"][-1])
        if re.search(r"\bmute\b", asked):
            time.sleep(60)
            return
        self.send_response(400 if re.search(r"\bbusy\b", asked) else 200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        if re.search(r"\bbusy\b", asked):
            return
        slow, hush, reel = (re.search(rf"\b{word}\b", asked) for word in ("slow", "hush", "reel"))
        told = [said(message).strip().splitlines()[-1][:80] for message in body["messages"] if message.get("role") == "user" and said(message).strip()][:-1]
        parts = ([f"Told: {' / '.join(told)}. "] if re.search(r"\brecall\b", asked) else []) + ["Hello"] + ([f" consens-{i:03}-and-on" for i in range(60)] if slow or hush else []) + ([f"\n\nPart-{i:03} " + "says something worth the time it takes to read. " * 5 for i in range(40)] if reel else []) + [" from consens."]
        try:
            for index, part in enumerate(parts):
                self.event({"content": part})
                if hush and index == 40:
                    while True:
                        time.sleep(1)
                        self.wfile.write(b": still here\n\n")
                        self.wfile.flush()
                if slow or reel:
                    time.sleep(0.2 if slow else 0.15)
            self.event({}, choice={"finish_reason": "stop"}, usage={"prompt_tokens": 100, "completion_tokens": 50, "cost": 0.0001725})
            self.wfile.write(b"data: [DONE]\n\n")
        except OSError:
            pass


provider = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
provider.daemon_threads = True
threading.Thread(target=provider.serve_forever, daemon=True).start()


def finish_run(self, uid, chat_id, turn_id, **more):
    asked = self.get_turn(uid, chat_id, turn_id)["question"]
    time.sleep(10 if "stuck" in asked else 1.5 if "linger" in asked else 0)
    return finished(self, uid, chat_id, turn_id, **more)


finished, AgentRunStore.finish_run = AgentRunStore.finish_run, finish_run

# Only the provider is replaced; everything the agent does around it is shipped.
agent_client.OPENROUTER_CHAT_COMPLETIONS_URL = f"http://127.0.0.1:{provider.server_address[1]}/"
agent.mock_llm_enabled = lambda: False
