import os
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.responses import JSONResponse, Response
from fastapi.testclient import TestClient

from app.core.security import CustomSecurityMiddleware


def _app():
    app = FastAPI()
    app.add_middleware(CustomSecurityMiddleware)

    @app.get("/two-cookies")
    def two_cookies():
        response = Response("ok")
        response.set_cookie("first", "1")
        response.set_cookie("second", "2")
        return response

    @app.get("/chats/own-cache")
    def own_cache():
        return JSONResponse({}, headers={"Cache-Control": "public, max-age=60"})

    @app.get("/agent/google/callback")
    def callback():
        return Response("ok", headers={"Content-Security-Policy": "script-src 'nonce-abc'"})

    return app


class SecurityHeadersTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(_app())

    def _raw(self, path, name):
        response = self.client.get(path)
        return [value for key, value in response.headers.raw if key.lower() == name]

    def test_repeated_set_cookie_headers_survive(self):
        cookies = self._raw("/two-cookies", b"set-cookie")
        self.assertEqual(len(cookies), 2)
        self.assertTrue(cookies[0].startswith(b"first=1"))
        self.assertTrue(cookies[1].startswith(b"second=2"))

    def test_policy_headers_replace_route_headers_instead_of_doubling(self):
        self.assertEqual(self._raw("/chats/own-cache", b"cache-control"), [b"private, no-store"])
        self.assertEqual(len(self._raw("/two-cookies", b"content-security-policy")), 1)
        self.assertEqual(self._raw("/two-cookies", b"x-frame-options"), [b"DENY"])

    def _policy(self, path):
        [value] = self._raw(path, b"content-security-policy")
        return dict(part.strip().partition(" ")[::2] for part in value.decode().split(";") if part.strip())

    def test_forms_stay_here_and_no_page_is_framed(self):
        for path in ("/", "/topics/x", "/s/abc", "/admin", "/no-such-page"):
            policy = self._policy(path)
            self.assertEqual((policy["form-action"], policy["frame-ancestors"]), ("'self'", "'none'"), path)
            self.assertEqual(self._raw(path, b"x-frame-options"), [b"DENY"])

    def test_desktop_setup_is_a_local_request_of_the_top_level_app(self):
        for path in ("/app", "/app/tasks", "/", "/help/connect"):
            local = [url for url in self._policy(path)["connect-src"].split() if "127.0.0.1" in url]
            self.assertEqual(local, ["http://127.0.0.1:*/consens/setup"] if path == "/app" else [])
            self.assertEqual(self._raw(path, b"x-frame-options"), [b"DENY"])

    def test_the_app_may_show_its_own_blobs(self):
        # Safari holds frame-ancestors of a page against the blobs it frames,
        # and next to frame-ancestors a browser no longer reads the header.
        for path in ("/app", "/app/tasks", "/app/usage", "/app/chats", "/app/project", "/app/projects"):
            policy = self._policy(path)
            self.assertNotIn("frame-ancestors", policy)
            self.assertEqual(policy["form-action"], "'self'")
            self.assertIn("blob:", policy["frame-src"])
            self.assertEqual(self._raw(path, b"x-frame-options"), [b"DENY"])

    def test_every_page_of_the_app_may_show_a_project_and_no_other_page(self):
        # A chat opened from Projects or All chats keeps the policy of the page it was loaded as.
        with patch.dict(os.environ, {"AGENT_APP_HOST": "apps.example"}):
            for path in ("/app", "/app/tasks", "/app/usage", "/app/chats", "/app/project", "/app/projects", "/app/watches"):
                self.assertIn("https://apps.example", self._policy(path)["frame-src"].split(), path)
            for path in ("/", "/s/abc", "/admin", "/apple"):
                self.assertNotIn("https://apps.example", self._policy(path)["frame-src"].split(), path)

    def test_oauth_callback_keeps_its_own_policy(self):
        self.assertEqual(
            self._raw("/agent/google/callback", b"content-security-policy"),
            [b"script-src 'nonce-abc'"],
        )
        self.assertEqual(self._raw("/agent/google/callback", b"referrer-policy"), [b"no-referrer"])


if __name__ == "__main__":
    unittest.main()
