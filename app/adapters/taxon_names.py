"""Shared taxon-name candidates for TNRS-style lookups (OpenTree, WoRMS, …)."""

from __future__ import annotations

from typing import Any

import httpx

GBIF_MATCH = "https://api.gbif.org/v1/species/match"


def local_name_variants(taxon: str) -> list[str]:
    """Full name, then genus when the query looks binomial+."""
    t = (taxon or "").strip()
    if not t:
        return []
    out: list[str] = [t]
    parts = t.split()
    if len(parts) >= 2:
        genus = parts[0].strip(".,;:")
        if genus and genus.lower() not in {x.lower() for x in out}:
            out.append(genus)
    return out


def _add(out: list[str], seen: set[str], name: str | None) -> None:
    if not name or not isinstance(name, str):
        return
    n = name.strip()
    if not n:
        return
    key = n.lower()
    if key in seen:
        return
    seen.add(key)
    out.append(n)


async def expand_taxon_names(client: httpx.AsyncClient, taxon: str) -> list[str]:
    """Build lookup candidates: query, GBIF accepted/canonical/species/genus, local genus.

    Extinct or recombined names (e.g. Otodus megalodon) often miss OpenTree/WoRMS
    under the user's spelling but resolve via GBIF's accepted name or genus.
    """
    base = local_name_variants(taxon)
    seen = {x.lower() for x in base}
    out = list(base)
    if not base:
        return out

    try:
        resp = await client.get(
            GBIF_MATCH,
            params={"name": base[0], "strict": "false"},
        )
        if resp.status_code != 200:
            return out
        payload: dict[str, Any] = resp.json()
    except Exception:  # noqa: BLE001 — hints are best-effort
        return out

    if (payload.get("matchType") or "").upper() == "NONE":
        return out

    # Prefer accepted species name when the query is a synonym.
    _add(out, seen, payload.get("species"))
    _add(out, seen, payload.get("canonicalName"))
    _add(out, seen, payload.get("scientificName"))
    # scientificName may include authority — also try first two tokens
    sci = (payload.get("scientificName") or "").strip()
    if sci:
        bits = sci.split()
        if len(bits) >= 2 and not bits[1][0].isdigit() and bits[1][0].islower():
            _add(out, seen, f"{bits[0]} {bits[1]}")
    _add(out, seen, payload.get("genus"))
    return out
