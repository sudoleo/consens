"""The built page signs just the repair, then replaces its result in place."""
import re
from urllib.parse import urlsplit

from playwright.sync_api import expect
from test_connect_access import Station
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    MAC, VIEWS, _json, device, open_app, open_setup, phase4_server, provider, shot, suffix,
)


class Diagnosis(Station):
    def routes(self):
        return {**super().routes(), re.compile(r"/agent/connect\?diagnosis=1$"): lambda route: _json(route, self.state())}

    def reach(self, route):
        request = route.request
        path = urlsplit(request.url).path
        if path.endswith("/doctor"):
            self.calls.append((request.method, "/doctor"))
            if self.devices[0]["providers"]["chatgpt"]["state"] == "limited":
                return _json(route, {"checks": [
                    {"id": "chatgpt.limit", "state": "warn", "key": "doctor.limit", "repair": "chatgpt.another"},
                    {"id": "claude.models", "state": "ok", "key": "doctor.models", "values": {"count": 2}},
                ]})
            if "id=claude" in request.url:
                return _json(route, {"checks": [
                    {"id": "claude.models", "state": "ok", "key": "doctor.models", "values": {"count": 2}},
                    {"id": "claude.login", "state": "ok", "key": "doctor.signed_in"},
                ]})
            return _json(route, {"checks": [
                {"id": "account", "state": "ok", "key": "doctor.paired", "values": {"account": "private@example.org"}},
                {"id": "browser", "state": "ok", "key": "doctor.approved", "values": {}},
                {"id": "service", "state": "warn", "key": "doctor.not_running", "values": {}, "repair": "service"},
                {"id": "claude.models", "state": "fail", "key": "doctor.models_empty", "values": {}, "repair": "claude.models"},
            ]})
        if path.endswith("/doctor/repair"):
            body = request.post_data_json
            assert not self.check(f"{request.method} /doctor/repair", body)
            assert body["id"] in {"service", "claude.models"}
            service = body["id"] == "service"
            return _json(route, {"id": body["id"], "state": "ok", "key": "doctor.running" if service else "doctor.models",
                                 "values": {} if service else {"count": 2}})
        return super().reach(route)


def test_diagnosis_passes_the_alternative_to_setup_before_changing_the_chat(browser, phase4_server):
    station = Diagnosis(device(chatgpt=provider("chatgpt", "limited", used=(1, 0.6))))
    context, page = open_app(browser, phase4_server, station)
    try:
        before = page.evaluate("App.agentChat.pick().model_id")
        setup = open_setup(page, "{plan:'chatgpt'}")
        expect(setup).to_have_attribute("data-step", "3")
        setup.get_by_role("button", name="Verbindung prüfen und reparieren").click()
        doctor = page.locator("#connectDoctorDialog")
        doctor.get_by_role("button", name="Claude nutzen").click()
        expect(doctor).to_be_hidden()
        expect(setup).to_have_attribute("data-step", "4")
        expect(setup).to_contain_text("Claude")
        assert page.evaluate("App.agentChat.pick().model_id") == before
        setup.get_by_role("button", name="Loslegen").click()
        page.wait_for_function("() => App.agentChat.pick().model_id.startsWith('plan:claude:')")
    finally:
        context.close()


@VIEWS
def test_diagnose_and_repair(browser, phase4_server, view):
    station = Diagnosis()
    context, page = open_app(browser, phase4_server, station, view, handheld=view[0] < 700)
    try:
        station.spki = page.evaluate("() => App.connectKey.of(App.connect.user()).then(key => key.spki)")
        page.evaluate("device => App.connectDoctor.open({device})", MAC)
        dialog = page.locator("#connectDoctorDialog")
        expect(dialog.locator("h2")).to_have_text("Verbindung prüfen und reparieren")
        service = dialog.locator('[data-check="service"] button')
        models = dialog.locator('[data-check="claude.models"] button')
        expect(service).to_have_text("Dienst starten")
        expect(models).to_have_text("Liste neu laden")
        assert dialog.locator(".doctor-content").evaluate("el => el.scrollWidth <= el.clientWidth")
        shot(page, f"doctor-{suffix(view)}")
        report = dialog.locator("details:has(pre)")
        report.locator("summary").click()
        expect(report.locator("pre")).to_contain_text("service warn doctor.not_running")
        expect(report.locator("pre")).not_to_contain_text("private@example.org")
        assert not station.signed
        service.click()
        expect(service).to_have_count(0)
        models.click()
        expect(dialog.locator(".doctor-good")).to_have_text("Auf MacBook Pro ist alles in Ordnung.")
        expect(dialog.locator(".doctor-row:visible")).to_have_count(0)
        assert station.signed == ["POST /doctor/repair"] * 2
        station.devices[0]["online"] = False
        dialog.locator(".doctor-foot button").click()
        expect(dialog.locator(".doctor-steps li")).to_have_count(1)
        expect(dialog.locator("code").first).to_contain_text("run")
        assert station.calls.count(("GET", "/doctor")) == 2
        assert dialog.locator(".doctor-content").evaluate("el => el.scrollWidth <= el.clientWidth")
        shot(page, f"doctor-offline-{suffix(view)}")
    finally:
        context.close()
