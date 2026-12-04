"""Start time of a spraying, as the legal register asks for it (Reg. (EU) 2023/564, annex: "start time, where relevant").

The user gives the local time at the parcel; the operation keeps it as a UTC instant in
``startedAt`` and marks it with ``timeSource = "user"``. Without that mark the start time is
unknown, whatever ``startedAt`` holds (a noon stamp or the moment a button was pressed).
"""

from __future__ import annotations

import re
from datetime import date, datetime, time, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

TIME_SOURCE_ATTR = "timeSource"  # term already in the platform @context
USER_TIME = "user"
_TZ_TERMS = ("timeZone", "nkz:timeZone", "https://nkz-os.org/ns/timeZone")
_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


class SprayTimeError(Exception):
    def __init__(self, code: str, detail: str, status: int = 422):
        super().__init__(detail)
        self.code, self.detail, self.status = code, detail, status


def parse_start_time(raw) -> time | None:
    """``"HH:MM"`` (00:00-23:59) as a time; None when absent or empty."""
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None
    if not isinstance(raw, str) or not _HHMM.match(raw.strip()):
        raise SprayTimeError("invalid_start_time", "startTime must be HH:MM, from 00:00 to 23:59")
    hours, minutes = raw.strip().split(":")
    return time(int(hours), int(minutes))


def _value(attr):
    return attr.get("value") if isinstance(attr, dict) else attr


def parcel_zone_name(parcel: dict | None) -> str | None:
    """The parcel's IANA time zone when it is set and usable, else None."""
    try:
        return parcel_zone(parcel).key
    except SprayTimeError:
        return None


def parcel_zone(parcel: dict | None) -> ZoneInfo:
    """The parcel's IANA time zone; a start time is never kept in UTC by default."""
    raw = next((_value(parcel[t]) for t in _TZ_TERMS if parcel and t in parcel), None)
    if not isinstance(raw, str) or not raw.strip():
        raise SprayTimeError("parcel_timezone_missing", "the parcel has no time zone: set it or record without a start time")
    try:
        return ZoneInfo(raw.strip())
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise SprayTimeError("parcel_timezone_invalid", f"the parcel time zone is not usable: {exc}") from exc


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def start_instants(day: date, start: time, zone: ZoneInfo, now: datetime | None = None) -> tuple[str, str]:
    """(startedAt, endedAt) for a spraying started at ``start`` local time on ``day``.

    endedAt is the later of startedAt and the noon stamp of the day, so the start never
    comes after the end; readers that need the legal day use startedAt in the parcel zone."""
    started = datetime.combine(day, start, tzinfo=zone)
    if started > (now or datetime.now(timezone.utc)):
        raise SprayTimeError("future_date", "the start time cannot be in the future", status=409)
    noon = datetime.combine(day, time(12), tzinfo=timezone.utc)
    return _iso(started), _iso(max(started, noon))
