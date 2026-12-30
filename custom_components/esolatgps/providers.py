"""Pure HTTP provider clients, types, and prayer-time formatting helpers."""
from __future__ import annotations

from datetime import datetime
import logging
import re
from typing import Any, TypedDict

import aiohttp
from homeassistant.util import dt as dt_util

from .const import (
    ALADHAN_URL,
    ESOLAT_HIJRI_URL,
    HIJRI_MONTHS,
    NOMINATIM_REVERSE_URL,
    NOMINATIM_UA,
    WAKTUSOLAT_ZONE_URL,
)

_LOGGER = logging.getLogger(__name__)


class GeoResult(TypedDict):
    """Normalized reverse-geocoding result from Nominatim."""

    name: str | None
    state: str | None
    country: str | None
    country_code: str | None


class LocationPrayerData(TypedDict):
    """Coordinator payload for one tracked person or zone.home."""

    state: str
    attributes: dict[str, Any]


class ZoneDiag(TypedDict):
    """Diagnostics summary for one active JAKIM zone."""

    fetched: datetime | None
    negeri: str | None
    daerah: str | None
    month: str
    days: int
    locations: list[str]
    map_version: str | None


class AladhanDiag(TypedDict):
    """Diagnostics summary for Aladhan fallback usage."""

    fetched: datetime
    areas: int
    timezones: list[str]
    methods: list[str]
    locations: list[str]


class CoordinatorDiag(TypedDict):
    """Coordinator diagnostics structure exposed to diagnostic sensors."""

    zones: dict[str, ZoneDiag]
    aladhan: AladhanDiag | None


class HttpProviderError(Exception):
    """Non-200 HTTP response from an upstream prayer-time provider."""

    def __init__(self, status: int, body: str) -> None:
        super().__init__(f"HTTP {status}")
        self.status = status
        self.body = body


def sanitize_error(error: Any) -> str:
    """Sanitize error text so raw query URLs with coordinates are never exposed."""
    msg = str(error)
    msg = re.sub(r'([?&](?:lat(?:itude)?|lon(?:gitude)?)=)[^&\s"\']+', r"\1[REDACTED]", msg)
    msg = re.sub(r'(https?://[^\s?]+)\?[^\s"\']+', r"\1", msg)
    return msg


def format_local_12h(local_dt: datetime) -> str:
    """Format a localized datetime as 12-hour clock string without leading zero."""
    return local_dt.strftime("%I:%M %p").lstrip("0")


def format_local_24h(local_dt: datetime) -> str:
    """Format a localized datetime as HH:MM:SS."""
    return local_dt.strftime("%H:%M:%S")


def build_prayer_times_payload(local_times: dict[str, datetime]) -> dict[str, str]:
    """Expand localized prayer datetimes into UTC ISO, 12-hour, and 24-hour attributes."""
    payload: dict[str, str] = {}
    for key, local_dt in local_times.items():
        payload[key] = local_dt.astimezone(dt_util.UTC).isoformat()
        payload[f"{key}_12h"] = format_local_12h(local_dt)
        payload[f"{key}_24h"] = format_local_24h(local_dt)
    return payload


async def async_fetch_hijri_date(session: aiohttp.ClientSession) -> str:
    """Fetch today's Hijri date string from e-solat.gov.my, or 'unavailable'."""
    params = {
        "r": "esolatApi/tarikhtakwim",
        "period": "today",
        "datetype": "miladi",
    }
    try:
        async with session.get(
            ESOLAT_HIJRI_URL, params=params, timeout=aiohttp.ClientTimeout(total=15)
        ) as response:
            if response.status != 200:
                _LOGGER.warning("Failed to fetch Hijri date: HTTP %s", response.status)
                return "unavailable"
            data = await response.json()
            hijri_date = next(iter(data["takwim"].values()))
            parts = hijri_date.split("-")
            day = parts[2]
            month_number = int(parts[1]) - 1
            year = parts[0]
            return f"{day} {HIJRI_MONTHS[month_number]} {year}"
    except aiohttp.ClientError as err:
        _LOGGER.warning("Client error fetching Hijri date: %s", sanitize_error(err))
        return "unavailable"
    except (KeyError, ValueError, TypeError, IndexError, TimeoutError) as err:
        _LOGGER.warning("Unexpected error fetching Hijri date: %s", sanitize_error(err))
        return "unavailable"


async def async_fetch_waktusolat_month(
    session: aiohttp.ClientSession, zone: str, year: int, month: int
) -> dict[str, Any]:
    """Fetch one JAKIM zone's monthly timetable from waktusolat.app."""
    url = WAKTUSOLAT_ZONE_URL.format(zone=zone)
    # Always name the month: without it waktusolat.app answers with its server's (UTC) month,
    # which is still last month between 00:00 and 08:00 MYT on the 1st.
    params = {"year": year, "month": month}
    async with session.get(
        url, params=params, timeout=aiohttp.ClientTimeout(total=15)
    ) as response:
        if response.status != 200:
            raise HttpProviderError(response.status, await response.text())
        return await response.json()


async def async_fetch_aladhan_timings(
    session: aiohttp.ClientSession, date_str: str, params: dict[str, Any]
) -> dict[str, Any]:
    """Fetch one day's prayer timings from api.aladhan.com."""
    async with session.get(
        f"{ALADHAN_URL}/{date_str}", params=params, timeout=aiohttp.ClientTimeout(total=15)
    ) as resp:
        resp.raise_for_status()
        payload = await resp.json()
        if payload.get("code") != 200:
            raise ValueError(f"Aladhan returned {payload.get('code')}: {payload.get('status')}")
        return payload["data"]


async def async_reverse_geocode(
    session: aiohttp.ClientSession, lat_r: float, lon_r: float
) -> GeoResult | None:
    """Query Nominatim for a rounded coordinate pair and normalize the address."""
    params = {"format": "json", "lat": lat_r, "lon": lon_r, "zoom": 14}
    try:
        async with session.get(
            NOMINATIM_REVERSE_URL,
            params=params,
            headers={"User-Agent": NOMINATIM_UA, "Accept-Language": "en"},
            timeout=aiohttp.ClientTimeout(total=4),
        ) as geo_response:
            if geo_response.status != 200:
                return None
            payload = await geo_response.json()
    except Exception as err:  # noqa: BLE001 — reverse geocode is best-effort and must never raise
        _LOGGER.debug("Reverse geocode failed for %s,%s: %s", lat_r, lon_r, sanitize_error(err))
        return None

    address = (payload or {}).get("address") or {}

    def _pick(*keys: str) -> str | None:
        return next((address[k] for k in keys if address.get(k)), None)

    locality = _pick("suburb", "quarter", "neighbourhood", "village", "hamlet", "town")
    area = _pick("district", "city", "town", "county", "state_district", "state", "region")
    parts = [p for p in (locality, area) if p]
    if len(parts) == 2 and parts[0] == parts[1]:
        parts = parts[:1]
    return {
        "name": ", ".join(parts) or address.get("country"),
        "state": address.get("state") or address.get("region"),
        "country": address.get("country"),
        "country_code": (address.get("country_code") or "").upper() or None,
    }
