"""Non-enumerating e-mail registration provisioning.

The anonymous caller never chooses a credential that can immediately be used
to distinguish a newly-created Firebase user from an existing one. New users
receive an unguessable temporary password and, just like existing users, an
e-mail: a one-click sign-in link (sign_in_links.py), or where that mail
cannot go out, a password-setup link. Mailbox access is therefore the first
observable proof of ownership.
"""

from __future__ import annotations

import logging
import os
import secrets

import firebase_admin
from firebase_admin import auth
import requests

from app.core.observability import safe_exception
from app.core.site import SITE_URL
from app.services import mailer, sign_in_links


PASSWORD_SETUP_ENDPOINT = (
    "https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode"
)
PASSWORD_SETUP_CONNECT_TIMEOUT_SECONDS = 5.0
PASSWORD_SETUP_READ_TIMEOUT_SECONDS = 15.0


class RegistrationUnavailable(RuntimeError):
    """Raised when the neutral registration flow cannot be started safely."""


def is_password_setup_configured() -> bool:
    return bool(os.environ.get("FIREBASE_API_KEY", "").strip())


def find_or_provision_user(email: str):
    """Return ``(user, created)`` without accepting an attacker-known secret."""
    try:
        return auth.get_user_by_email(email), False
    except firebase_admin.auth.UserNotFoundError:
        pass

    temporary_password = secrets.token_urlsafe(48)
    try:
        return auth.create_user(email=email, password=temporary_password), True
    except firebase_admin.auth.EmailAlreadyExistsError:
        # A concurrent request won the create race. Treat it exactly like every
        # other existing address and continue with the same mailbox-only flow.
        return auth.get_user_by_email(email), False


def password_setup_continue_url(*, language: str = "", connect: str = "") -> str:
    """Where Firebase's "password saved" page sends the new user back to.

    Without it that page is a dead end on consensai.firebaseapp.com and the
    user has to find consens.io again on their own. /app?setup=1 opens the
    login with the address already filled in.
    """
    url = f"{SITE_URL}/app?setup=1"
    if connect == "setup":
        if language in {"de", "en"}:
            url += f"&lang={language}"
        url += f"#connect={int(sign_in_links.utcnow().timestamp())}"
    return url


def _post_password_setup(api_key: str, payload: dict):
    response = requests.post(
        PASSWORD_SETUP_ENDPOINT,
        params={"key": api_key},
        json=payload,
        timeout=(
            PASSWORD_SETUP_CONNECT_TIMEOUT_SECONDS,
            PASSWORD_SETUP_READ_TIMEOUT_SECONDS,
        ),
    )
    response.raise_for_status()
    return response


def send_password_setup_email(email: str, *, continue_url: str = "") -> None:
    """Ask Firebase to deliver its hosted password setup/reset e-mail."""
    api_key = os.environ.get("FIREBASE_API_KEY", "").strip()
    if not api_key:
        raise RegistrationUnavailable("Firebase password setup is not configured")

    payload = {"requestType": "PASSWORD_RESET", "email": email}
    try:
        try:
            _post_password_setup(api_key, {**payload, "continueUrl": continue_url or password_setup_continue_url()})
        except requests.HTTPError as exc:
            # A continue URL outside Firebase's authorized domains is rejected
            # with 400. The way back is a convenience; the mail is not.
            if getattr(exc.response, "status_code", None) != 400:
                raise
            logging.warning("Password setup continue URL rejected; sending without it")
            _post_password_setup(api_key, payload)
    except Exception as exc:
        # Never include the address or the upstream response body in logs.
        raise RegistrationUnavailable(
            f"Firebase password setup failed ({safe_exception(exc)})"
        ) from exc


def needs_password_setup(user) -> bool:
    """True until the account has signed in once.

    "Send the link again" hits /register with an address that already exists;
    it must get the welcome mail again, not "you already have an account".
    """
    metadata = getattr(user, "user_metadata", None)
    return not getattr(metadata, "last_sign_in_timestamp", None)


def _password_reset_link(email: str, continue_url: str) -> str:
    settings = auth.ActionCodeSettings(url=continue_url)
    try:
        return auth.generate_password_reset_link(email, action_code_settings=settings)
    except Exception:
        # Same convenience rule as the REST path: the way back is optional.
        return auth.generate_password_reset_link(email)


def send_own_setup_email(email: str, *, setup: bool, language: str = "", connect: str = "") -> bool:
    """Our own wording via SMTP; False means "use Firebase's mail instead".

    Firebase's "Reset your password" template cannot be edited for this
    project, and a sign-up that arrives as a password reset reads like a
    mistake. The link itself still comes from Firebase. ``language``: the
    sign-up request's (i18n_middleware).
    """
    if not mailer.is_configured():
        return False
    try:
        continue_url = password_setup_continue_url(language=language, connect=connect)
        link = _password_reset_link(email, continue_url)
    except Exception as exc:
        logging.warning("Own setup mail: link generation failed (%s)", safe_exception(exc))
        return False
    if setup:
        message = mailer.build_account_setup_message(recipient=email, setup_url=link, language=language)
    else:
        message = mailer.build_existing_account_message(
            recipient=email, login_url=continue_url, reset_url=link, language=language,
        )
    return mailer.deliver_now(message)


def deliver_password_setup_email(email: str, *, setup: bool = True, language: str = "", connect: str = "") -> bool:
    """Background-task wrapper that keeps logs content-free."""
    try:
        if send_own_setup_email(email, setup=setup, language=language, connect=connect):
            return True
        send_password_setup_email(email, continue_url=password_setup_continue_url(language=language, connect=connect))
        return True
    except Exception as exc:
        logging.error("Registration setup delivery failed: %s", safe_exception(exc))
        return False


def deliver_sign_in_email(email: str, *, uid: str, first: bool, language: str = "", connect: str = "") -> bool:
    """The mail behind /register: one button that logs the reader in.

    The link needs our own SMTP and Firestore. Without either, the reader
    still gets in through the password-setup mail. ``first``: welcome wording
    for an account that has never signed in.
    """
    if mailer.is_configured():
        code = ""
        try:
            code = sign_in_links.issue(uid, email)
            message = mailer.build_sign_in_message(
                recipient=email, sign_in_url=sign_in_links.link_url(code, language=language, connect=connect), first=first, language=language,
            )
            if mailer.deliver_now(message):
                return True
        except Exception as exc:
            logging.warning("Sign-in link mail failed (%s)", safe_exception(exc))
        if code:
            try:
                sign_in_links.discard(code)
            except Exception as exc:
                logging.warning("Sign-in link withdrawal failed (%s)", safe_exception(exc))
    return deliver_password_setup_email(email, setup=first, language=language, connect=connect)
