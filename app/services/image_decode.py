"""Decoding a JPEG no larger than it is needed, in the one server process."""
import contextlib
import threading

# Pillow names a JPEG that carries further pictures (MPF: the gain map of an
# HDR phone photo, a depth map) MPO, also where only JPEG was asked for. Its
# first frame is the photo and decodes like any JPEG.
JPEG_FORMATS = frozenset({"JPEG", "MPO"})

# A JPEG whose first scan is not the whole picture (a progressive one above
# all) cannot be decoded reduced from the start: libjpeg first holds two bytes
# for every sample of the full size. This is what a photo of 26 megapixels with
# full colour takes, or one of 53 with the colour of a camera.
HELD_BYTES = 160_000_000
# From here on, and for large pictures of other formats (llm/attachments.py),
# one at a time.
FREE_BYTES = 36_000_000
whole_decodes = threading.Lock()


def is_jpeg(source):
    return source.format in JPEG_FORMATS


def draft(source, box):
    """Have the JPEG ``source`` decode at the smallest of its steps (1/2, 1/4,
    1/8) that still fills what fitting it into ``box`` leaves of it.

    Pillow reduces only while BOTH sides keep the size asked for, so asking
    for the box itself leaves a panorama whole.
    """
    width, height = source.size
    ratio = min(box[0] / width, box[1] / height)
    if ratio < 1:
        # Rounded down: rounded up, the shorter side could ask for one step less.
        source.draft("RGB", (max(1, int(width * ratio)), max(1, int(height * ratio))))


def held_bytes(source):
    """What decoding the JPEG ``source``, just opened, holds beside its pixels;
    0 for one that comes in a single scan."""
    if _single_scan(source):
        return 0
    layers = source.layer
    largest = max(h for _, h, _, _ in layers) * max(v for _, _, v, _ in layers)
    return source.width * source.height * 2 * sum(h * v for _, h, v, _ in layers) // largest


def _single_scan(source):
    """libjpeg's own rule (jdinput.c, has_multiple_scans)."""
    if source.info.get("progressive"):
        return False
    file, position = source.fp, source.fp.tell()
    try:
        file.seek(2)
        while byte := file.read(1):
            if byte != b"\xff":
                continue
            while byte == b"\xff":
                byte = file.read(1)
            if byte == b"\xda":
                return file.read(3)[2] >= len(source.layer)
            # Zero is no marker, 01 and D0 to D9 stand alone, all others name their length.
            if byte and byte not in b"\x00\x01" and not 0xD0 <= byte[0] <= 0xD9:
                file.seek(int.from_bytes(file.read(2), "big") - 2, 1)
        return False
    except (IndexError, OSError, ValueError):
        return False
    finally:
        file.seek(position)


def fits(source, pixels, other_pixels):
    """Whether ``source``, just opened, may be decoded: up to ``pixels`` for a
    JPEG that decodes reduced, ``other_pixels`` for every other format."""
    if not is_jpeg(source):
        return source.width * source.height <= other_pixels
    return source.width * source.height <= pixels and held_bytes(source) <= HELD_BYTES


def load(source, box):
    """Decode the JPEG ``source``, just opened, reduced as in ``draft``."""
    alone = held_bytes(source) > FREE_BYTES
    draft(source, box)
    with whole_decodes if alone else contextlib.nullcontext():
        source.load()
