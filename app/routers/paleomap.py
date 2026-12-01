"""GET /api/v1/paleomap — GPlates reconstructed coastlines at a geologic age."""

from __future__ import annotations

from fastapi import APIRouter, Query, Response

from ..adapters.gplates import DEFAULT_MODEL
from ..http import get_client

router = APIRouter(prefix="/api/v1", tags=["paleomap"])

GPLATES_COASTLINES = "https://gws.gplates.org/reconstruct/coastlines/"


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
