"""How much of the one server process a picture may take while it is decoded.

A few KB of zeros can claim the pixels of a poster. A JPEG decodes already
reduced; every other format decodes whole, so it gets fewer pixels and, above
the size of a 4K screenshot, one decode at a time. A JPEG in several scans is
held whole before it is reduced, and is bounded by what that takes.
"""

import io
import threading
import time

import pytest
from PIL import Image, JpegImagePlugin

from app.services import agent_vm_tools, agent_web_images, image_decode, image_generation, watch_images
from app.services.llm import attachments
from app.services.llm.attachments import (IMAGE_FREE_DECODE_PIXELS, IMAGE_MAX_EDGE, IMAGE_MAX_PIXELS_DECODED,
                                          ImagePixelLimitExceeded, shrink_image)


def encoded(size, fmt, mode="L"):
    buffer = io.BytesIO()
    Image.new(mode, size).save(buffer, format=fmt)
    return buffer.getvalue()


def test_a_jpeg_decodes_already_reduced(monkeypatch):
    raw = encoded((6000, 4200), "JPEG")
    loaded = []
    real_load = JpegImagePlugin.JpegImageFile.load

    def load(self):
        result = real_load(self)
        loaded.append(self.size)
        return result

    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "load", load)
    shrunk, mime = shrink_image(raw, "image/jpeg")
    # 25 MP on disk; in memory the smallest step that still holds the
    # provider's edge, here a quarter of the pixels.
    assert loaded and loaded[0] == (3000, 2100)
    assert mime == "image/jpeg"
    assert max(Image.open(io.BytesIO(shrunk)).size) == IMAGE_MAX_EDGE


def test_the_picture_as_sent_decides_whether_it_is_shrunk():
    # Twice the provider's edge: its reduced decode is exactly that edge and
    # few bytes. It is a large picture all the same and goes out at 1568 px.
    noisy = Image.effect_noise((IMAGE_MAX_EDGE * 2, IMAGE_MAX_EDGE * 2), 60).convert("RGB")
    buffer = io.BytesIO()
    noisy.save(buffer, format="JPEG", quality=95)
    raw = buffer.getvalue()
    shrunk, mime = shrink_image(raw, "image/jpeg")
    assert shrunk != raw
    assert Image.open(io.BytesIO(shrunk)).size == (IMAGE_MAX_EDGE, IMAGE_MAX_EDGE)


def test_a_format_that_decodes_whole_gets_fewer_pixels():
    side = int(IMAGE_MAX_PIXELS_DECODED ** 0.5) + 30
    raw = encoded((side, side), "PNG", "1")
    assert len(raw) < 200_000
    with pytest.raises(ImagePixelLimitExceeded):
        shrink_image(raw, "image/png")
    # The same pixels as a JPEG are within its budget.
    shrunk, _mime = shrink_image(encoded((side, side), "JPEG"), "image/jpeg")
    assert max(Image.open(io.BytesIO(shrunk)).size) == IMAGE_MAX_EDGE


def test_large_whole_decodes_run_one_at_a_time_and_a_screenshot_never_waits():
    side = int(IMAGE_FREE_DECODE_PIXELS ** 0.5) + 200
    large = encoded((side, side), "PNG", "1")
    screenshot = encoded((3840, 2160), "PNG", "1")
    done = []
    with attachments._whole_decodes:
        waiting = threading.Thread(target=lambda: done.append(shrink_image(large, "image/png")[1]))
        waiting.start()
        # The screenshot goes through while the place is taken.
        assert shrink_image(screenshot, "image/png")[1] in {"image/png", "image/jpeg"}
        time.sleep(0.3)
        assert done == []
    waiting.join(timeout=30)
    assert done and not waiting.is_alive()


def photo(size, **options):
    buffer = io.BytesIO()
    picture = Image.new("RGB", size, (30, 120, 90))
    # One colour alone is no picture to show.
    picture.paste((200, 20, 20), mask=Image.radial_gradient("L").resize(size))
    picture.save(buffer, format="JPEG", quality=60, **options)
    return buffer.getvalue()


def in_scans(raw):
    """The same JPEG saying that its first scan holds one of its three colours."""
    at = raw.index(b"\xff\xda\x00\x0c\x03")
    return raw[:at] + b"\xff\xda\x00\x08\x01" + raw[at + 5:at + 7] + raw[at + 11:]


@pytest.mark.parametrize("subsampling, bytes_a_pixel", [(0, 6), (1, 4), (2, 3)])
def test_what_a_jpeg_in_several_scans_holds_is_known_before_it_is_decoded(subsampling, bytes_a_pixel):
    held = lambda raw: image_decode.held_bytes(Image.open(io.BytesIO(raw)))
    size = (640, 480)
    plain = photo(size, subsampling=subsampling)
    assert held(plain) == 0
    assert held(photo(size, subsampling=subsampling, progressive=True)) == 640 * 480 * bytes_a_pixel
    assert held(in_scans(plain)) == 640 * 480 * bytes_a_pixel
    # The look at its beginning leaves it as it was.
    source = Image.open(io.BytesIO(plain))
    assert image_decode.held_bytes(source) == 0
    source.load()
    assert source.size == size


def test_a_jpeg_that_would_be_held_whole_is_bounded_everywhere(monkeypatch):
    plain, scans = photo((3600, 2400), subsampling=0), photo((3600, 2400), subsampling=0, progressive=True)

    def decoded(raw):
        try:
            sent = image_generation.template(raw) != b""
        except image_generation.ImageError:
            sent = False
        try:
            attached = shrink_image(raw, "image/jpeg")[0] != raw
        except ImagePixelLimitExceeded:
            attached = False
        return [sent, attached, agent_web_images.encode(raw) is not None, agent_vm_tools.model_picture("image/jpeg", raw)[1] != raw,
                watch_images.make_thumbnail(raw) is not None]

    assert decoded(plain) == decoded(scans) == [True] * 5
    monkeypatch.setattr(image_decode, "HELD_BYTES", 3600 * 2400 * 6 - 1)
    assert decoded(plain) == [True] * 5
    assert decoded(scans) == [False] * 5


def test_a_photo_of_a_common_camera_fits_in_several_scans_too():
    # Full colour, as programs export it, and the colour a camera keeps.
    assert 6240 * 4160 * 6 <= image_decode.HELD_BYTES
    assert 8000 * 6000 * 3 <= image_decode.HELD_BYTES


def test_large_jpegs_in_several_scans_wait_for_each_other():
    raw = photo((3600, 2400), subsampling=0, progressive=True)
    done = []
    with image_decode.whole_decodes:
        waiting = threading.Thread(target=lambda: done.append(len(image_generation.template(raw))))
        waiting.start()
        assert shrink_image(photo((3600, 2400)), "image/jpeg")
        time.sleep(0.3)
        assert done == []
    waiting.join(timeout=30)
    assert done and not waiting.is_alive()
