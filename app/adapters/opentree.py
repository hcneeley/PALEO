"""Open Tree of Life — TNRS match + taxonomic lineage.

Docs: https://github.com/OpenTreeOfLife/germinator/wiki/Open-Tree-of-Life-Web-APIs
Base: https://api.opentreeoflife.org/v3/
"""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from ..http import get_client
from .base import AdapterResult, QueryParams

OT_TNRS = "https://api.opentreeoflife.org/v3/tnrs/match_names"
OT_TAXON = "https://api.opentreeoflife.org/v3/taxonomy/taxon_info"
OT_BROWSE = "https://tree.opentreeoflife.org/taxonomy/browse"


def _best_match(payload: dict[str, Any]) -> dict[str, Any] | None:
    results = payload.get("results") or []
    if not results:
        return None
    matches = (results[0] or {}).get("matches") or []
    if not matches:
        return None
    # Prefer exact, non-synonym, highest score
    def score(m: dict[str, Any]) -> tuple:
        return (
            0 if m.get("is_approximate_match") else 1,
            0 if m.get("is_synonym") else 1,
            float(m.get("score") or 0),
        )

    matches_sorted = sorted(matches, key=score, reverse=True)
    taxon = (matches_sorted[0] or {}).get("taxon") or {}
    return taxon if taxon.get("ott_id") is not None else None


def _lineage_to_hierarchy(
    lineage: list[dict[str, Any]], leaf: dict[str, Any]
) -> list[dict[str, Any]]:
    """OpenTree lineage is tip→root; reverse to root→tip and append leaf."""
    rows: list[dict[str, Any]] = []
    for node in reversed(lineage or []):
        name = (node.get("name") or "").strip()
        if not name:
            continue
        rank = (node.get("rank") or "no rank").strip().upper().replace(" ", "_")
        if rank in ("NO_RANK", "NO RANK"):
            rank = "CLADE"
        rows.append(
            {
                "rank": rank,
                "name": name,
                "source": "OpenTree",
                "taxon_key": str(node.get("ott_id")) if node.get("ott_id") is not None else None,
            }
        )
    leaf_name = (leaf.get("name") or "").strip()
    if leaf_name and (not rows or rows[-1]["name"] != leaf_name):
        rank = (leaf.get("rank") or "no rank").strip().upper().replace(" ", "_")
        if rank in ("NO_RANK", "NO RANK"):
            rank = "CLADE"
        rows.append(
            {
                "rank": rank,
                "name": leaf_name,
                "source": "OpenTree",
                "taxon_key": str(leaf.get("ott_id")) if leaf.get("ott_id") is not None else None,
            }
        )
    return rows


async def fetch_and_parse(params: QueryParams) -> AdapterResult:
    if not params.taxon:
        return AdapterResult(
            provider="OPENTREE",
            status="skipped",
            error="taxon required",
            data={"hierarchy": [], "records": []},
        )

    client = get_client()
    tnrs = await client.post(
        OT_TNRS,
        json={
            "names": [params.taxon.strip()],
            "do_approximate_matching": True,
            "include_suppressed": False,
        },
    )
    tnrs.raise_for_status()
    match = _best_match(tnrs.json())
    if not match:
        return AdapterResult(
            provider="OPENTREE",
            status="skipped",
            error="no TNRS match",
            data={"hierarchy": [], "records": []},
        )

    ott_id = match["ott_id"]
    info_resp = await client.post(
        OT_TAXON,
        json={"ott_id": ott_id, "include_lineage": True},
    )
    info_resp.raise_for_status()
    info = info_resp.json()
    hierarchy = _lineage_to_hierarchy(info.get("lineage") or [], info)
    url = f"{OT_BROWSE}?name={quote(info.get('unique_name') or info.get('name') or params.taxon)}"
    return AdapterResult(
        provider="OPENTREE",
        status="ok",
        data={
            "hierarchy": hierarchy,
            "records": hierarchy,
            "accepted_name": info.get("unique_name") or info.get("name"),
            "ott_id": ott_id,
            "opentree_url": url,
            "rank": info.get("rank"),
            "total_count": len(hierarchy),
        },
    )
