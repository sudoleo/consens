"""create_image (agent_images.py): the agent makes and changes pictures. They
are files of the chat, each booked once at what the provider billed; a call that
brings none costs nothing. The image model is a function of the test."""
import io
import json

import pytest
from PIL import Image

from app.services import agent_images, agent_quota, image_generation, share_snapshots
from app.services.agent_budget_config import micro_eur
from app.services.agent_files import MAX_FILES, AgentFiles, PrivateObjects
from app.services.image_generation import ImageError, Picture
from app.services.llm.provider_runtime import ProviderCancellation, ProviderCancelled
from test_agent_audit import Audit, audit_loop, saved
from test_agent_gate import go, replies
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_image_generation import photo, picture

COST = 33_600_000
MADE = picture(kind="JPEG")


@pytest.fixture(autouse=True)
def files(monkeypatch, tmp_path):
    monkeypatch.setenv("AGENT_FILES_LOCAL_DIR", str(tmp_path))
    monkeypatch.delenv("IMAGE_GENERATION", raising=False)
    monkeypatch.setattr(agent_quota, "remaining_allowance", lambda db, uid: 1_000_000)


@pytest.fixture
def model(monkeypatch):
    """The image model: ``asked`` holds what it was given, ``ends`` codes it ends in."""
    class Model:
        asked, ends = [], []

        def create(self, prompt, *, shape, templates=(), api_key, cancellation, transport=None):
            self.asked.append((prompt, shape, list(templates)))
            if self.ends:
                raise ImageError(self.ends.pop(0))
            return Picture(MADE, "image/jpeg", *image_generation.SHAPES[shape], COST)
    model = Model()
    model.asked, model.ends = [], []
    monkeypatch.setattr(image_generation, "create", model.create)
    return model


def scripted(store, *steps):
    """A run whose first steps call create_image with ``steps``."""
    script = Audit(tool_steps=len(steps), step_tools={i: "create_image" for i in range(len(steps))},
                   step_args=dict(enumerate(steps)), live={})
    script.live.update(anthropic=replies(script, "anthropic", go), openai=replies(script, "openai", go))
    return audit_loop(store, script), script


def results(loop):
    return [json.loads(m["content"]) for m in loop.messages if m.get("role") == "tool"]


def receipts(store):
    return [data for data in store.db.documents.values() if isinstance(data, dict) and data.get("service") == "image"]


def upload(store, chat, raw, mime="image/jpeg", uid=UID):
    return AgentFiles(store.db).save(uid, chat, raw=raw, name="photo.jpg", mime=mime,
                                     extraction={"status": "ready", "parts": [], "warnings": []},
                                     cancellation=ProviderCancellation())


def test_a_made_picture_is_a_file_of_the_chat_booked_at_its_cost(store, model):
    loop, script = scripted(store, {"description": "A red bicycle at the sea", "shape": "3:2"},
                            {"description": "A blue one"})
    events = list(loop.run())
    first, second = results(loop)
    assert (first["status"], first["picture"], first["width"], first["height"]) == ("created", "i1", 1264, 848)
    assert second["picture"] == "i2" and "above the text of your answer" in first["note"]
    assert [(prompt, shape) for prompt, shape, _ in model.asked] == [("A red bicycle at the sea", "3:2"), ("A blue one", "1:1")]
    kept = {file["id"]: file for file in AgentFiles(store.db).list(UID, loop.chat_id)}
    file = kept[first["file"]]
    assert (file["kind"], file["turn_id"], file["mime"], file["name"]) == (
        "made_image", loop.turn_id, "image/jpeg", "A red bicycle at the sea.jpg")
    assert file["origin"] == {"source": "made", "ref": "i1", "caption": "A red bicycle at the sea"}
    booked = receipts(store)
    assert [data["quota_charged"] for data in booked] == [micro_eur(COST)] * 2
    assert {data["operation"] for data in booked} == {"image"}
    # Its place is there from the call on, before the picture is.
    steps = [e for e in events if e.get("type") == "activity" and e.get("name") == "create_image"]
    running = [e for e in steps if e["status"] == "running" and e.get("picture") == "i1"]
    assert running and (running[-1]["width"], running[-1]["height"]) == (1264, 848)
    done = next(e for e in steps if e["status"] == "succeeded")
    assert (done["id"], done["picture"], done["width"]) == (running[-1]["id"], "i1", 1264)
    assert len([e for e in events if e.get("type") == "resources"]) == 2
    turn = saved(store, loop)
    assert turn["made_images"] == 2 and share_snapshots.made_images(turn) == 2


def test_the_reviewers_learn_what_the_picture_is_and_the_review_ends(store, model):
    loop, script = scripted(store, {"description": "A red bicycle"})
    list(loop.run())
    assert saved(store, loop)["agent_review"]["status"] == "succeeded"
    brief = json.dumps(script.prompts["openai"])
    assert "create_image has an image model make or change a picture" in brief
    [entry] = [entry for entry, _ in loop.work_log.entries_after(0)
               if entry["kind"] == "tool" and entry.get("name") == "create_image"]
    assert entry["data"] == "app"


def test_an_attached_photo_and_a_made_picture_are_templates(store, model):
    loop, script = scripted(store, {"description": "Make the sky pink", "pictures": ["f" * 32]})
    mine = upload(store, loop.chat_id, photo())
    script.step_args[0]["pictures"] = [mine["id"]]
    list(loop.run())
    [(_, shape, [sent])] = model.asked
    # The shape is the photo's, upright, and its place stays here.
    assert shape == "2:3" and b"PhoneMaker" not in sent
    with Image.open(io.BytesIO(sent)) as image:
        assert max(image.size) <= image_generation.TEMPLATE_SIDE
    [result] = results(loop)
    maker = loop.image_maker
    [made] = maker._templates([result["file"]])
    assert Image.open(io.BytesIO(made)).size == (1024, 1024)


def test_only_a_picture_of_this_chat_is_a_template(store, model):
    other = store.create_chat(UID, execution_mode="agent")["id"]
    foreign = upload(store, other, photo())
    loop, script = scripted(store, {"description": "Change it", "pictures": [foreign["id"]]})
    list(loop.run())
    [refused] = results(loop)
    assert "no readable file" in refused["error"] and "no other picture file" in refused["error"]
    assert not model.asked and not receipts(store)


def test_a_wrong_picture_id_is_answered_with_the_ones_there_are(store, model):
    loop, script = scripted(store, {"description": "Change it", "pictures": ["f" * 32]})
    own = upload(store, loop.chat_id, photo())
    list(loop.run())
    [refused] = results(loop)
    assert own["id"] in refused["error"] and not model.asked and not receipts(store)


def test_a_file_that_is_no_picture_ends_in_words(store, model):
    loop, script = scripted(store, {"description": "Change it", "pictures": ["f" * 32]})
    script.step_args[0]["pictures"] = [upload(store, loop.chat_id, b"%PDF-1.7", "application/pdf")["id"]]
    list(loop.run())
    [result] = results(loop)
    assert (result["status"], result["code"]) == ("failed", "template") and not model.asked


@pytest.mark.parametrize("code", ["refused", "timeout", "busy", "unavailable", "failed"])
def test_a_call_without_a_picture_costs_nothing_and_the_answer_goes_on(store, model, code):
    model.ends = [code]
    loop, _ = scripted(store, {"description": "Something"})
    events = list(loop.run())
    [result] = results(loop)
    assert (result["status"], result["code"], result["reason"]) == ("failed", code, agent_images.REASONS[code])
    assert result["note"] == agent_images.NOTHING
    assert not receipts(store) and not AgentFiles(store.db).list(UID, loop.chat_id)
    end = [e for e in events if e.get("type") == "activity" and e.get("name") == "create_image"][-1]
    assert (end["outcome"], end["code"], end["picture"]) == ("failed", code, "i1")
    turn = saved(store, loop)
    assert turn["status"] == "completed" and "made_images" not in turn


def test_without_enough_of_the_day_left_nothing_is_asked(store, model, monkeypatch):
    needed = micro_eur(image_generation.NEEDED_NANOS)
    monkeypatch.setattr(agent_quota, "remaining_allowance", lambda db, uid: needed - 1)
    loop, _ = scripted(store, {"description": "A boat"})
    list(loop.run())
    [result] = results(loop)
    assert result["code"] == "allowance_reached" and "00:00 UTC" in result["reason"] and not model.asked
    assert "picture" not in result


def test_too_close_to_the_answers_deadline_nothing_is_asked(store, model):
    loop, _ = scripted(store, {"description": "A boat"})
    left = [agent_images.MIN_SECONDS - 1]
    loop.answer_time_left = lambda: left[0]
    assert loop.image_maker._refusal() == "time"
    list(loop.run())
    [result] = results(loop)
    assert (result["code"], result["reason"]) == ("time", agent_images.REASONS["time"])
    assert not model.asked and not receipts(store)
    left[0] = agent_images.MIN_SECONDS
    assert loop.image_maker._refusal() is None


def test_a_message_makes_a_few_pictures_and_tries_a_few_times(store, model):
    limit = agent_images.IMAGES_PER_MESSAGE
    loop, _ = scripted(store, *({"description": f"Boat {n}"} for n in range(limit + 1)))
    list(loop.run())
    assert [r.get("code") for r in results(loop)] == [None] * limit + ["limit"] and len(model.asked) == limit
    loop, _ = scripted(store, {"description": "A boat"})
    maker = loop.image_maker
    maker.calls = agent_images.CALLS_PER_MESSAGE
    assert maker._refusal() == "calls"
    # What is being made counts, though it is on no account yet.
    maker.calls, maker.open = 0, limit
    assert maker._refusal() == "limit"


def test_a_stop_during_the_picture_books_nothing(store, model, monkeypatch):
    loop, _ = scripted(store, {"description": "A boat"})

    def stopped(prompt, *, cancellation, **_):
        loop.cancellation.cancel()
        cancellation.raise_if_cancelled()
        raise AssertionError("the call ends with the run")
    monkeypatch.setattr(image_generation, "create", stopped)
    with pytest.raises(ProviderCancelled):
        list(loop.run())
    assert not receipts(store) and not AgentFiles(store.db).list(UID, loop.chat_id)


def test_the_pictures_go_with_their_chat(store, model):
    loop, _ = scripted(store, {"description": "A boat"})
    list(loop.run())
    files = AgentFiles(store.db)
    [file] = files.list(UID, loop.chat_id)
    assert files.download(UID, loop.chat_id, file["id"])[1] == MADE
    files.cleanup_chat(UID, loop.chat_id)
    assert not files.list(UID, loop.chat_id)


def test_a_full_store_is_said_before_anything_is_paid(store, model):
    loop, _ = scripted(store, {"description": "A boat"}, {"description": "A ship"})
    AgentFiles(store.db).quota_ref(UID).set({"count": MAX_FILES, "bytes": 1})
    list(loop.run())
    for result in results(loop):
        assert (result["code"], result["note"]) == ("storage", agent_images.NOTHING)
        assert "Delete old files" in result["reason"]
    assert not model.asked and not receipts(store)
    turn = saved(store, loop)
    assert turn["status"] == "completed" and "made_images" not in turn


def test_a_paid_picture_that_was_not_kept_is_no_picture_of_the_answer(store, model, monkeypatch):
    def broken(*_):
        raise RuntimeError("the store is away")
    loop, _ = scripted(store, {"description": "A boat"})
    monkeypatch.setattr(PrivateObjects, "put", broken)
    list(loop.run())
    assert "error" in results(loop)[0] and len(receipts(store)) == 1
    assert not AgentFiles(store.db).list(UID, loop.chat_id) and "made_images" not in saved(store, loop)


def test_the_tool_is_off_by_configuration_and_beside_google_and_side_questions(store, monkeypatch):
    assert "create_image" in audit_loop(store, Audit()).registry.tools
    monkeypatch.setenv("IMAGE_GENERATION", "0")
    assert "create_image" not in audit_loop(store, Audit()).registry.tools


def test_a_picture_is_named_after_its_description():
    assert agent_images.file_name("Ein rotes Fahrrad, am Meer: bei Nacht und Nebel auf dem Deich") == \
        "Ein rotes Fahrrad am Meer bei Nacht.jpg"
    assert agent_images.file_name("../../?!") == "Picture.jpg"


@pytest.mark.parametrize("temporary", [False, True])
def test_a_deleted_chat_takes_its_pictures_along(store, model, tmp_path, temporary):  # noqa: F811
    loop, _ = scripted(store, {"description": "A boat"})
    store._chat_ref(UID, loop.chat_id).update({"temporary": temporary})
    list(loop.run())
    stored = [path for path in tmp_path.rglob("*") if path.is_file()]
    assert stored
    store.delete_chat(UID, loop.chat_id)
    assert [path for path in stored if path.exists()] == []


def test_a_short_outage_while_it_is_saved_does_not_lose_a_paid_picture(store, model, monkeypatch):
    """The agent made it anew, and the user paid for both."""
    from google.api_core.exceptions import ServiceUnavailable
    from app.services import agent_delegation
    monkeypatch.setattr(agent_delegation, "RECEIPT_RETRY_SECONDS", .001)
    save, refused = AgentFiles.save, [1, 1]

    def away(self, *args, **kwargs):
        if refused:
            refused.pop()
            raise ServiceUnavailable("away")
        return save(self, *args, **kwargs)
    monkeypatch.setattr(AgentFiles, "save", away)
    loop, _ = scripted(store, {"description": "A red bicycle"})
    list(loop.run())
    [result] = results(loop)
    assert result["status"] == "created" and len(model.asked) == len(receipts(store)) == 1
    assert [file["id"] for file in AgentFiles(store.db).list(UID, loop.chat_id)] == [result["file"]]
