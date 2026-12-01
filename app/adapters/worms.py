"""WoRMS (World Register of Marine Species) taxonomy adapter.

Docs: https://www.marinespecies.org/rest/
Base: https://www.marinespecies.org/rest
"""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from ..http import get_client
from .base import AdapterResult, QueryParams
from .taxon_names import expand_taxon_names

WORMS_BASE = "https://www.marinespecies.org/rest"


def _flatten_classification(node: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Walk nested child links root→tip."""
    out: list[dict[str, Any]] = []
    cur = node
    while isinstance(cur, dict):
        name = (cur.get("scientificname") or "").strip()
        if name and name.lower() != "biota":
            rank = (cur.get("rank") or "").strip().upper().replace(" ", "_") or "CLADE"
            out.append(
                {
                    "rank": rank,
                    "name": name,
                    "source": "WoRMS",
                    "taxon_key": str(cur["AphiaID"]) if cur.get("AphiaID") is not None else None,
                }
            )
        cur = cur.get("child")
    return out


def _pick_record(records: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not records:
        return None
    accepted = [r for r in records if (r.get("status") or "").lower() == "accepted"]
    pool = accepted or records
    marine = [r for r in pool if r.get("isMarine") == 1]
    return (marine or pool)[0]


async def _lookup_name(client, name: str, *, like: bool) -> list[dict[str, Any]]:
    url = f"{WORMS_BASE}/AphiaRecordsByName/{quote(name)}"
    resp = await client.get(
        url,
        params={"like": "true" if like else "false", "marine_only": "false", "offset": 1},
    )
    if resp.status_code == 204 or not resp.content:
        return []
    resp.raise_for_status()
    data = resp.json()
    return data if isinstance(data, list) else []


async def fetch_and_parse(params: QueryParams) -> AdapterResult:
    if not params.taxon:
        return AdapterResult(
            provider="WORMS",
            status="skipped",
            error="taxon required",
            data={"hierarchy": [], "records": []},
        )

    client = get_client()
    names = await expand_taxon_names(client, params.taxon)

    picked: dict[str, Any] | None = None
    matched_name: str | None = None
    for name in names:
        for like in (False, True):
            records = await _lookup_name(client, name, like=like)
            # For fuzzy (like) hits, require the scientific name to start with
            # the query token so "megalodon" does not become a plant genus.
            if like and records:
                needle = name.lower()
                records = [
                    r
                    for r in records
                    if (r.get("scientificname") or "").lower().startswith(needle)
                    or needle in (r.get("scientificname") or "").lower()
                ]
                # Prefer animalia if present
                animals = [
                    r
                    for r in records
                    if (r.get("kingdom") or "").lower() == "animalia"
                ]
                if animals:
                    records = animals
            cand = _pick_record(records)
            if cand:
                picked = cand
                matched_name = name
                break
        if picked:
            break

    if not picked:
        return AdapterResult(
            provider="WORMS",
            status="skipped",
            error="no WoRMS match (often missing extinct taxa)",
            data={"hierarchy": [], "records": [], "tried_names": names},
        )

    aphia_id = picked.get("valid_AphiaID") or picked.get("AphiaID")
    if aphia_id is None:
        return AdapterResult(
            provider="WORMS",
            status="skipped",
            error="missing AphiaID",
            data={"hierarchy": [], "records": [], "tried_names": names},
        )

    class_resp = await client.get(f"{WORMS_BASE}/AphiaClassificationByAphiaID/{aphia_id}")
    if class_resp.status_code == 204 or not class_resp.content:
        hierarchy: list[dict[str, Any]] = []
    else:
        class_resp.raise_for_status()
        hierarchy = _flatten_classification(class_resp.json())

    url = picked.get("url") or f"https://www.marinespecies.org/aphia.php?p=taxdetails&id={aphia_id}"
    return AdapterResult(
        provider="WORMS",
        status="ok",
        data={
            "hierarchy": hierarchy,
            "records": hierarchy,
            "accepted_name": picked.get("valid_name") or picked.get("scientificname"),
            "aphia_id": aphia_id,
            "worms_url": url,
            "is_marine": picked.get("isMarine"),
            "is_extinct": picked.get("isExtinct"),
            "taxonomic_status": picked.get("status"),
            "matched_via": matched_name,
            "tried_names": names,
            "total_count": len(hierarchy),
        },
    )
