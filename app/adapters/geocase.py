"""GeoCASe — European geoscience specimen collections (Solr JSON API).

Docs: https://geocase.eu/tutorial
Endpoint: GET https://api.geocase.eu/v1/solr
"""

from __future__ import annotations

from typing import Any

from ..http import get_client
from .base import AdapterResult, QueryParams

GEOCASE_SOLR = "https://api.geocase.eu/v1/solr"
GEOCASE_PORTAL = "https://geocase.eu/search"


def _escape_solr(term: str) -> str:
    specials = r'+-&|!(){}[]^"~*?:\\'
    out = []
    for ch in term:
        if ch in specials:
            out.append("\\" + ch)
        else:
            out.append(ch)
    return "".join(out)


def _normalize(doc: dict[str, Any]) -> dict[str, Any]:
    unit = doc.get("unitid") or doc.get("geocase_id")
    sci = doc.get("fullscientificname") or (doc.get("names") or [None])[0]
    url = doc.get("recordURI")
    if not url and doc.get("id"):
        url = f"{GEOCASE_PORTAL}?id={doc['id']}"
    return {
        "provider": "GeoCASe",
        "institution_code": doc.get("datasetownerabbrev") or doc.get("collectioncode"),
        "catalog_number": unit,
        "scientific_name": sci,
        "epandda_matched": False,
        "uuid": str(doc.get("geocase_id") or doc.get("id") or ""),
        "url": url,
    }


async def fetch_and_parse(params: QueryParams) -> AdapterResult:
    if not params.taxon:
        return AdapterResult(
            provider="GEOCASE",
            status="skipped",
            error="taxon required",
            data={
                "records": [],
                "total_count": None,
                "offset": 0,
                "end_of_records": True,
                "fetched": 0,
            },
        )

    taxon = params.taxon.strip()
    page = min(params.result_limit(), 300)
    offset = params.result_offset()
    escaped = _escape_solr(taxon)
    # Prefer scientific-name field; fall back to free-text names.
    q = f'(fullscientificname:"{escaped}" OR names:"{escaped}" OR fullscientificname:{escaped}*)'
    fq = ["recordbasis:Fossil"]

    solr_params: dict[str, Any] = {
        "q": q,
        "fq": fq,
        "rows": page,
        "start": offset,
        "wt": "json",
    }

    client = get_client()
    resp = await client.get(GEOCASE_SOLR, params=solr_params)
    resp.raise_for_status()
    payload = resp.json()
    response = payload.get("response") or {}
    docs = response.get("docs") or []
    records = [_normalize(d) for d in docs if isinstance(d, dict)]

    total = response.get("numFound")
    if total is not None:
        try:
            total = int(total)
        except (TypeError, ValueError):
            total = None

    fetched = len(docs)
    if isinstance(total, int):
        end = offset + fetched >= total or fetched == 0
    else:
        end = fetched < page

    return AdapterResult(
        provider="GEOCASE",
        status="ok",
        data={
            "records": records,
            "total_count": total,
            "offset": offset,
            "end_of_records": end,
            "fetched": fetched,
        },
    )
