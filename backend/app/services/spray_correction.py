"""What a correction of a completed spraying changes: the request checked, and compared with what is stored.

Pure rules, no I/O but the crop reader passed in. Fields are set or replaced, never removed.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time
from typing import Any, Awaitable, Callable, Optional
from zoneinfo import ZoneInfo

from .record_types import (
    RecordError, TEXT_MAX, _empty, _number, _round, _text, phenological_stage, read_phenological_stage, spray_unit,
)
from .spray_time import (
    TIME_SOURCE_ATTR, USER_TIME, SprayTimeError, _attr_text, is_user_time, local_name, operation_day, parse_start_time,
    start_instants,
)

REASON_MAX = 300
# Given together or not at all: a name with another product's number, or a dose in another unit, is a false fact.
PAIRS = (("productName", "productRegistryRef"), ("productRate", "productRateUnit"))
_RECORD_ORDER = re.compile(r"^REG-\d{4}-\d{2}-\d{2}$")


@dataclass
class Request:
    """The checked fields of a correction; None (or absent) = not given."""

    attrs: dict = field(default_factory=dict)
    day: Optional[date] = None
    start: Optional[time] = None
    crop: Optional[str] = None

    def __bool__(self) -> bool:
        return bool(self.attrs or self.day or self.start or self.crop)


@dataclass
class Changes:
    """``log``: field -> (old, new); ``update``: the NGSI-LD attributes to write."""

    log: dict = field(default_factory=dict)
    update: dict = field(default_factory=dict)


def parse(body: dict) -> Request:
    """RecordError / SprayTimeError when a given field is not usable."""
    out = Request()
    for pair in PAIRS:
        given = [f for f in pair if not _empty(body.get(f))]
        if given and len(given) != len(pair):
            raise RecordError("fields_go_together", f"{' and '.join(pair)} are corrected together")
    for name in ("productName", "productRegistryRef", "target"):
        value = _text(name, body.get(name), required=False)
        if value:
            out.attrs[name] = value
    if not _empty(body.get("productRate")):
        out.attrs["productRate"] = _round(_number("productRate", body["productRate"]))
        out.attrs["productRateUnit"] = spray_unit(body["productRateUnit"])
    if not _empty(body.get("treatedAreaHa")):
        out.attrs["treatedAreaHa"] = _round(_number("treatedAreaHa", body["treatedAreaHa"]))
    out.attrs.update(phenological_stage(body))
    if not _empty(body.get("date")):
        try:
            out.day = date.fromisoformat(str(body["date"]))
        except ValueError:
            raise RecordError("invalid_date", "date must be YYYY-MM-DD")
    out.start = parse_start_time(body.get("startTime"))
    if not _empty(body.get("crop_id")):
        if not isinstance(body["crop_id"], str) or len(body["crop_id"]) > TEXT_MAX:
            raise RecordError("crop_not_standing", "crop_id must be a crop standing on the day of the treatment")
        out.crop = body["crop_id"].strip()
    return out


def _plain(attr: Any) -> Any:
    while isinstance(attr, dict):
        nested = next((attr[k] for k in ("value", "object", "@value") if k in attr), None)
        if nested is None:
            return None
        attr = nested
    return attr


def stored_value(entity: dict, name: str) -> Any:
    """A stored attribute under any of its spellings, or None."""
    if name == "phenologicalStage":
        return read_phenological_stage(entity)
    terms = ("target", "targetPest") if name == "target" else (name,)  # targetPest: the legacy name
    for term in terms:
        for key, attr in entity.items():
            if isinstance(key, str) and local_name(key) == term and not _empty(_plain(attr)):
                return _plain(attr)
    return None


def _same(stored: Any, new: Any) -> bool:
    if isinstance(new, float):
        try:
            return float(stored) == new
        except (TypeError, ValueError):
            return False
    return stored == new


def treated_crop_of(entity: dict) -> Optional[str]:
    """The crop the operation links (the broker may answer it under the legacy alias, same IRI)."""
    for name in ("hasAgriCrop", "refAgriCrop"):
        value = _plain(entity.get(name))
        if isinstance(value, str) and value:
            return value
    return None


def _property(value: Any) -> dict:
    return {"type": "Property", "value": value}


def _moment(iso: str) -> dict:
    return _property({"@type": "DateTime", "@value": iso})


async def compute(entity: dict, request: Request, zone: Optional[ZoneInfo], today: date,
                  standing_on: Callable[[date], Awaitable[set]]) -> Changes:
    """The changes of a correction over the stored operation.

    ``standing_on(day)`` reads the crops standing on the parcel that day; called only when it is needed.
    """
    out = Changes()
    for name, value in request.attrs.items():
        stored = stored_value(entity, name)
        if not _same(stored, value):
            out.log[name] = (stored, value)
            out.update[name] = _property(value)

    stored_day = operation_day(entity, zone)
    day = request.day or (date.fromisoformat(stored_day) if stored_day else None)
    moved = request.day is not None and request.day.isoformat() != stored_day
    if moved and request.day > today:
        raise RecordError("future_date", "the day of the treatment cannot be in the future")
    stored_start = _stored_start(entity, zone)
    start = request.start or stored_start
    retimed = request.start is not None and request.start != stored_start
    if moved or retimed:
        if day is None:
            raise RecordError("invalid_date", "the treatment has no day: give it")
        if start is not None:
            if zone is None:
                raise SprayTimeError("parcel_timezone_missing", "the parcel has no usable time zone for a start time")
            started, ended = start_instants(day, start, zone)
            out.update[TIME_SOURCE_ATTR] = _property(USER_TIME)
        elif is_user_time(entity):  # its start time cannot be read: a noon stamp would pass for the user's
            raise SprayTimeError("parcel_timezone_missing", "the parcel has no usable time zone for the start time")
        else:
            started = ended = f"{day.isoformat()}T12:00:00Z"
        out.update["startedAt"], out.update["endedAt"] = _moment(started), _moment(ended)
        if moved:
            out.log["date"] = (stored_day, day.isoformat())
            if _RECORD_ORDER.match(str(stored_value(entity, "workOrder") or "")):  # it states the day of the record
                out.update["workOrder"] = _property(f"REG-{day.isoformat()}")
        if retimed:
            out.log["startTime"] = (stored_start.strftime("%H:%M") if stored_start else None, start.strftime("%H:%M"))

    stored_crop = treated_crop_of(entity)
    if request.crop and request.crop != stored_crop:
        if day is None or request.crop not in await standing_on(day):
            raise RecordError("crop_not_standing", "that crop does not stand on the day of the treatment")
        out.log["crop"] = (stored_crop, request.crop)
        out.update["hasAgriCrop"] = {"type": "Relationship", "object": request.crop}
    elif moved and stored_crop:
        # The treated crop must have been there. Without one (fallow, a margin) the day moves and
        # no crop is taken: the land situation of its record stays.
        standing = await standing_on(day)
        if stored_crop not in standing:
            raise RecordError(*(("crop_not_standing", "choose the crop treated: the stored one does not stand that day")
                                if standing else
                                ("no_crop_that_day", "no crop stands that day: withdraw it and record it again")))
    return out


def _stored_start(entity: dict, zone: Optional[ZoneInfo]) -> Optional[time]:
    """The start time the user gave, in the parcel's zone; None for a default stamp."""
    if zone is None or not is_user_time(entity):
        return None
    try:
        moment = datetime.fromisoformat(str(_attr_text(entity, "startedAt")).replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment.astimezone(zone).time().replace(second=0, microsecond=0)
