"""Anonymous setup counts. Each counter belongs to one UTC day and system."""
from datetime import date, datetime, timedelta, timezone
from typing import Literal, get_args

from google.cloud import firestore
from pydantic import BaseModel, ConfigDict, model_validator

System = Literal["mac", "windows", "linux", "mobile", "other"]
Step = Literal["opened", "plan_chosen", "download", "line", "computer_connected",
               "access_decided", "provider_ready", "setup_done", "first_answer"]
Failure = Literal["pairing", "access", "provider", "models", "offline", "limit", "download", "unknown"]


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    system: System
    step: Step
    error: Failure | None = None

    @model_validator(mode="after")
    def unfinished_exit(self):
        if self.error and self.step in ("setup_done", "first_answer"):
            raise ValueError("A completed setup cannot have an exit")
        return self


def _document(db, day: date):
    return db.collection("ops_metrics").document(f"connect-{day.isoformat()}")


def record(db, event: Event):
    one = firestore.Increment(1)
    counter = ({"exits": {event.step: {event.error: one}}} if event.error
               else {"steps": {event.step: one}})
    _document(db, datetime.now(timezone.utc).date()).set({event.system: counter}, merge=True)


def recent(db, *, today=None):
    """Leave a missing measurement absent, also when the document is partial."""
    today = today or datetime.now(timezone.utc).date()
    totals = {}

    def add(value, *path):
        if type(value) is not int or value < 0:
            return
        target = totals
        for key in path[:-1]:
            target = target.setdefault(key, {})
        target[path[-1]] = target.get(path[-1], 0) + value

    def fields(row, key):
        value = row.get(key) if isinstance(row, dict) else None
        return value if isinstance(value, dict) else {}

    for snapshot in db.get_all([_document(db, today - timedelta(days=i)) for i in range(14)]):
        if not snapshot.exists:
            continue
        data = snapshot.to_dict()
        for system in get_args(System):
            row = fields(data, system)
            for step in get_args(Step):
                add(fields(row, "steps").get(step), system, "steps", step)
                for error, value in fields(fields(row, "exits"), step).items():
                    if step not in ("setup_done", "first_answer") and error in get_args(Failure):
                        add(value, system, "exits", step, error)
    return totals
