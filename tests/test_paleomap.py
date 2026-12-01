"""Paleomap proxies: GPlates coastlines + Macrostrat paleogeography."""

from __future__ import annotations

import httpx
import respx


@respx.mock
def test_paleomap_ok(client):
    respx.get("https://gws.gplates.org/reconstruct/coastlines/").mock(
        return_value=httpx.Response(
            200,
            json={
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [
                                [[-10, 10], [10, 10], [10, -10], [-10, -10], [-10, 10]]
                            ],
                        },
                        "properties": {},
                    }
                ],
            },
        )
    )
    r = client.get("/api/v1/paleomap", params={"time_ma": 75})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "success"
    assert body["time_ma"] == 75
    assert body["coastlines"]["type"] == "FeatureCollection"
    assert len(body["coastlines"]["features"]) == 1


@respx.mock
def test_paleomap_upstream_error(client):
    respx.get("https://gws.gplates.org/reconstruct/coastlines/").mock(
        return_value=httpx.Response(500, text="boom")
    )
    r = client.get("/api/v1/paleomap", params={"time_ma": 100})
    assert r.status_code == 502
    assert r.json()["status"] == "error"


@respx.mock
def test_macrostrat_paleogeography_ok(client):
    respx.get("https://macrostrat.org/api/v2/paleogeography").mock(
        return_value=httpx.Response(
            200,
            json={
                "success": {
                    "v": 2,
                    "data": {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "geometry": {
                                    "type": "MultiPolygon",
                                    "coordinates": [
                                        [
                                            [
                                                [-10, 10],
                                                [10, 10],
                                                [10, -10],
                                                [-10, -10],
                                                [-10, 10],
                                            ]
                                        ]
                                    ],
                                },
                                "properties": {"plate_id": 101},
                            }
                        ],
                    },
                }
            },
        )
    )
    r = client.get("/api/v1/macrostrat-paleogeography", params={"time_ma": 99.6})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "success"
    assert body["time_ma"] == 100
    assert body["land"]["type"] == "FeatureCollection"
    assert body["feature_count"] == 1
    assert "Wright" in body["citation"]


@respx.mock
def test_macrostrat_paleogeography_upstream_error(client):
    respx.get("https://macrostrat.org/api/v2/paleogeography").mock(
        return_value=httpx.Response(500, text="boom")
    )
    r = client.get("/api/v1/macrostrat-paleogeography", params={"time_ma": 85})
    assert r.status_code == 502
    assert r.json()["status"] == "error"
