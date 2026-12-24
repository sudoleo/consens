"""One picture from the image model (image_generation.py): what goes out, what
of the answer goes on, what a refusal means and what is paid for. The provider
is an httpx transport of the test; nothing here reaches the network."""
import base64
import io
import json
import threading
import time

import httpx
import pytest
from PIL import Image

from app.services import image_generation
from app.services.image_generation import ImageError, create
from app.services.llm.provider_runtime import ProviderCancellation, ProviderCancelled


def picture(size=(1024, 1024), kind="PNG", color=(20, 90, 160), **save):
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, kind, **save)
    return buffer.getvalue()


def photo(size=(3000, 2000), orientation=6):
    """A phone's photo: turned, with its place and its camera."""
    exif = Image.Exif()
    exif[0x0112], exif[0x010F] = orientation, "PhoneMaker"
    exif.get_ifd(0x8825)[2] = (48.0, 8.0, 0.0)
    return picture(size, "JPEG", exif=exif)


def answered(raw, cost=0.0336, status=200):
    return httpx.Response(status, json={"created": 1, "data": [{"b64_json": base64.b64encode(raw).decode()}],
                                        "usage": {"cost": cost}})


def ask(reply, prompt="A red bicycle", *, shape="1:1", templates=(), stop=None):
    seen = []

    def answer(request):
        seen.append(request)
        return reply(request) if callable(reply) else reply
    made = create(prompt, shape=shape, templates=templates, api_key="key",
                  cancellation=stop or ProviderCancellation(), transport=httpx.MockTransport(answer))
    return made, seen


@pytest.fixture(autouse=True)
def no_mock(monkeypatch):
    monkeypatch.delenv("MOCK_LLM", raising=False)
    monkeypatch.delenv("IMAGE_GENERATION_MODEL", raising=False)


def test_a_picture_is_asked_for_once_without_data_collection_and_costs_what_was_billed():
    made, [request] = ask(answered(picture(), .0341))
    body = json.loads(request.content)
    assert str(request.url) == "https://openrouter.ai/api/v1/images" and request.headers["authorization"] == "Bearer key"
    assert body["model"] == image_generation.IMAGE_MODEL and body["prompt"] == "A red bicycle"
    assert (body["aspect_ratio"], body["resolution"], body["n"]) == ("1:1", "1K", 1)
    assert body["provider"]["data_collection"] == "deny" and "input_references" not in body
    assert (made.mime, made.width, made.height, made.cost_nanos) == ("image/jpeg", 1024, 1024, 34_100_000)
    with Image.open(io.BytesIO(made.data)) as image:
        assert image.format == "JPEG" and image.size == (1024, 1024)


def test_an_answer_without_its_cost_is_booked_at_the_price():
    reply = httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(picture()).decode()}]})
    assert ask(reply)[0].cost_nanos == image_generation.PRICE_NANOS


def test_the_model_is_exchanged_by_configuration(monkeypatch):
    monkeypatch.setenv("IMAGE_GENERATION_MODEL", "google/other-image")
    assert json.loads(ask(answered(picture()))[1][0].content)["model"] == "google/other-image"


def test_a_photo_leaves_upright_smaller_and_without_its_place():
    raw = photo()
    assert image_generation.shape_of(None, [raw]) == "2:3"
    sent = image_generation.template(raw)
    with Image.open(io.BytesIO(sent)) as image:
        assert image.format == "JPEG" and max(image.size) <= image_generation.TEMPLATE_SIDE
        assert image.width < image.height and not dict(image.getexif())
    assert b"PhoneMaker" in raw and b"PhoneMaker" not in sent
    _, [request] = ask(answered(picture((848, 1264))), shape="2:3", templates=[sent])
    [reference] = json.loads(request.content)["input_references"]
    assert base64.b64decode(reference["image_url"]["url"].removeprefix("data:image/jpeg;base64,")) == sent


def test_the_shape_is_the_one_asked_for_else_the_nearest_to_the_template():
    assert image_generation.shape_of("16:9", [photo()]) == "16:9"
    assert image_generation.shape_of(None, []) == "1:1"
    assert image_generation.shape_of(None, [picture((1600, 910))]) == "16:9"
    assert image_generation.shape_of(None, [b"nothing"]) == "1:1"


@pytest.mark.parametrize("raw", [b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"%PDF-1.7", b"", b"\x89PNG\r\n\x1a\nbroken"])
def test_bytes_that_are_no_picture_are_neither_sent_nor_kept(raw):
    with pytest.raises(ImageError) as sent:
        image_generation.template(raw)
    assert sent.value.code == "template"
    with pytest.raises(ImageError) as kept:
        ask(answered(raw))
    assert kept.value.code == "failed"


def test_a_picture_far_larger_than_asked_for_is_not_decoded(monkeypatch):
    with pytest.raises(ImageError):
        ask(answered(picture((3000, 3000))))
    monkeypatch.setattr(image_generation, "ANSWER_BYTES", 2_000)
    with pytest.raises(ImageError):
        ask(answered(picture()))
    monkeypatch.setattr(image_generation, "MAX_PIXELS_WHOLE", 10_000)
    with pytest.raises(ImageError):
        image_generation.template(picture((200, 200)))


def test_what_the_provider_wrote_beside_the_pixels_is_not_kept():
    exif = Image.Exif()
    exif[0x010E] = "a description of the request"
    made, _ = ask(answered(picture(kind="JPEG", exif=exif)))
    with Image.open(io.BytesIO(made.data)) as image:
        assert not dict(image.getexif()) and "exif" not in image.info
    assert b"a description" not in made.data


@pytest.mark.parametrize("status, error, code", [
    (403, {"metadata": {"error_type": "content_policy_violation"}}, "refused"),
    (403, {"metadata": {"error_type": "refusal"}}, "refused"),
    (403, {"metadata": {"reasons": ["violence"]}}, "refused"),
    (400, {"metadata": {"error_type": "invalid_image"}}, "template"),
    (400, {"metadata": {"error_type": "image_too_large"}}, "template"),
    (400, {}, "failed"), (500, {}, "failed"),
    (402, {"metadata": {"limit_source": "openrouter_in_flight_budget"}}, "busy"),
    (402, {"metadata": {"limit_source": "openrouter_credits"}}, "unavailable"),
    (401, {}, "unavailable"), (404, {}, "unavailable"), (429, {}, "busy"), (503, {}, "busy"), (504, {}, "timeout"),
    # A stream that had begun: the refusal stands in an answer with 200.
    (200, {"metadata": {"error_type": "refusal"}}, "refused")])
def test_what_a_refusal_means(status, error, code):
    with pytest.raises(ImageError) as said:
        ask(httpx.Response(status, json={"error": {"code": status, "message": "words of the provider", **error}}))
    assert said.value.code == code and "words of the provider" not in str(said.value)


@pytest.mark.parametrize("reply", [
    httpx.Response(200, text="<html>"), httpx.Response(200, json=[]), httpx.Response(200, json={"data": []}),
    httpx.Response(200, json={"data": [{"url": "https://x.example/a.png"}]}),
    httpx.Response(200, json={"data": [{"b64_json": "not base64!"}]})])
def test_an_answer_without_a_picture_is_a_failure(reply):
    with pytest.raises(ImageError) as said:
        ask(reply)
    assert said.value.code == "failed"


def test_too_late_is_a_timeout():
    def late(request):
        raise httpx.ReadTimeout("late", request=request)
    with pytest.raises(ImageError) as said:
        ask(late)
    assert said.value.code == "timeout"


def test_a_stop_closes_the_open_request():
    stop, held = ProviderCancellation(), threading.Event()

    class Held(httpx.SyncByteStream):
        def __iter__(self):
            yield b"{"
            held.wait(5)
            raise httpx.ReadError("closed")

        def close(self):
            held.set()
    threading.Timer(.1, stop.cancel).start()
    began = time.monotonic()
    with pytest.raises(ProviderCancelled):
        ask(httpx.Response(200, stream=Held()), stop=stop)
    assert time.monotonic() - began < 3


def test_no_more_requests_are_open_at_once_than_there_are_places(monkeypatch):
    monkeypatch.setattr(image_generation, "_places", threading.BoundedSemaphore(1))
    monkeypatch.setattr(image_generation, "WAIT_SECONDS", 0)
    with image_generation._place(lambda: None):
        with pytest.raises(ImageError) as said:
            ask(answered(picture()))
    assert said.value.code == "busy"
    assert ask(answered(picture()))[0].width == 1024


def test_without_a_key_nothing_is_asked():
    with pytest.raises(ImageError) as said:
        create("x", shape="1:1", api_key="", cancellation=ProviderCancellation())
    assert said.value.code == "unavailable"


def test_the_mock_draws_every_shape_and_ends_as_told(monkeypatch):
    monkeypatch.setenv("MOCK_LLM", "1")
    monkeypatch.setenv("IMAGE_MOCK_MS", "1")
    for shape, size in image_generation.SHAPES.items():
        made = create("A boat", shape=shape, api_key="", cancellation=ProviderCancellation())
        with Image.open(io.BytesIO(made.data)) as image:
            assert image.size == size == (made.width, made.height)
    with pytest.raises(ImageError) as said:
        create("[refused] A boat", shape="1:1", api_key="", cancellation=ProviderCancellation())
    assert said.value.code == "refused"
