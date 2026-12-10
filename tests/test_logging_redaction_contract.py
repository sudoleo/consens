"""Source-level guardrails for content-free runtime exception logging."""

from __future__ import annotations

import ast
import json
import asyncio
import logging
from pathlib import Path
from types import SimpleNamespace

import main
from app.core.observability import safe_exception, safe_traceback
from app.services import mailer


PROJECT_ROOT = Path(__file__).resolve().parents[1]
APP_ROOT = PROJECT_ROOT / "app"
LOG_METHODS = {"debug", "info", "warning", "error", "critical", "exception", "log"}
LOG_OBJECTS = {"logging", "logger", "log"}


def _is_logging_call(node: ast.AST) -> bool:
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr in LOG_METHODS
        and isinstance(node.func.value, ast.Name)
        and node.func.value.id in LOG_OBJECTS
    )


# Die einzigen erlaubten Projektionen einer gefangenen Exception in ein Log:
# die Kategorie (safe_exception/type), die Herkunftsframes
# (safe_traceback) und die allowlist-basierte Provider-Diagnose
# (provider_diagnostic). Alles andere - str(exc), repr, exc_info, format_exc -
# transportiert die Message und damit potenziell Frage-, Modell- oder
# Provider-Text.
_SAFE_EXCEPTION_PROJECTIONS = {"safe_exception", "safe_traceback", "provider_diagnostic", "type"}


def _is_safe_exception_projection(node: ast.AST, exception_name: str) -> bool:
    if not isinstance(node, ast.Call) or len(node.args) != 1:
        return False
    if not isinstance(node.args[0], ast.Name) or node.args[0].id != exception_name:
        return False
    return (
        isinstance(node.func, ast.Name)
        and node.func.id in _SAFE_EXCEPTION_PROJECTIONS
    )


def _contains_unsafe_exception_reference(node: ast.AST, exception_name: str) -> bool:
    if _is_safe_exception_projection(node, exception_name):
        return False
    if isinstance(node, ast.Name) and node.id == exception_name:
        return True
    return any(
        _contains_unsafe_exception_reference(child, exception_name)
        for child in ast.iter_child_nodes(node)
    )


def test_runtime_never_emits_raw_exception_tracebacks_or_messages():
    violations = []
    runtime_paths = [PROJECT_ROOT / "main.py", *sorted(APP_ROOT.rglob("*.py"))]
    for path in runtime_paths:
        source = path.read_text(encoding="utf-8-sig")
        tree = ast.parse(source, filename=str(path))
        relative = path.relative_to(PROJECT_ROOT)

        for node in ast.walk(tree):
            if _is_logging_call(node):
                if node.func.attr == "exception":
                    violations.append(f"{relative}:{node.lineno}: logging.exception")
                for keyword in node.keywords:
                    if keyword.arg in {"exc_info", "stack_info"} and not (
                        isinstance(keyword.value, ast.Constant)
                        and keyword.value.value in {False, None}
                    ):
                        violations.append(
                            f"{relative}:{node.lineno}: {keyword.arg}=..."
                        )

            if not isinstance(node, ast.ExceptHandler) or not node.name:
                continue
            for child in ast.walk(node):
                if not _is_logging_call(child):
                    continue
                arguments = [*child.args, *(kw.value for kw in child.keywords)]
                if any(
                    _contains_unsafe_exception_reference(arg, node.name)
                    for arg in arguments
                ):
                    violations.append(
                        f"{relative}:{child.lineno}: raw caught exception {node.name}"
                    )

    assert violations == [], "\n".join(violations)


def test_global_exception_handler_logs_and_alerts_only_safe_categories(
    monkeypatch, caplog
):
    secret = "private.user@example.test token=server-secret"
    captured = []
    monkeypatch.setattr(
        main,
        "dispatch_critical_error_notification",
        lambda report: captured.append(report),
    )
    request = SimpleNamespace(
        method="GET",
        url=SimpleNamespace(path=f"/api/private/{secret}"),
        scope={"route": SimpleNamespace(path="/api/private/{item_id}")},
    )

    with caplog.at_level(logging.ERROR):
        response = asyncio.run(
            main.handle_unexpected_exception(request, RuntimeError(secret))
        )

    assert response.status_code == 500
    assert response.background is None
    report = captured[0]
    assert {key: report[key] for key in ("source", "type", "phase", "message", "path", "status")} == {
        "source": "server",
        "type": "RuntimeError",
        "phase": "request",
        "message": "Unhandled server exception.",
        "path": "GET /api/private/{item_id}",
        "status": 500,
    }
    assert report["correlation_id"] == response.headers["x-correlation-id"]
    assert secret not in caplog.text
    assert secret not in str(captured)


def test_safe_traceback_reports_where_not_what():
    """Die Kategorie allein macht einen unerwarteten internen Fehler in
    Produktion unauffindbar. safe_traceback ergaenzt genau die fehlende
    Haelfte - Frame-Koordinaten im eigenen Code - und niemals die Message,
    die Argumente oder die Quellzeile."""
    secret = "private-question-text-and-provider-body"

    def inner():
        raise IndexError(secret)

    def outer():
        inner()

    try:
        outer()
    except IndexError as exc:
        rendered = safe_traceback(exc)

    assert secret not in rendered
    # Der innerste Frame steht am Ende: dort ist der Fehler entstanden.
    assert rendered.endswith("inner")
    assert "test_logging_redaction_contract.py:" in rendered
    # Nur Basenames, nie der ganze Pfad des Hosts.
    assert "\\" not in rendered and "/" not in rendered


def test_safe_traceback_is_bounded_and_survives_a_bare_exception():
    assert safe_traceback(RuntimeError("never raised")) == "-"

    def recurse(depth):
        if depth:
            return recurse(depth - 1)
        raise ValueError("deep")

    try:
        recurse(40)
    except ValueError as exc:
        rendered = safe_traceback(exc)

    assert len(rendered.split(">")) == 12


def test_safe_exception_never_projects_arbitrary_string_error_codes():
    secret = "private-user-token-123"
    error = RuntimeError("private provider body")
    error.code = secret

    assert safe_exception(error) == "RuntimeError"


def test_mail_delivery_error_log_redacts_recipient_credentials_and_provider_body(
    monkeypatch, caplog
):
    recipient = "private.recipient@example.test"
    password = "smtp-password-secret"
    provider_body = "550 rejected message body with private prompt"
    monkeypatch.setattr(mailer, "mock_llm_enabled", lambda: False)
    monkeypatch.setenv("SMTP_HOST", "smtp.example.test")
    monkeypatch.setenv("SMTP_PORT", "587")
    monkeypatch.setenv("SMTP_USER", "mailer-user@example.test")
    monkeypatch.setenv("SMTP_PASSWORD", password)
    monkeypatch.setenv("MAIL_FROM", "sender@example.test")

    def fail_smtp(*_args, **_kwargs):
        raise RuntimeError(
            f"recipient={recipient} password={password} body={provider_body}"
        )

    monkeypatch.setattr(mailer.smtplib, "SMTP", fail_smtp)
    message = mailer._base_message(
        recipient,
        "Private subject",
        "Private plain body",
        "<p>Private HTML body</p>",
    )

    with caplog.at_level(logging.ERROR):
        assert mailer._deliver(message) is False

    logged = caplog.text
    assert "category=RuntimeError" in logged
    for secret in (
        recipient,
        password,
        provider_body,
        "mailer-user@example.test",
        "sender@example.test",
        "Private subject",
        "Private plain body",
        "Private HTML body",
    ):
        assert secret not in logged


def test_provider_diagnostic_classifies_upstream_errors_without_copying_text():
    from app.core.observability import provider_diagnostic, provider_error_diagnostic
    from app.services.llm.engines import _ProviderHTTPStatusError, _ProviderResponseError

    secret = "private-question about my salary"
    raw = json.dumps({"error": {"code": 400, "status": "INVALID_ARGUMENT",
                                "message": f"Corrupted thought signature. {secret}"}})
    error = {"code": 400, "message": "Provider returned error",
             "metadata": {"provider_name": "Google AI Studio", "raw": raw}}

    diagnostic = provider_error_diagnostic(error)
    assert diagnostic == "provider=Google_AI_Studio upstream=INVALID_ARGUMENT reason=thought_signature"
    assert provider_diagnostic(_ProviderResponseError(error)) == diagnostic
    assert secret not in provider_diagnostic(_ProviderHTTPStatusError(400, diagnostic=diagnostic))

    # Free text never passes: unknown message, hostile provider name, forged attribute.
    assert provider_error_diagnostic({"message": secret}) == "reason=unclassified"
    hostile = provider_error_diagnostic({"metadata": {"provider_name": secret + "!" * 50, "raw": "{}"}})
    assert secret not in hostile
    forged = RuntimeError("x")
    forged.safe_diagnostic = f"reason=x\n{secret}; token=sk-secret"
    assert provider_diagnostic(forged) == "-"
    assert provider_diagnostic(RuntimeError(secret)) == "-"


def test_provider_diagnostic_names_where_a_refused_request_went_wrong():
    from app.core.observability import provider_diagnostic, provider_error_diagnostic
    from app.services.llm.engines import _ProviderHTTPStatusError

    secret = "salary"
    raw = json.dumps({"type": "error", "error": {"type": "invalid_request_error", "message":
                      f"messages.2.content.0.image.source.base64: image exceeds 5 MB maximum ({secret})"}})
    image = provider_error_diagnostic({"code": 400, "message": "Provider returned error",
                                       "metadata": {"provider_name": "Anthropic", "raw": raw}})
    assert image == "provider=Anthropic reason=image_input at=messages.2.content.0.image.source.base64"
    assert provider_diagnostic(_ProviderHTTPStatusError(400, diagnostic=image)) == image

    # OpenRouter's bracket form, and a class without any path.
    assert provider_error_diagnostic({"message": "messages[1].content[0].text: text content blocks must be "
                                                 "non-empty"}) == "reason=empty_content at=messages.1.content.0.text"
    assert provider_error_diagnostic({"message": "This model does not support assistant message prefill. "
                                                 "The conversation must end with a user message."}) == (
        "reason=message_order")

    # Only indices and schema field names pass: the first other part ends the path.
    hostile = provider_error_diagnostic({"message": f"messages.3.{secret}.text: invalid; tools.{secret}"})
    assert hostile == "reason=unclassified at=messages.3"
    assert secret not in hostile


def test_streaming_http_error_carries_diagnostic_but_no_body(monkeypatch):
    import httpx
    import pytest
    from app.core.observability import provider_diagnostic
    from app.services.llm import provider_runtime
    from app.services.llm.engines import _ProviderHTTPStatusError

    secret = "private prompt text"
    body = {"error": {"code": 400, "message": "Provider returned error", "metadata": {
        "provider_name": "Google Vertex",
        "raw": json.dumps({"error": {"status": "INVALID_ARGUMENT", "message": f"Function call is missing a thought_signature {secret}"}})}}}
    http = provider_runtime.ProviderHTTP(transport=httpx.MockTransport(lambda request: httpx.Response(400, json=body)))
    monkeypatch.setattr(provider_runtime, "_provider_http", http)

    try:
        with pytest.raises(_ProviderHTTPStatusError) as caught:
            list(provider_runtime.cancellable_sse_lines("https://openrouter.test/v1/chat", json={}, headers={}))
    finally:
        http.shutdown()

    assert caught.value.status_code == 400
    assert provider_diagnostic(caught.value) == "provider=Google_Vertex upstream=INVALID_ARGUMENT reason=thought_signature"
    assert secret not in str(caught.value) and secret not in repr(vars(caught.value))
