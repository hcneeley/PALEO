"""GPlates Web Service — paleocoordinate reconstruction.

Docs: https://gwsdoc.gplates.org/reconstruction/reconstruct-points/
Endpoint: GET https://gws.gplates.org/reconstruct/reconstruct_points/
"""

from __future__ import annotations

from typing import Any

from ..http import get_client
from .base import AdapterResult, QueryParams

GPLATES_RECONSTRUCT = "https://gws.gplates.org/reconstruct/reconstruct_points/"
DEFAULT_MODEL = "ZAHIROVIC2022"
MAX_ENRICH = 50


def age_midpoint(age_min: float | None, age_max: float | None) -> float | None:
    """Prefer midpoint of bounds; else whichever bound is set."""
    if age_min is not None and age_max is not None:
        return (float(age_min) + float(age_max)) / 2.0
    if age_max is not None:
        return float(age_max)
    if age_min is not None:
        return float(age_min)
    return None


def _feature_age_ma(props: dict[str, Any]) -> float | None:
    age = age_midpoint(props.get("min_ma"), props.get("max_ma"))
    if age is None or age <= 0:
        return None
    return float(age)


def median_occurrence_age(features: list[dict[str, Any]]) -> float | None:
    """Median of per-feature age midpoints (Ma), or None if none available."""
    ages: list[float] = []
    for feat in features:
        if not isinstance(feat, dict):
            continue
        age = _feature_age_ma(feat.get("properties") or {})
        if age is not None:
            ages.append(age)
    if not ages:
        return None
    ages.sort()
    mid = len(ages) // 2
    if len(ages) % 2:
        return ages[mid]
    return (ages[mid - 1] + ages[mid]) / 2.0


def _point_from_fc(payload: dict[str, Any]) -> tuple[float, float] | None:
    feats = payload.get("features") or []
    if not feats:
        # Bare MultiPoint geometry
        if payload.get("type") == "MultiPoint":
            coords = (payload.get("coordinates") or [None])[0]
            if isinstance(coords, (list, tuple)) and len(coords) >= 2:
                return float(coords[1]), float(coords[0])
        return None
    geom = (feats[0] or {}).get("geometry") or {}
    coords = geom.get("coordinates")
    if not isinstance(coords, (list, tuple)) or len(coords) < 2:
        return None
    # GeoJSON Point is [lng, lat]
    return float(coords[1]), float(coords[0])


async def reconstruct_points(
    lats: list[float],
    lons: list[float],
    time_ma: float,
    *,
    model: str = DEFAULT_MODEL,
) -> list[tuple[float | None, float | None]]:
    """Batch-reconstruct present-day points → paleo (lat, lng) pairs (may be None)."""
    if not lats or not lons or len(lats) != len(lons):
        return []
    client = get_client()
    resp = await client.get(
        GPLATES_RECONSTRUCT,
        params={
            "lats": ",".join(str(x) for x in lats),
            "lons": ",".join(str(x) for x in lons),
            "time": str(time_ma),
            "model": model,
            "fc": "1",
            "return_null_points": "1",
        },
    )
    resp.raise_for_status()
    payload = resp.json()

    out: list[tuple[float | None, float | None]] = []
    feats = payload.get("features")
    if isinstance(feats, list) and feats:
        for feat in feats:
            if feat is None:
                out.append((None, None))
                continue
            geom = (feat or {}).get("geometry") or {}
            coords = geom.get("coordinates")
            if not isinstance(coords, (list, tuple)) or len(coords) < 2:
                out.append((None, None))
                continue
            lng, lat = float(coords[0]), float(coords[1])
            if abs(lng) > 900 or abs(lat) > 900:  # GPlates sentinel for invalid
                out.append((None, None))
            else:
                out.append((lat, lng))
        return out

    # MultiPoint without features
    if payload.get("type") == "MultiPoint":
        for coords in payload.get("coordinates") or []:
            if not isinstance(coords, (list, tuple)) or len(coords) < 2:
                out.append((None, None))
            else:
                out.append((float(coords[1]), float(coords[0])))
        return out

    return [(None, None)] * len(lats)


async def enrich_occurrence_paleocoords(
    features: list[dict[str, Any]],
    *,
    query_age_min: float | None = None,
    query_age_max: float | None = None,
    model: str = DEFAULT_MODEL,
) -> int:
    """Fill missing paleolat/paleolng on up to MAX_ENRICH features. Returns count filled.

    Age per feature: own min_ma/max_ma midpoint, else query age midpoint.
    """
    query_age = age_midpoint(query_age_min, query_age_max)
    if query_age is not None and query_age <= 0:
        query_age = None

    candidates: list[tuple[int, float, float, float]] = []
    for i, feat in enumerate(features):
        if len(candidates) >= MAX_ENRICH:
            break
        props = feat.get("properties") or {}
        if props.get("paleolat") is not None and props.get("paleolng") is not None:
            continue
        coords = (feat.get("geometry") or {}).get("coordinates")
        if not isinstance(coords, (list, tuple)) or len(coords) < 2:
            continue
        lng, lat = float(coords[0]), float(coords[1])
        age = _feature_age_ma(props)
        if age is None:
            age = query_age
        if age is None:
            continue
        candidates.append((i, lat, lng, age))

    if not candidates:
        return 0

    # Group by rounded age so we can batch same-time reconstructions.
    by_age: dict[float, list[tuple[int, float, float]]] = {}
    for idx, lat, lng, age in candidates:
        key = round(float(age), 2)
        by_age.setdefault(key, []).append((idx, lat, lng))

    filled = 0
    for time_ma, group in by_age.items():
        lats = [g[1] for g in group]
        lons = [g[2] for g in group]
        try:
            paleo = await reconstruct_points(lats, lons, time_ma, model=model)
        except Exception:  # noqa: BLE001 — enrichment is best-effort
            continue
        for (idx, _, _), pair in zip(group, paleo):
            plat, plng = pair
            if plat is None or plng is None:
                continue
            props = features[idx].setdefault("properties", {})
            props["paleolat"] = plat
            props["paleolng"] = plng
            props["paleo_source"] = "GPLATES"
            filled += 1
    return filled


async def fetch_and_parse(params: QueryParams) -> AdapterResult:
    if params.lat is None or params.lng is None:
        return AdapterResult(
            provider="GPLATES",
            status="skipped",
            error="lat/lng required",
            data={"reconstructed": None, "records": []},
        )

    time_ma = age_midpoint(params.age_min, params.age_max)
    if time_ma is None or time_ma <= 0:
        return AdapterResult(
            provider="GPLATES",
            status="skipped",
            error="age_min or age_max required (Ma)",
            data={"reconstructed": None, "records": []},
        )

    client = get_client()
    resp = await client.get(
        GPLATES_RECONSTRUCT,
        params={
            "lats": str(params.lat),
            "lons": str(params.lng),
            "time": str(time_ma),
            "model": DEFAULT_MODEL,
            "fc": "1",
        },
    )
    resp.raise_for_status()
    payload = resp.json()
    point = _point_from_fc(payload if isinstance(payload, dict) else {})
    if point is None:
        return AdapterResult(
            provider="GPLATES",
            status="ok",
            data={"reconstructed": None, "records": [], "total_count": 0},
        )

    plat, plng = point
    reconstructed = {
        "lat": plat,
        "lng": plng,
        "time_ma": time_ma,
        "model": DEFAULT_MODEL,
        "present_lat": params.lat,
        "present_lng": params.lng,
    }
    return AdapterResult(
        provider="GPLATES",
        status="ok",
        data={
            "reconstructed": reconstructed,
            "records": [reconstructed],
            "total_count": 1,
        },
    )
