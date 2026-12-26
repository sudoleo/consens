"""The two keys of test_connect_cloud_real.py. Read where they are needed and never passed
on: an argument or a variable of a process would stand in a traceback or a list of processes."""
import os
from pathlib import Path

import dotenv


def key(name):
    """From the file CONNECT_CLOUD_KEYS (NAME=value). CONNECT_CLOUD_TOKEN names a file that
    holds the provider's token alone and goes first."""
    alone = os.environ.get("CONNECT_CLOUD_TOKEN") if name == "SPRITES_TOKEN" else None
    value = Path(alone).read_text(encoding="utf-8") if alone else dotenv.dotenv_values(os.environ["CONNECT_CLOUD_KEYS"]).get(name)
    if not (value or "").strip():
        raise RuntimeError(f"{name} is empty in {alone or os.environ['CONNECT_CLOUD_KEYS']}, nothing was started")
    return value.strip()
