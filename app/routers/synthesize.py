"""GET /api/v1/synthesize — federated paleontology synthesis."""

from __future__ import annotations

import asyncio
import time
from functools import partial
from typing import Any
from urllib.parse import urlencode

from fastapi import APIRouter, Query, Request, Response
from pydantic import ValidationError

from .. import adapters
from ..adapters.base import AdapterResult, QueryParams, run_adapter
from ..cache import cache, make_cache_key
from ..config import settings
from ..gts import normalize_age_bounds
from ..models.schemas import (
    Coordinates,
    GeologyBlock,
    GtsNormalizedAge,
    LiteratureRecord,
    MacrostratUnit,
    Media3dBlock,
    Media3dRecord,
    MineralLocality,
    MineralRecord,
    MineralsBlock,
    TaxonomyBlock,
    TaxonomyRank,
    OccurrenceBrowseLink,
    OccurrenceFeature,
    OccurrenceSourceTotal,
    OccurrencesBlock,
    PaleoclimateProxy,
    QueryBlock,
    SpecimenRecord,
    SpecimensBlock,
    SynthesizeResponse,
)

router = APIRouter(prefix="/api/v1", tags=["synthesize"])

# Occurrence providers that yield coordinates — run before geo-dependent adapters.
OCCURRENCE_PROVIDERS = ("PBDB", "GBIF", "NEOTOMA")


def _safe_models(model, rows: list) -> list:
    out = []
    for row in rows:
        try:
            out.append(model.model_validate(row))
        except ValidationError:
            continue
    return out


def _coords_from_occurrences(
    results: dict[str, AdapterResult],
    *,
    providers: tuple[str, ...] = OCCURRENCE_PROVIDERS,
) -> tuple[float, float] | None:
    """Centroid of occurrence point geometries from the given providers."""
    coords: list[tuple[float, float]] = []
    for src in providers:
        adapter = results.get(src)
        if not adapter or adapter.status != "ok":
            continue
        for feat in (adapter.data or {}).get("features") or []:
            geom = feat.get("geometry") or {}
            c = geom.get("coordinates")
            if isinstance(c, list) and len(c) >= 2:
                try:
                    # GeoJSON: [lng, lat]
                    coords.append((float(c[1]), float(c[0])))
                except (TypeError, ValueError):
                    continue
    if not coords:
        return None
    return (
        sum(p[0] for p in coords) / len(coords),
        sum(p[1] for p in coords) / len(coords),
    )


async def _run_named(
    names: list[tuple[str, Any]],
    params: QueryParams,
) -> dict[str, AdapterResult]:
    gathered = await asyncio.gather(
        *[
            run_adapter(
                name,
                partial(fn, params),
                timeout=settings.timeout_for(name),
            )
            for name, fn in names
        ],
        return_exceptions=True,
    )
    results: dict[str, AdapterResult] = {}
    for (name, _), item in zip(names, gathered):
        if isinstance(item, Exception):
            results[name] = AdapterResult(provider=name, status="error", error=str(item))
        else:
            results[item.provider] = item
    return results


def _occurrence_browse_links(params: QueryParams) -> list[OccurrenceBrowseLink]:
    """Upstream portals to browse the full occurrence catalogs for this query."""
    links: list[OccurrenceBrowseLink] = []
    taxon = (params.taxon or "").strip()
    if taxon:
        links.append(
            OccurrenceBrowseLink(
                provider="PBDB",
                label="All PBDB occurrences",
                url=(
                    "https://paleobiodb.org/data1.2/occs/list.json?"
                    + urlencode(
                        {
                            "base_name": taxon,
                            "show": "coords,attr,class,paleoloc",
                            "limit": 500,
                        }
                    )
                ),
            )
        )
        links.append(
            OccurrenceBrowseLink(
                provider="GBIF",
                label="Browse all on GBIF",
                url="https://www.gbif.org/occurrence/search?"
                + urlencode({"q": taxon, "hasCoordinate": "true"}),
            )
        )
        links.append(
            OccurrenceBrowseLink(
                provider="Neotoma",
                label="Browse on Neotoma Explorer",
                url="https://apps.neotomadb.org/explorer/?"
                + urlencode({"taxonsearch": taxon}),
            )
        )
    return links


def _assemble(params: QueryParams, results: dict[str, Any], *, elapsed_ms: float, cache_status: str, view_all_url: str | None = None) -> dict:
    diagnostics = [r.diagnostic() for r in results.values()]

    macro = results.get("MACROSTRAT")
    units_raw = (macro.data or {}).get("units") or [] if macro else []
    geology = GeologyBlock(
        macrostrat_units=_safe_models(MacrostratUnit, units_raw)
    )

    features: list[OccurrenceFeature] = []
    source_totals: list[OccurrenceSourceTotal] = []
    for key in ("PBDB", "NEOTOMA", "GBIF"):
        adapter = results.get(key)
        if not adapter:
            continue
        raw_feats = (adapter.data or {}).get("features") or []
        for feat in raw_feats:
            try:
                features.append(OccurrenceFeature.model_validate(feat))
            except ValidationError:
                continue
        total = (adapter.data or {}).get("total_count")
        if total is not None:
            try:
                total = int(total)
            except (TypeError, ValueError):
                total = None
        returned_n = len(raw_feats)
        end = bool((adapter.data or {}).get("end_of_records"))
        if total is not None and returned_n >= int(total):
            end = True
        has_more = (
            adapter.status == "ok"
            and (not end)
            and returned_n > 0
            and (total is None or returned_n < int(total))
        )
        source_totals.append(
            OccurrenceSourceTotal(
                provider=key,
                returned=returned_n,
                total=total,
                has_more=has_more,
            )
        )

    # Prefer upstream catalog totals (e.g. GBIF count) over the capped page size.
    available_occurrences = 0
    for src in source_totals:
        if src.total is not None:
            available_occurrences += int(src.total)
        else:
            available_occurrences += int(src.returned)

    # iDigBio first, then GeoCASe; keep both in one specimens list.
    specimens_raw: list[Any] = []
    spec_totals: list[int] = []
    any_spec_ok = False
    any_spec_more = False
    for key in ("IDIGBIO", "GEOCASE"):
        adapter = results.get(key)
        if not adapter:
            continue
        if adapter.status == "ok":
            any_spec_ok = True
        for row in (adapter.data or {}).get("records") or []:
            specimens_raw.append(row)
        total = (adapter.data or {}).get("total_count")
        if total is not None:
            try:
                spec_totals.append(int(total))
            except (TypeError, ValueError):
                pass
        end = bool((adapter.data or {}).get("end_of_records"))
        returned_n = len((adapter.data or {}).get("records") or [])
        if (
            adapter.status == "ok"
            and not end
            and returned_n > 0
            and (total is None or returned_n < int(total))
        ):
            any_spec_more = True

    specimen_records = _safe_models(SpecimenRecord, specimens_raw)
    spec_returned = len(specimen_records)
    spec_total: int | None = sum(spec_totals) if spec_totals else None
    if spec_total is None:
        voucher = spec_returned
    else:
        voucher = int(spec_total)
    specimens = SpecimensBlock(
        voucher_count=voucher,
        returned=spec_returned,
        total=spec_total,
        has_more=any_spec_ok and any_spec_more,
        records=specimen_records,
    )

    ms = results.get("MORPHOSOURCE")
    media_raw = (ms.data or {}).get("records") or [] if ms else []
    ms_status = ms.status if ms else "skipped"
    media_records = _safe_models(Media3dRecord, media_raw)
    media = Media3dBlock(
        has_3d_assets=bool(media_records),
        records=media_records,
        status=None if ms_status == "ok" else ms_status,
    )

    climate = results.get("PALEOCLIMATE")
    climate_raw = (climate.data or {}).get("proxy") or {} if climate else {}
    try:
        paleoclimate = PaleoclimateProxy.model_validate(climate_raw)
    except ValidationError:
        paleoclimate = PaleoclimateProxy(status="error")

    # OpenAlex first (relevance), then Crossref; dedupe by DOI
    literature_raw: list[Any] = []
    seen_doi: set[str] = set()
    for key in ("OPENALEX", "CROSSREF"):
        adapter = results.get(key)
        for row in ((adapter.data or {}).get("literature") or [] if adapter else []):
            doi = (row.get("doi") or "").strip().lower()
            if doi and doi in seen_doi:
                continue
            if doi:
                seen_doi.add(doi)
            literature_raw.append(row)
    literature = _safe_models(LiteratureRecord, literature_raw)

    mindat = results.get("MINDAT")
    mindat_data = (mindat.data or {}) if mindat else {}
    minerals_raw = mindat_data.get("minerals") or []
    localities_raw = mindat_data.get("localities") or []
    mindat_status = mindat.status if mindat else "skipped"
    minerals_block = MineralsBlock(
        mineral_count=len(minerals_raw),
        locality_count=len(localities_raw),
        minerals=_safe_models(MineralRecord, minerals_raw),
        localities=_safe_models(MineralLocality, localities_raw),
        status=None if mindat_status == "ok" else mindat_status,
        link_mode=mindat_data.get("link_mode"),
        linked_taxon=mindat_data.get("linked_taxon") or params.taxon,
        link_lat=mindat_data.get("link_lat"),
        link_lng=mindat_data.get("link_lng"),
        link_radius_km=mindat_data.get("link_radius_km"),
    )

    tax = results.get("TAXONOMY")
    tax_data = (tax.data or {}) if tax else {}
    tax_status = tax.status if tax else "skipped"
    ot = results.get("OPENTREE")
    ot_data = (ot.data or {}) if ot else {}
    wr = results.get("WORMS")
    wr_data = (wr.data or {}) if wr else {}
    taxonomy_block = TaxonomyBlock(
        query=tax_data.get("query") or params.taxon,
        accepted_name=tax_data.get("accepted_name"),
        scientific_name=tax_data.get("scientific_name"),
        rank=tax_data.get("rank"),
        taxonomic_status=tax_data.get("taxonomic_status"),
        confidence=tax_data.get("confidence"),
        match_type=tax_data.get("match_type"),
        hierarchy=_safe_models(TaxonomyRank, tax_data.get("hierarchy") or []),
        pbdb_hierarchy=_safe_models(TaxonomyRank, tax_data.get("pbdb_hierarchy") or []),
        opentree_hierarchy=_safe_models(TaxonomyRank, ot_data.get("hierarchy") or []),
        worms_hierarchy=_safe_models(TaxonomyRank, wr_data.get("hierarchy") or []),
        gbif_usage_key=tax_data.get("gbif_usage_key"),
        gbif_url=tax_data.get("gbif_url"),
        pbdb_url=tax_data.get("pbdb_url"),
        opentree_url=ot_data.get("opentree_url"),
        worms_url=wr_data.get("worms_url"),
        worms_is_marine=(
            bool(wr_data["is_marine"]) if wr_data.get("is_marine") is not None else None
        ),
        worms_is_extinct=(
            bool(wr_data["is_extinct"]) if wr_data.get("is_extinct") is not None else None
        ),
        status=None if tax_status == "ok" else tax_status,
    )

    gp = results.get("GPLATES")
    gp_data = (gp.data or {}) if gp else {}
    extras: dict[str, Any] = {}
    if gp_data.get("reconstructed"):
        extras["gplates"] = gp_data["reconstructed"]

    gts = normalize_age_bounds(params.age_min, params.age_max)
    body = SynthesizeResponse(
        status="success",
        execution_time_ms=round(elapsed_ms, 2),
        cache_status=cache_status,
        query=QueryBlock(
            taxon=params.taxon,
            coordinates=Coordinates(lat=params.lat, lng=params.lng),
            radius_km=params.radius_km,
            gts_normalized_age=GtsNormalizedAge(
                epoch=gts.get("epoch"),  # type: ignore[arg-type]
                stage=gts.get("stage"),  # type: ignore[arg-type]
                age_min_ma=gts.get("age_min_ma"),  # type: ignore[arg-type]
                age_max_ma=gts.get("age_max_ma"),  # type: ignore[arg-type]
            ),
        ),
        taxonomy=taxonomy_block,
        geology=geology,
        paleoclimate_proxy=paleoclimate,
        occurrences=OccurrencesBlock(
            total_records=available_occurrences,
            features=features,
            view_all_url=view_all_url,
            browse_links=_occurrence_browse_links(params),
            source_totals=source_totals,
        ),
        specimens=specimens,
        media_3d=media,
        minerals=minerals_block,
        literature=literature,
        diagnostics=diagnostics,
        extras=extras,
    )
    return body.model_dump(mode="json")


@router.get("/synthesize")
async def synthesize(
    request: Request,
    response: Response,
    lat: float | None = Query(None, description="Latitude (decimal degrees)"),
    lng: float | None = Query(None, description="Longitude (decimal degrees)"),
    radius_km: float | None = Query(None, description="Search radius in km"),
    taxon: str | None = Query(
        None, description="Clade, genus, species, or mineral/geomaterial name"
    ),
    age_min: float | None = Query(None, description="Younger age bound (Ma)"),
    age_max: float | None = Query(None, description="Older age bound (Ma)"),
    limit: int | None = Query(
        None,
        ge=1,
        le=300,
        description="Max records per upstream source on first page (default 50, max 300)",
    ),
) -> dict:
    if lat is None and lng is None and not taxon:
        response.status_code = 400
        return {
            "status": "error",
            "detail": "Provide taxon and/or lat+lng",
        }

    radius = radius_km if radius_km is not None else settings.default_radius_km
    resolved_limit = limit if limit is not None else settings.occurrence_limit
    key = make_cache_key(
        lat=lat,
        lng=lng,
        radius_km=radius,
        taxon=taxon,
        age_min=age_min,
        age_max=age_max,
        limit=resolved_limit,
    )
    cached = cache.get(key)
    if cached is not None:
        response.headers["X-Cache"] = "HIT"
        out = dict(cached)
        out["cache_status"] = "HIT"
        # Refresh self-link for this host/request
        occ = dict(out.get("occurrences") or {})
        occ["view_all_url"] = str(request.url)
        out["occurrences"] = occ
        return out

    params = QueryParams(
        lat=lat,
        lng=lng,
        radius_km=radius,
        taxon=taxon,
        age_min=age_min,
        age_max=age_max,
        limit=resolved_limit,
    )

    t0 = time.perf_counter()

    # Phase 1: occurrence providers first so we can harvest coordinates.
    # Neotoma runs in parallel here (fixed v2 parser). The UI may still refresh
    # via /occurrences when the diagnostic is "waiting" on older API builds.
    occurrence_names = [
        ("PBDB", adapters.pbdb.fetch_and_parse),
        ("GBIF", adapters.gbif.fetch_and_parse),
        ("NEOTOMA", adapters.neotoma.fetch_and_parse),
    ]
    # Independent of coords — run alongside phase 1 for latency.
    parallel_names = [
        ("TAXONOMY", adapters.taxonomy.fetch_and_parse),
        ("IDIGBIO", adapters.idigbio.fetch_and_parse),
        ("MORPHOSOURCE", adapters.morphosource.fetch_and_parse),
        ("CROSSREF", adapters.crossref.fetch_and_parse),
        ("OPENALEX", adapters.openalex.fetch_and_parse),
        ("OPENTREE", adapters.opentree.fetch_and_parse),
        ("WORMS", adapters.worms.fetch_and_parse),
        ("GEOCASE", adapters.geocase.fetch_and_parse),
    ]

    phase1_task = asyncio.create_task(_run_named(occurrence_names, params))
    parallel_task = asyncio.create_task(_run_named(parallel_names, params))
    results = await phase1_task
    results.update(await parallel_task)

    # Prefer user coords; otherwise centroid of PBDB/GBIF/Neotoma hits.
    geo_params = params
    derived = False
    if params.lat is None or params.lng is None:
        centroid = _coords_from_occurrences(results)
        if centroid is not None:
            # Occurrence centroids are approximate — keep a usable Mindat/Macrostrat window.
            derived_radius = params.radius_km
            if derived_radius is None or derived_radius < 50:
                derived_radius = max(float(settings.default_radius_km), 100.0)
            geo_params = QueryParams(
                lat=centroid[0],
                lng=centroid[1],
                radius_km=derived_radius,
                taxon=params.taxon,
                age_min=params.age_min,
                age_max=params.age_max,
                limit=params.limit,
            )
            derived = True

    # Collect occurrence feature dicts (also used for GPlates age fallback + enrichment).
    enrich_feats: list[dict[str, Any]] = []
    for occ_key in OCCURRENCE_PROVIDERS:
        adapter = results.get(occ_key)
        if not adapter or adapter.status != "ok":
            continue
        for feat in (adapter.data or {}).get("features") or []:
            if isinstance(feat, dict):
                enrich_feats.append(feat)

    # Phase 2: adapters that need / benefit from coordinates (not GPlates — ages differ).
    geo_names = [
        ("MACROSTRAT", adapters.macrostrat.fetch_and_parse),
        ("MINDAT", adapters.mindat.fetch_and_parse),
        ("PALEOCLIMATE", adapters.paleoclimate.fetch_and_parse),
    ]
    results.update(await _run_named(geo_names, geo_params))

    # GPLATES: user/centroid lat+lng with query ages, else median occurrence age.
    gplates_age_min = params.age_min
    gplates_age_max = params.age_max
    if gplates_age_min is None and gplates_age_max is None:
        median_ma = adapters.gplates.median_occurrence_age(enrich_feats)
        if median_ma is not None:
            gplates_age_min = median_ma
            gplates_age_max = median_ma
    gplates_params = QueryParams(
        lat=geo_params.lat,
        lng=geo_params.lng,
        radius_km=geo_params.radius_km,
        taxon=geo_params.taxon,
        age_min=gplates_age_min,
        age_max=gplates_age_max,
        limit=geo_params.limit,
    )
    results.update(
        await _run_named([("GPLATES", adapters.gplates.fetch_and_parse)], gplates_params)
    )

    # Best-effort: fill missing occurrence paleocoords (feature age, else query ages).
    if enrich_feats:
        try:
            await adapters.gplates.enrich_occurrence_paleocoords(
                enrich_feats,
                query_age_min=params.age_min,
                query_age_max=params.age_max,
            )
        except Exception:  # noqa: BLE001 — enrichment must not fail synthesize
            pass

    elapsed_ms = (time.perf_counter() - t0) * 1000
    view_all_url = str(request.url)
    # Expose derived centroid in the query block when we filled lat/lng from occurrences.
    assemble_params = geo_params if derived else params
    payload = _assemble(
        assemble_params,
        results,
        elapsed_ms=elapsed_ms,
        cache_status="MISS",
        view_all_url=view_all_url,
    )
    cache.set(key, payload)
    response.headers["X-Cache"] = "MISS"
    return payload
