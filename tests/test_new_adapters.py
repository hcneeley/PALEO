"""Unit tests for GPlates, OpenTree, WoRMS, and GeoCASe adapters."""

from __future__ import annotations

import httpx
import pytest
import respx

from app.adapters import geocase, gplates, opentree, worms
from app.adapters.base import QueryParams
from app.http import shutdown_http_client, startup_http_client


@respx.mock
@pytest.mark.asyncio
async def test_gplates_reconstructs_point():
    respx.get("https://gws.gplates.org/reconstruct/reconstruct_points/").mock(
        return_value=httpx.Response(
            200,
            json={
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {"type": "Point", "coordinates": [-53.1, 39.9]},
                        "properties": {},
                    }
                ],
            },
        )
    )
    await startup_http_client()
    try:
        result = await gplates.fetch_and_parse(
            QueryParams(lat=40.0, lng=-75.0, age_min=66.0, age_max=72.0)
        )
    finally:
        await shutdown_http_client()
    assert result.status == "ok"
    assert result.data["reconstructed"]["lat"] == pytest.approx(39.9)
    assert result.data["reconstructed"]["lng"] == pytest.approx(-53.1)
    assert result.data["reconstructed"]["model"] == "ZAHIROVIC2022"


@pytest.mark.asyncio
async def test_gplates_skips_without_age():
    result = await gplates.fetch_and_parse(QueryParams(lat=40.0, lng=-75.0))
    assert result.status == "skipped"


def test_median_occurrence_age():
    feats = [
        {"properties": {"min_ma": 10, "max_ma": 20}},  # midpoint 15
        {"properties": {"min_ma": 30, "max_ma": 30}},  # midpoint 30
        {"properties": {}},
    ]
    # Median of [15, 30] → 22.5
    assert gplates.median_occurrence_age(feats) == pytest.approx(22.5)


@respx.mock
@pytest.mark.asyncio
async def test_enrich_uses_query_age_when_feature_lacks_ma():
    respx.get("https://gws.gplates.org/reconstruct/reconstruct_points/").mock(
        return_value=httpx.Response(
            200,
            json={
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {"type": "Point", "coordinates": [-60.0, 35.0]},
                        "properties": {},
                    }
                ],
            },
        )
    )
    feats = [
        {
            "geometry": {"type": "Point", "coordinates": [-78.45, 34.55]},
            "properties": {"database_source": "GBIF"},
        }
    ]
    await startup_http_client()
    try:
        filled = await gplates.enrich_occurrence_paleocoords(
            feats, query_age_min=70.0, query_age_max=80.0
        )
    finally:
        await shutdown_http_client()
    assert filled == 1
    assert feats[0]["properties"]["paleolat"] == pytest.approx(35.0)
    assert feats[0]["properties"]["paleolng"] == pytest.approx(-60.0)
    assert feats[0]["properties"]["paleo_source"] == "GPLATES"


@respx.mock
@pytest.mark.asyncio
async def test_enrich_skips_without_feature_or_query_age():
    feats = [
        {
            "geometry": {"type": "Point", "coordinates": [-78.45, 34.55]},
            "properties": {"database_source": "GBIF"},
        }
    ]
    await startup_http_client()
    try:
        filled = await gplates.enrich_occurrence_paleocoords(feats)
    finally:
        await shutdown_http_client()
    assert filled == 0
    assert feats[0]["properties"].get("paleolat") is None


@respx.mock
@pytest.mark.asyncio
async def test_opentree_hierarchy():
    respx.get("https://api.gbif.org/v1/species/match").mock(
        return_value=httpx.Response(
            200,
            json={
                "canonicalName": "Tyrannosaurus",
                "genus": "Tyrannosaurus",
                "matchType": "EXACT",
                "rank": "GENUS",
            },
        )
    )
    respx.post("https://api.opentreeoflife.org/v3/tnrs/match_names").mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "name": "Tyrannosaurus",
                        "matches": [
                            {
                                "matched_name": "Tyrannosaurus",
                                "is_approximate_match": False,
                                "is_synonym": False,
                                "score": 1.0,
                                "taxon": {"name": "Tyrannosaurus", "ott_id": 664348, "rank": "genus"},
                            }
                        ],
                    }
                ]
            },
        )
    )
    respx.post("https://api.opentreeoflife.org/v3/taxonomy/taxon_info").mock(
        return_value=httpx.Response(
            200,
            json={
                "ott_id": 664348,
                "name": "Tyrannosaurus",
                "unique_name": "Tyrannosaurus",
                "rank": "genus",
                # lineage is tip→root (parent first)
                "lineage": [
                    {"ott_id": 2, "name": "Chordata", "rank": "phylum"},
                    {"ott_id": 1, "name": "Animalia", "rank": "kingdom"},
                ],
            },
        )
    )
    await startup_http_client()
    try:
        result = await opentree.fetch_and_parse(QueryParams(taxon="Tyrannosaurus"))
    finally:
        await shutdown_http_client()
    assert result.status == "ok"
    names = [r["name"] for r in result.data["hierarchy"]]
    assert names[0] == "Animalia"
    assert names[-1] == "Tyrannosaurus"
    assert result.data["opentree_url"]


@respx.mock
@pytest.mark.asyncio
async def test_opentree_uses_gbif_accepted_when_binomial_missing():
    """Otodus megalodon is unmatched in OTT, but GBIF accepted Carcharias megalodon hits."""
    respx.get("https://api.gbif.org/v1/species/match").mock(
        return_value=httpx.Response(
            200,
            json={
                "canonicalName": "Otodus megalodon",
                "species": "Carcharias megalodon",
                "genus": "Otodus",
                "status": "SYNONYM",
                "matchType": "EXACT",
                "rank": "SPECIES",
            },
        )
    )

    def tnrs_reply(request: httpx.Request) -> httpx.Response:
        import json as _json

        body = _json.loads(request.content.decode())
        results = []
        for name in body.get("names") or []:
            if name == "Carcharias megalodon":
                results.append(
                    {
                        "name": name,
                        "matches": [
                            {
                                "matched_name": "Carcharias megalodon",
                                "is_approximate_match": False,
                                "is_synonym": False,
                                "score": 1.0,
                                "taxon": {
                                    "name": "Carcharias megalodon",
                                    "ott_id": 3595165,
                                    "rank": "species",
                                },
                            }
                        ],
                    }
                )
            elif name == "Otodus":
                results.append(
                    {
                        "name": name,
                        "matches": [
                            {
                                "matched_name": "Otodus",
                                "is_approximate_match": False,
                                "is_synonym": False,
                                "score": 1.0,
                                "taxon": {"name": "Otodus", "ott_id": 3595198, "rank": "genus"},
                            }
                        ],
                    }
                )
            else:
                results.append({"name": name, "matches": []})
        return httpx.Response(200, json={"results": results})

    respx.post("https://api.opentreeoflife.org/v3/tnrs/match_names").mock(side_effect=tnrs_reply)
    respx.post("https://api.opentreeoflife.org/v3/taxonomy/taxon_info").mock(
        return_value=httpx.Response(
            200,
            json={
                "ott_id": 3595165,
                "name": "Carcharias megalodon",
                "unique_name": "Carcharias megalodon",
                "rank": "species",
                "lineage": [
                    {"ott_id": 1, "name": "Animalia", "rank": "kingdom"},
                ],
            },
        )
    )
    await startup_http_client()
    try:
        result = await opentree.fetch_and_parse(QueryParams(taxon="Otodus megalodon"))
    finally:
        await shutdown_http_client()
    assert result.status == "ok"
    assert result.data["accepted_name"] == "Carcharias megalodon"
    assert result.data["hierarchy"][-1]["name"] == "Carcharias megalodon"


@respx.mock
@pytest.mark.asyncio
async def test_worms_classification():
    respx.get("https://api.gbif.org/v1/species/match").mock(
        return_value=httpx.Response(
            200,
            json={
                "canonicalName": "Solea solea",
                "species": "Solea solea",
                "genus": "Solea",
                "matchType": "EXACT",
            },
        )
    )
    respx.get(url__regex=r".*/AphiaRecordsByName/.*").mock(
        return_value=httpx.Response(
            200,
            json=[
                {
                    "AphiaID": 127160,
                    "valid_AphiaID": 127160,
                    "scientificname": "Solea solea",
                    "valid_name": "Solea solea",
                    "status": "accepted",
                    "isMarine": 1,
                    "isExtinct": None,
                    "url": "https://www.marinespecies.org/aphia.php?p=taxdetails&id=127160",
                }
            ],
        )
    )
    respx.get(url__regex=r".*/AphiaClassificationByAphiaID/127160").mock(
        return_value=httpx.Response(
            200,
            json={
                "AphiaID": 1,
                "rank": "Superdomain",
                "scientificname": "Biota",
                "child": {
                    "AphiaID": 2,
                    "rank": "Kingdom",
                    "scientificname": "Animalia",
                    "child": {
                        "AphiaID": 127160,
                        "rank": "Species",
                        "scientificname": "Solea solea",
                        "child": None,
                    },
                },
            },
        )
    )
    await startup_http_client()
    try:
        result = await worms.fetch_and_parse(QueryParams(taxon="Solea solea"))
    finally:
        await shutdown_http_client()
    assert result.status == "ok"
    assert result.data["hierarchy"][0]["name"] == "Animalia"
    assert result.data["hierarchy"][-1]["name"] == "Solea solea"
    assert result.data["is_marine"] == 1


@respx.mock
@pytest.mark.asyncio
async def test_worms_no_match_skipped():
    respx.get("https://api.gbif.org/v1/species/match").mock(
        return_value=httpx.Response(
            200,
            json={
                "canonicalName": "Hadrosaurus",
                "genus": "Hadrosaurus",
                "matchType": "EXACT",
            },
        )
    )
    respx.get(url__regex=r".*/AphiaRecordsByName/.*").mock(
        return_value=httpx.Response(204)
    )
    await startup_http_client()
    try:
        result = await worms.fetch_and_parse(QueryParams(taxon="Hadrosaurus"))
    finally:
        await shutdown_http_client()
    assert result.status == "skipped"
    assert "extinct" in (result.error or "").lower() or "no WoRMS" in (result.error or "")


@respx.mock
@pytest.mark.asyncio
async def test_geocase_specimens():
    respx.get("https://api.geocase.eu/v1/solr").mock(
        return_value=httpx.Response(
            200,
            json={
                "response": {
                    "numFound": 3,
                    "docs": [
                        {
                            "id": "1",
                            "unitid": "U1",
                            "fullscientificname": "Loxonema sp.",
                            "datasetownerabbrev": "TAM",
                            "geocase_id": "TAM-U1",
                            "recordURI": "https://example.org/1",
                        }
                    ],
                }
            },
        )
    )
    await startup_http_client()
    try:
        result = await geocase.fetch_and_parse(QueryParams(taxon="Loxonema", limit=10))
    finally:
        await shutdown_http_client()
    assert result.status == "ok"
    assert result.data["total_count"] == 3
    assert result.data["records"][0]["provider"] == "GeoCASe"
    assert result.data["records"][0]["scientific_name"] == "Loxonema sp."
