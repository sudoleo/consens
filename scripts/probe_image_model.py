"""One paid trial of the image model (app/services/image_generation.py): a
picture from a description, then a change of it. Two requests, together about
$0.07, sent the way the app sends them.

    venv/bin/python scripts/probe_image_model.py            says what it would do, calls nobody
    venv/bin/python scripts/probe_image_model.py --paid     makes the two pictures

It answers what no stand-in can: whether an endpoint without data collection
takes the request, the shape and the template, what it bills and how long it
takes. The pictures go into the folder of --out; nothing is written to the
database, so nobody's allowance is touched. The first failure ends it.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

FIRST = "A small red wooden boat on a calm lake in the evening, mountains behind it, a photograph"
CHANGE = "The same picture at night with a full moon; the boat stays as it is"
SHAPE = "16:9"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--paid", action="store_true", help="really send the two requests")
    parser.add_argument("--env", type=Path, default=ROOT / ".env", help="file with OPENROUTER_API_KEY")
    parser.add_argument("--out", type=Path, default=None, help="folder for the pictures")
    args = parser.parse_args()

    from dotenv import dotenv_values
    from app.services import image_generation
    from app.services.llm.credentials import OPENROUTER_API_KEY_ENV
    from app.services.llm.provider_runtime import ProviderCancellation

    cost = 2 * image_generation.PRICE_NANOS / 1e9
    print(f"model {image_generation.model()}, 2 pictures, {SHAPE}, {image_generation.RESOLUTION}, about ${cost:.3f}")
    if not args.paid:
        print("Nothing was sent. --paid sends both requests.")
        return 0
    key = (os.environ.get(OPENROUTER_API_KEY_ENV) or dotenv_values(args.env).get(OPENROUTER_API_KEY_ENV) or "").strip()
    if not key:
        print(f"No {OPENROUTER_API_KEY_ENV} in the environment or in {args.env}")
        return 2
    # A stand-in would prove nothing here.
    os.environ.pop("MOCK_LLM", None)
    out = args.out or Path(tempfile.mkdtemp(prefix="consens-image-probe-"))
    out.mkdir(parents=True, exist_ok=True)
    templates, total = [], 0
    for name, prompt in (("1-made", FIRST), ("2-changed", CHANGE)):
        began = time.monotonic()
        try:
            picture = image_generation.create(prompt, shape=SHAPE, templates=templates, api_key=key,
                                              cancellation=ProviderCancellation())
        except image_generation.ImageError as exc:
            print(f"{name}: no picture, code {exc.code}, {time.monotonic() - began:.1f} s")
            return 1
        total += picture.cost_nanos
        path = out / f"{name}.jpg"
        path.write_bytes(picture.data)
        print(f"{name}: {picture.width}x{picture.height} (expected {image_generation.SHAPES[SHAPE]}), "
              f"{len(picture.data) / 1000:.0f} kB, ${picture.cost_nanos / 1e9:.4f}, {time.monotonic() - began:.1f} s, {path}")
        templates = [image_generation.template(picture.data)]
    print(f"together ${total / 1e9:.4f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
