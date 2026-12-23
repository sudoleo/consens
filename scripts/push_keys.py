"""Make the key pair Web Push needs and print it as environment variables.

    venv/bin/python scripts/push_keys.py

Once per service, set on the server and nowhere else. Another pair later
signs every browser off: each comes back with its next visit.
"""
from __future__ import annotations

import base64

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec


def key_pair() -> tuple[str, str]:
    """(public, private) as base64url, the public one as browsers take it."""
    key = ec.generate_private_key(ec.SECP256R1())
    public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    private = key.private_numbers().private_value.to_bytes(32, "big")
    return tuple(base64.urlsafe_b64encode(part).rstrip(b"=").decode("ascii") for part in (public, private))


if __name__ == "__main__":
    public, private = key_pair()
    print(f"WEB_PUSH_PUBLIC_KEY={public}\nWEB_PUSH_PRIVATE_KEY={private}")
