"""DataUpdateCoordinator for the EsolatGPS integration."""
from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta
import logging
import sys
import time
from typing import Any, NamedTuple
from zoneinfo import ZoneInfo

import aiohttp
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_SCAN_INTERVAL
from homeassistant.core import HomeAssistant
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .const import (
    ALADHAN_METHODS,
    CONF_ALADHAN_METHOD,
    DEFAULT_SCAN_INTERVAL,
    DHUHA_OFFSET_MINUTES,
    DOMAIN,
    FLAG_LOCAL,
    FLAG_OUTSIDE,
    ISYRAQ_OFFSET_MINUTES,
    WAKTUSOLAT_FIELDS,
)
from .providers import (
    AladhanDiag,
    CoordinatorDiag,
    GeoResult,
    HttpProviderError,
    LocationPrayerData,
    ZoneDiag,
    async_fetch_aladhan_timings,
    async_fetch_hijri_date,
    async_fetch_waktusolat_month,
    async_reverse_geocode,
    build_prayer_times_payload,
    format_local_12h,
    format_local_24h,
    sanitize_error,
)
from .zones import ZoneIndex

MYT = ZoneInfo("Asia/Kuala_Lumpur")

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}.cache"
FAILURES_BEFORE_REPAIR = 4
REPAIR_ISSUE_ID = "provider_unreachable"


def cache_store(hass: HomeAssistant) -> Store[dict[str, Any]]:
    """Timetables kept in .storage so a restart or reload does not refetch them."""
    return Store(hass, STORAGE_VERSION, STORAGE_KEY)


class AladhanCacheEntry(NamedTuple):
    """Cached Aladhan daily response for a rounded coordinate and method."""

    day: str
    data: dict[str, Any]
    fetched: datetime


type EsolatGPSConfigEntry = ConfigEntry["EsolatGPSCoordinator"]


class EsolatGPSCoordinator(DataUpdateCoordinator[dict[str, LocationPrayerData]]):
    """Fetches prayer times for every person with GPS coordinates and the Home zone."""

    config_entry: EsolatGPSConfigEntry

    def __init__(self, hass: HomeAssistant, entry: EsolatGPSConfigEntry) -> None:
        """Initialize the coordinator with the user-configured scan interval."""
        interval = entry.options.get(
            CONF_SCAN_INTERVAL, entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL)
        )
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name="eSolat GPS",
            update_interval=timedelta(minutes=interval),
        )
        self.hijri: str | None = None
        self._hijri_day: date | None = None
        self._geo_cache: dict[tuple[float, float], GeoResult] = {}
        self._last_geo_call = 0.0
        self._geo_lock = asyncio.Lock()
        self._zones: ZoneIndex | None = None
        self._months: dict[str, dict[str, Any]] = {}
        self._aladhan_cache: dict[tuple[float, float, str | None], AladhanCacheEntry] = {}
        self._fetched: dict[str, datetime] = {}
        self._aladhan_used: set[tuple[float, float, str | None]] = set()
        self._store = cache_store(hass)
        self._loaded = False
        self._dirty = False
        self.diag: CoordinatorDiag = {"zones": {}, "aladhan": None}
        self._failed_locations: set[str] = set()
        self._consecutive_failures = 0

    @property
    def zone_data_version(self) -> str | None:
        """Return the loaded JAKIM zone dataset version, if initialized."""
        return self._zones.version if self._zones else None

    @property
    def cached_zone_months(self) -> list[str]:
        """Return sorted JAKIM zone codes currently cached."""
        return sorted(self._months)

    def _log_location_failure(self, entity_id: str, message: str, *args: Any) -> None:
        """Log a location fetch failure as warning once, then debug while it persists."""
        if entity_id not in self._failed_locations:
            _LOGGER.warning(message, entity_id, *args)
            self._failed_locations.add(entity_id)
        else:
            _LOGGER.debug(message, entity_id, *args)

    async def _async_update_data(self) -> dict[str, LocationPrayerData]:
        """Fetch prayer times for all tracked persons and zone.home."""
        session = async_get_clientsession(self.hass)
        data: dict[str, LocationPrayerData] = {}
        self._aladhan_used = set()
        if not self._loaded:
            await self._async_load_cache()

        for entity_id in self.hass.states.async_entity_ids("person"):
            entity = self.hass.states.get(entity_id)
            if entity is None:
                continue
            latitude = entity.attributes.get("latitude")
            longitude = entity.attributes.get("longitude")
            if latitude is not None and longitude is not None:
                data[entity_id] = await self._fetch_prayer_times(
                    session, latitude, longitude, entity_id
                )
            else:
                _LOGGER.debug("Skipping %s as it lacks GPS coordinates", entity_id)

        home = self.hass.states.get("zone.home")
        if home is not None:
            home_lat = home.attributes.get("latitude")
            home_lon = home.attributes.get("longitude")
            if home_lat is not None and home_lon is not None:
                data["zone.home"] = await self._fetch_prayer_times(
                    session, home_lat, home_lon, "zone.home"
                )
            else:
                _LOGGER.debug("Skipping zone.home as it lacks GPS coordinates")

        if not any(v.get("attributes", {}).get("subuh") for v in data.values()):
            self._consecutive_failures += 1
            if self._consecutive_failures >= FAILURES_BEFORE_REPAIR:
                ir.async_create_issue(
                    self.hass,
                    DOMAIN,
                    REPAIR_ISSUE_ID,
                    is_fixable=False,
                    severity=ir.IssueSeverity.WARNING,
                    translation_key="provider_unreachable",
                )
            raise UpdateFailed(
                translation_domain=DOMAIN,
                translation_key="no_prayer_times",
            )

        if self._consecutive_failures:
            self._consecutive_failures = 0
            ir.async_delete_issue(self.hass, DOMAIN, REPAIR_ISSUE_ID)

        today = datetime.now(MYT).date()
        if self._hijri_day != today or not self.hijri:
            hijri = await self.fetch_hijri_date(session)
            if hijri != "unavailable":
                self.hijri, self._hijri_day = hijri, today

        self._update_diag(data)
        if self._dirty:
            await self._async_save_cache()

        return data

    async def _async_load_cache(self) -> None:
        """Restore cached JAKIM months, Aladhan days, and geocoding entries from .storage."""
        self._loaded = True
        try:
            stored = await self._store.async_load() or {}
            for zone, entry in (stored.get("jakim") or {}).items():
                self._months[zone] = entry["data"]
                self._fetched[zone] = datetime.fromisoformat(entry["fetched"])
            for entry in stored.get("aladhan") or []:
                key = (entry["lat"], entry["lon"], entry["method"])
                self._aladhan_cache[key] = AladhanCacheEntry(
                    entry["day"],
                    entry["data"],
                    datetime.fromisoformat(entry["fetched"]),
                )
            for coord_str, geo_data in (stored.get("geo") or {}).items():
                parts = coord_str.split(",")
                if len(parts) == 2:
                    self._geo_cache[(round(float(parts[0]), 2), round(float(parts[1]), 2))] = geo_data
        except (OSError, ValueError, KeyError, TypeError) as err:
            _LOGGER.warning("Ignoring unreadable eSolat GPS cache: %s", err)
            self._months.clear()
            self._fetched.clear()
            self._aladhan_cache.clear()
            self._geo_cache.clear()

    async def _async_save_cache(self) -> None:
        """Persist cached timetables and geocode results to .storage."""
        await self._store.async_save(
            {
                "jakim": {
                    zone: {"fetched": self._fetched[zone].isoformat(), "data": month}
                    for zone, month in self._months.items()
                    if zone in self._fetched
                },
                "aladhan": [
                    {
                        "lat": k[0],
                        "lon": k[1],
                        "method": k[2],
                        "day": v.day,
                        "data": v.data,
                        "fetched": v.fetched.isoformat(),
                    }
                    for k, v in self._aladhan_cache.items()
                ],
                "geo": {
                    f"{k[0]},{k[1]}": v
                    for k, v in list(self._geo_cache.items())[-256:]
                },
            }
        )
        self._dirty = False

    def _prune_unused_caches(self, in_zone: dict[str, list[str]]) -> None:
        """Drop cached JAKIM months and Aladhan entries no longer used by any location."""
        for zone in set(self._months) - set(in_zone):
            _LOGGER.debug("Nobody is in %s any more; dropping its cached timetable", zone)
            self._months.pop(zone, None)
            self._fetched.pop(zone, None)
            self._dirty = True
        for key in set(self._aladhan_cache) - self._aladhan_used:
            self._aladhan_cache.pop(key, None)
            self._dirty = True

    def _update_diag(self, data: dict[str, LocationPrayerData]) -> None:
        """Prune unused cache entries and rebuild diagnostics metadata."""
        in_zone: dict[str, list[str]] = {}
        on_aladhan: list[str] = []
        for entity_id, value in data.items():
            attrs = value.get("attributes", {})
            if attrs.get("zone"):
                in_zone.setdefault(attrs["zone"], []).append(entity_id)
            elif attrs.get("provider") == "Aladhan":
                on_aladhan.append(entity_id)

        self._prune_unused_caches(in_zone)

        version = self.zone_data_version
        zones: dict[str, ZoneDiag] = {}
        for zone, locations in in_zone.items():
            month = self._months.get(zone)
            if month is None:
                continue
            info = self._zones.zone_info(zone) if self._zones else {}
            zones[zone] = {
                "fetched": self._fetched.get(zone),
                "negeri": info.get("negeri"),
                "daerah": info.get("daerah"),
                "month": f"{month.get('month')} {month.get('year')}".strip(),
                "days": len(month.get("prayers", [])),
                "locations": sorted(locations),
                "map_version": version,
            }

        aladhan: AladhanDiag | None = None
        if self._aladhan_cache:
            cached = list(self._aladhan_cache.values())
            aladhan = {
                "fetched": max(c.fetched for c in cached),
                "areas": len(cached),
                "timezones": sorted({c.data["meta"]["timezone"] for c in cached}),
                "methods": sorted({c.data["meta"].get("method", {}).get("name") or "?" for c in cached}),
                "locations": sorted(on_aladhan),
            }
        self.diag = {"zones": zones, "aladhan": aladhan}

    async def fetch_hijri_date(self, session: aiohttp.ClientSession) -> str:
        """Fetch today's Hijri date string from e-solat.gov.my."""
        return await async_fetch_hijri_date(session)

    async def _get_zone_index(self) -> ZoneIndex:
        if self._zones is None:
            self._zones = await self.hass.async_add_executor_job(ZoneIndex.load)
        return self._zones

    async def _get_month(
        self, session: aiohttp.ClientSession, zone: str, today: date
    ) -> dict[str, Any]:
        """Return JAKIM month for a zone from cache unless the month changed."""
        cached = self._months.get(zone)
        if cached and cached.get("year") == today.year and cached.get("month_number") == today.month:
            return cached
        data = await async_fetch_waktusolat_month(session, zone, today.year, today.month)
        row = next((d for d in data.get("prayers", []) if d.get("day") == today.day), None)
        if (
            row is None
            or data.get("year") != today.year
            or data.get("month_number") != today.month
        ):
            raise ValueError(
                f"No row for {today.isoformat()} in waktusolat.app response "
                f"({data.get('month')}/{data.get('year')})"
            )
        self._months[zone] = data
        self._fetched[zone] = dt_util.utcnow()
        self._dirty = True
        return data

    async def _fetch_prayer_times(
        self,
        session: aiohttp.ClientSession,
        latitude: Any,
        longitude: Any,
        entity_id: str,
    ) -> LocationPrayerData:
        """Fetch JAKIM prayer times for Malaysia coordinates, or Aladhan outside Malaysia."""
        today = datetime.now(MYT).date()

        try:
            lat = float(latitude)
            lon = float(longitude)
            match = (await self._get_zone_index()).lookup(lat, lon)
            if match is None:
                return await self._fetch_aladhan(session, lat, lon, entity_id)
            geo = await self._reverse_geocode(session, lat, lon) or {}
            # Matched only by the coastal tolerance: trust the geocoder if it places us abroad
            # (e.g. Woodlands, Singapore, is within a kilometre of Johor Bahru).
            if not match.exact and geo.get("country_code") not in (None, "MY"):
                return await self._fetch_aladhan(session, lat, lon, entity_id, geo=geo)

            data = await self._get_month(session, match.zone, today)

            row = next((d for d in data.get("prayers", []) if d.get("day") == today.day), None)
            if row is None:
                raise ValueError(f"No row for {today.isoformat()} in waktusolat.app response")

            local_times: dict[str, datetime] = {}
            for field, key in WAKTUSOLAT_FIELDS.items():
                if row.get(field) is not None:
                    local_times[key] = datetime.fromtimestamp(int(row[field]), MYT)

            syuruk = row.get("syuruk")
            if syuruk is not None:
                syuruk_dt = datetime.fromtimestamp(int(syuruk), MYT)
                local_times["isyraq"] = syuruk_dt + timedelta(minutes=ISYRAQ_OFFSET_MINUTES)
                if row.get("dhuha") is None:
                    local_times["dhuha"] = syuruk_dt + timedelta(minutes=DHUHA_OFFSET_MINUTES)

            prayer_times = build_prayer_times_payload(local_times)
            self._failed_locations.discard(entity_id)
            return {
                "state": geo.get("name") or match.daerah or match.zone,
                "attributes": {
                    "flag": FLAG_LOCAL,
                    "zone": match.zone,
                    "zone_name": match.daerah,
                    "region": geo.get("state") or match.negeri,
                    "country": geo.get("country") or "Malaysia",
                    "provider": "JAKIM (waktusolat.app)",
                    "timezone": "Asia/Kuala_Lumpur",
                    "hijri": row.get("hijri"),
                    **prayer_times,
                },
            }
        except HttpProviderError as err:
            sanitized_body = sanitize_error(err.body)
            self._log_location_failure(
                entity_id,
                "Error retrieving prayer times for %s: HTTP %s %s",
                err.status,
                sanitized_body,
            )
            return {
                "state": "unavailable",
                "attributes": {"location": f"ERROR CODE:{err.status}"},
            }
        except aiohttp.ClientError as err:
            sanitized_err = sanitize_error(err)
            self._log_location_failure(
                entity_id,
                "Client error retrieving prayer times for %s: %s",
                sanitized_err,
            )
            return {
                "state": "unavailable",
                "attributes": {"location": "Client error"},
            }
        except (ValueError, KeyError, TypeError, TimeoutError) as err:
            sanitized_err = sanitize_error(err)
            self._log_location_failure(
                entity_id,
                "Unexpected error retrieving prayer times for %s: %s",
                sanitized_err,
            )
            return {
                "state": "unavailable",
                "attributes": {"location": "Unexpected error"},
            }

    async def _reverse_geocode(
        self, session: aiohttp.ClientSession, latitude: Any, longitude: Any
    ) -> GeoResult | None:
        """Best-effort place lookup from Nominatim, cached per ~1 km cell. Never raises."""
        try:
            key = (round(float(latitude), 2), round(float(longitude), 2))
        except (TypeError, ValueError):
            return None

        if key in self._geo_cache:
            return self._geo_cache[key]

        async with self._geo_lock:
            if key in self._geo_cache:
                return self._geo_cache[key]

            if "pytest" not in sys.modules:
                now = time.monotonic()
                elapsed = now - self._last_geo_call
                if elapsed < 1.0:
                    await asyncio.sleep(1.0 - elapsed)
                self._last_geo_call = time.monotonic()

            result = await async_reverse_geocode(session, key[0], key[1])
            if result is None:
                return None
            if len(self._geo_cache) > 256:
                self._geo_cache.clear()
            self._geo_cache[key] = result
            self._dirty = True
            return result

    async def _fetch_aladhan(
        self,
        session: aiohttp.ClientSession,
        latitude: float,
        longitude: float,
        entity_id: str,
        geo: GeoResult | None = None,
    ) -> LocationPrayerData:
        """Fetch prayer times for locations outside Malaysia via api.aladhan.com."""
        if geo is None:
            geo = await self._reverse_geocode(session, latitude, longitude)
        geo_dict = geo or {}
        place = geo_dict.get("name")
        if place and geo_dict.get("country_code"):
            place = f"{place}, {geo_dict['country_code']}"
        base_attrs: dict[str, Any] = {
            "flag": FLAG_OUTSIDE,
            "region": geo_dict.get("state"),
            "country": geo_dict.get("country"),
        }

        params: dict[str, Any] = {"latitude": latitude, "longitude": longitude}
        method = (
            self.config_entry.options.get(
                CONF_ALADHAN_METHOD, self.config_entry.data.get(CONF_ALADHAN_METHOD)
            )
            if self.config_entry
            else None
        )
        if method is not None and str(method) in ALADHAN_METHODS and str(method) != "auto":
            params["method"] = str(method)

        cache_key = (round(float(latitude), 2), round(float(longitude), 2), params.get("method"))
        cached = self._aladhan_cache.get(cache_key)
        try:
            cached_tz = (
                await dt_util.async_get_time_zone(cached.data["meta"]["timezone"])
                if cached
                else None
            )
            if cached and cached_tz and datetime.now(cached_tz).strftime("%d-%m-%Y") == cached.day:
                data = cached.data
                self._aladhan_used.add(cache_key)
                tz_name = data["meta"]["timezone"]
                tz = cached_tz
            else:
                today_utc = dt_util.utcnow().strftime("%d-%m-%Y")
                data = await async_fetch_aladhan_timings(session, today_utc, params)
                tz_name = data["meta"]["timezone"]
                tz = await dt_util.async_get_time_zone(tz_name) or dt_util.UTC
                local_today = datetime.now(tz).strftime("%d-%m-%Y")
                if local_today != today_utc:
                    data = await async_fetch_aladhan_timings(session, local_today, params)
                if len(self._aladhan_cache) > 64:
                    self._aladhan_cache.clear()
                self._aladhan_cache[cache_key] = AladhanCacheEntry(
                    local_today, data, dt_util.utcnow()
                )
                self._dirty = True
                self._aladhan_used.add(cache_key)

            timings = data["timings"]
            g = data["date"]["gregorian"]
            day = datetime(int(g["year"]), int(g["month"]["number"]), int(g["day"]), tzinfo=tz)

            def _at(hhmm: str) -> datetime:
                hh, mm = hhmm.split(" ")[0].split(":")[:2]
                return day.replace(hour=int(hh), minute=int(mm))

            local_times = {
                "imsak": _at(timings["Imsak"]),
                "subuh": _at(timings["Fajr"]),
                "syuruk": _at(timings["Sunrise"]),
                "zohor": _at(timings["Dhuhr"]),
                "asar": _at(timings["Asr"]),
                "maghrib": _at(timings["Maghrib"]),
                "isyak": _at(timings["Isha"]),
            }
            local_times["isyraq"] = local_times["syuruk"] + timedelta(minutes=ISYRAQ_OFFSET_MINUTES)
            local_times["dhuha"] = local_times["syuruk"] + timedelta(minutes=DHUHA_OFFSET_MINUTES)
            prayer_times = build_prayer_times_payload(local_times)
        except (aiohttp.ClientError, KeyError, ValueError, TypeError, TimeoutError) as err:
            sanitized_err = sanitize_error(err)
            self._log_location_failure(entity_id, "Aladhan fallback failed for %s: %s", sanitized_err)
            return {
                "state": place or "Outside Malaysia",
                "attributes": {**base_attrs, "error": sanitized_err},
            }

        method_meta = data.get("meta", {}).get("method", {})
        self._failed_locations.discard(entity_id)
        return {
            "state": place or tz_name,
            "attributes": {
                **base_attrs,
                "provider": "Aladhan",
                "method": method_meta.get("name"),
                "timezone": tz_name,
                **prayer_times,
            },
        }

    @staticmethod
    def convert_to_local_12time(timestamp: float) -> str:
        """Convert a Unix timestamp to 12-hour MYT string."""
        return format_local_12h(datetime.fromtimestamp(timestamp, MYT))

    @staticmethod
    def convert_to_local_24time(timestamp: float) -> str:
        """Convert a Unix timestamp to 24-hour MYT string."""
        return format_local_24h(datetime.fromtimestamp(timestamp, MYT))
