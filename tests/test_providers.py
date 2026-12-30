"""Unit tests for pure HTTP provider helpers, error sanitization, and entity base."""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import aiohttp
import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.esolatgps.const import DOMAIN, NOMINATIM_REVERSE_URL, WAKTUSOLAT_ZONE_URL
from custom_components.esolatgps.coordinator import EsolatGPSCoordinator
from custom_components.esolatgps.entity import EsolatGPSEntity
from custom_components.esolatgps.providers import (
    HttpProviderError,
    async_fetch_waktusolat_month,
    async_reverse_geocode,
    build_prayer_times_payload,
    format_local_12h,
    format_local_24h,
    sanitize_error,
)

MYT = ZoneInfo("Asia/Kuala_Lumpur")


def test_sanitize_error_redacts_coords_and_query_strings() -> None:
    msg = (
        "Failed GET https://nominatim.openstreetmap.org/reverse?format=json&lat=3.02&lon=101.79 "
        "and ?latitude=1.35&longitude=103.81"
    )
    sanitized = sanitize_error(msg)
    assert "3.02" not in sanitized
    assert "101.79" not in sanitized
    assert "1.35" not in sanitized
    assert "103.81" not in sanitized
    assert "https://nominatim.openstreetmap.org/reverse" in sanitized


def test_build_prayer_times_payload_formats_12h_24h_and_utc_iso() -> None:
    dt_local = datetime(2026, 10, 28, 5, 48, 0, tzinfo=MYT)
    assert format_local_12h(dt_local) == "5:48 AM"
    assert format_local_24h(dt_local) == "05:48:00"
    payload = build_prayer_times_payload({"subuh": dt_local})
    assert payload == {
        "subuh": "2026-10-27T21:48:00+00:00",
        "subuh_12h": "5:48 AM",
        "subuh_24h": "05:48:00",
    }


async def test_async_fetch_waktusolat_month_raises_http_provider_error(
    hass: HomeAssistant, mock_http
) -> None:
    url = WAKTUSOLAT_ZONE_URL.format(zone="SGR01") + "?year=2026&month=10"
    mock_http.get(url, status=502, text="bad gateway")
    with pytest.raises(HttpProviderError) as exc_info:
        await async_fetch_waktusolat_month(async_get_clientsession(hass), "SGR01", 2026, 10)
    assert exc_info.value.status == 502
    assert exc_info.value.body == "bad gateway"


async def test_async_reverse_geocode_handles_null_address(hass: HomeAssistant, mock_http) -> None:
    mock_http.get(
        f"{NOMINATIM_REVERSE_URL}?format=json&lat=3.02&lon=101.79&zoom=14",
        json={"address": None},
    )
    result = await async_reverse_geocode(async_get_clientsession(hass), 3.02, 101.79)
    assert result == {"name": None, "state": None, "country": None, "country_code": None}


async def test_async_reverse_geocode_handles_client_error(hass: HomeAssistant, mock_http) -> None:
    mock_http.get(
        f"{NOMINATIM_REVERSE_URL}?format=json&lat=3.02&lon=101.79&zoom=14",
        exc=aiohttp.ClientError("network down"),
    )
    assert await async_reverse_geocode(async_get_clientsession(hass), 3.02, 101.79) is None


async def test_entity_device_info(hass: HomeAssistant) -> None:
    entry = MockConfigEntry(domain=DOMAIN, data={})
    entry.add_to_hass(hass)
    coord = EsolatGPSCoordinator(hass, entry)
    entity = EsolatGPSEntity(coord)
    assert entity.has_entity_name is True
    assert entity.device_info["identifiers"] == {(DOMAIN, entry.entry_id)}
