"""Paleomap (GPlates coastlines proxy) tests."""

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
