"""Paleogeography map proxies: GPlates coastlines + Macrostrat land/sea."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query, Response

from ..adapters.gplates import DEFAULT_MODEL
from ..http import get_client

router = APIRouter(prefix="/api/v1", tags=["paleomap"])

GPLATES_COASTLINES = "https://gws.gplates.org/reconstruct/coastlines/"
MACROSTRAT_PALEOGEOGRAPHY = "https://macrostrat.org/api/v2/paleogeography"


@router.get("/paleomap")
async def paleomap(
    response: Response,
    time_ma: float = Query(..., ge=0, le=1000, description="Reconstruction age (Ma)"),
    model: str = Query(DEFAULT_MODEL, description="GPlates reconstruction model"),
) -> dict:
    """Proxy GPlates reconstructed coastlines GeoJSON for paleogeography maps."""
    resolved_model = (model or DEFAULT_MODEL).strip() or DEFAULT_MODEL
    client = get_client()
    try:
        resp = await client.get(
            GPLATES_COASTLINES,
            params={"time": str(time_ma), "model": resolved_model},
            timeout=45.0,
        )
        resp.raise_for_status()
        coastlines = resp.json()
    except Exception as exc:  # noqa: BLE001
        response.status_code = 502
        return {
            "status": "error",
            "detail": str(exc),
            "time_ma": time_ma,
            "model": resolved_model,
            "coastlines": None,
        }

    if not isinstance(coastlines, dict) or coastlines.get("type") != "FeatureCollection":
        response.status_code = 502
        return {
            "status": "error",
            "detail": "Unexpected GPlates coastlines payload",
            "time_ma": time_ma,
            "model": resolved_model,
            "coastlines": None,
        }

    return {
        "status": "success",
        "time_ma": time_ma,
        "model": resolved_model,
        "source": GPLATES_COASTLINES,
        "coastlines": coastlines,
    }


def _unwrap_macrostrat_feature_collection(payload: Any) -> dict | None:
    """Accept bare FeatureCollection or Macrostrat `{success:{data: FC}}` envelopes."""
    if not isinstance(payload, dict):
        return None
    if payload.get("type") == "FeatureCollection" and isinstance(payload.get("features"), list):
        return payload
    success = payload.get("success")
    if isinstance(success, dict):
        data = success.get("data")
        if isinstance(data, dict) and data.get("type") == "FeatureCollection":
            if isinstance(data.get("features"), list):
                return data
    return None


@router.get("/macrostrat-paleogeography")
async def macrostrat_paleogeography(
    response: Response,
    time_ma: float = Query(..., ge=0, le=550, description="Paleogeography age (Ma)"),
) -> dict:
    """Proxy Macrostrat Wright et al. (2013) paleogeography land polygons (land vs sea)."""
    # Macrostrat ages are whole-number Ma; round to nearest for stable caching upstream.
    age = int(round(float(time_ma)))
    age = max(0, min(550, age))
    client = get_client()
    try:
        resp = await client.get(
            MACROSTRAT_PALEOGEOGRAPHY,
            params={"age": str(age), "format": "geojson"},
            timeout=45.0,
        )
        resp.raise_for_status()
        payload = resp.json()
    except Exception as exc:  # noqa: BLE001
        response.status_code = 502
        return {
            "status": "error",
            "detail": str(exc),
            "time_ma": age,
            "land": None,
        }

    land = _unwrap_macrostrat_feature_collection(payload)
    if land is None:
        response.status_code = 502
        return {
            "status": "error",
            "detail": "Unexpected Macrostrat paleogeography payload",
            "time_ma": age,
            "land": None,
        }

    return {
        "status": "success",
        "time_ma": age,
        "source": MACROSTRAT_PALEOGEOGRAPHY,
        "citation": (
            "Wright et al. (2013) Towards community-driven paleogeographic reconstructions. "
            "Biogeosciences 10:1529-1541"
        ),
        "land": land,
        "feature_count": len(land.get("features") or []),
    }
