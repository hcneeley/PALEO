(() => {
  const DEFAULT_API = "https://upae-ff1k.onrender.com";
  /** Initial synthesize / fetch page size (not shown in the form). */
  const DEFAULT_LIMIT = 50;
  const MAX_LIMIT = 300;
  /** Upstream fetch chunk when the user pages past the local buffer. */
  const FETCH_PAGE_SIZE = 300;
  const PAGE_SIZE_CHOICES = [10, 25, 50, 100, 200, 300];
  /** @type {Record<string, object>} */
  const sectionPagers = {};

  const form = document.getElementById("search-form");
  const hint = document.getElementById("form-hint");
  const submitBtn = document.getElementById("submit-btn");
  const exampleBtn = document.getElementById("example-btn");
  const clearBtn = document.getElementById("clear-btn");
  const topBtn = document.getElementById("top-btn");
  const statusEl = document.getElementById("status");
  const resultsEl = document.getElementById("results");
  const sectionNav = document.getElementById("section-nav");
  const sectionNavList = document.getElementById("section-nav-list");
  let sectionScrollBound = false;
  /** @type {ReturnType<typeof setInterval> | null} */
  let synthesizeDotsTimer = null;

  function startSynthesizeDots() {
    stopSynthesizeDots();
    let n = 0;
    const tick = () => {
      n = (n % 3) + 1;
      submitBtn.textContent = `Synthesizing${".".repeat(n)}`;
    };
    tick();
    synthesizeDotsTimer = setInterval(tick, 400);
  }

  function stopSynthesizeDots() {
    if (synthesizeDotsTimer != null) {
      clearInterval(synthesizeDotsTimer);
      synthesizeDotsTimer = null;
    }
  }

  topBtn?.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    history.replaceState(null, "", window.location.pathname + window.location.search);
  });

  const THEME_KEY = "paleo-theme";
  const themeToggle = document.getElementById("theme-toggle");
  const themeToggleLabel = document.getElementById("theme-toggle-label");

  function currentTheme() {
    const t = document.documentElement.getAttribute("data-theme");
    return t === "dark" ? "dark" : "light";
  }

  function syncThemeToggle(theme) {
    if (!themeToggle) return;
    const next = theme === "dark" ? "light" : "dark";
    themeToggle.setAttribute("aria-label", `Switch to ${next} mode`);
    if (themeToggleLabel) {
      themeToggleLabel.textContent = next === "dark" ? "Dark" : "Light";
    }
  }

  /** @type {ReturnType<typeof setTimeout> | null} */
  let themeAnimTimer = null;
  const THEME_FADE_MS = 450;

  function applyTheme(theme, { animate = false } = {}) {
    const next = theme === "dark" ? "dark" : "light";
    const root = document.documentElement;
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (animate && !reduceMotion) {
      root.classList.add("theme-animating");
      if (themeAnimTimer != null) clearTimeout(themeAnimTimer);
      themeAnimTimer = setTimeout(() => {
        root.classList.remove("theme-animating");
        themeAnimTimer = null;
      }, THEME_FADE_MS);
    }

    root.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (_) {
      /* ignore quota / private mode */
    }
    syncThemeToggle(next);
  }

  applyTheme(currentTheme());
  themeToggle?.addEventListener("click", () => {
    applyTheme(currentTheme() === "dark" ? "light" : "dark", { animate: true });
  });

  /** @type {{ cancel: boolean, busy: boolean, ctx: object | null }} */
  const paging = { cancel: false, busy: false, ctx: null };
  /** @type {{ cancel: boolean, busy: boolean, ctx: object | null }} */
  const specimenPaging = { cancel: false, busy: false, ctx: null };

  /** @type {Array<{name:string,rank:string,t_age:number,b_age:number,color:string}>|null} */
  let icsIntervals = null;
  let icsLoadPromise = null;
  const CHRONO_RANKS = ["Eon", "Era", "Period", "Epoch", "Age"];
  const PHANEROZOIC_OLDER = 541;
  /** @type {{ full: boolean, payload: object | null }} */
  const agesChartState = { full: false, payload: null };

  function loadIcsIntervals() {
    if (icsIntervals) return Promise.resolve(icsIntervals);
    if (!icsLoadPromise) {
      icsLoadPromise = fetch("./ics-intervals.json?v=neotoma-inline-v1")
        .then((r) => (r.ok ? r.json() : { intervals: [] }))
        .then((j) => {
          icsIntervals = Array.isArray(j.intervals) ? j.intervals : [];
          return icsIntervals;
        })
        .catch(() => {
          icsIntervals = [];
          return icsIntervals;
        });
    }
    return icsLoadPromise;
  }

  loadIcsIntervals();

  function numOrNull(v) {
    if (v === "" || v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function queryAgeBounds(data, query) {
    const gts = data?.query?.gts_normalized_age || {};
    let younger = numOrNull(gts.age_min_ma);
    let older = numOrNull(gts.age_max_ma);
    if (younger == null) younger = numOrNull(query?.ageMin);
    if (older == null) older = numOrNull(query?.ageMax);
    if (younger != null && older != null && younger > older) {
      const tmp = younger;
      younger = older;
      older = tmp;
    }
    return { younger, older };
  }

  function intervalContains(iv, age) {
    const lo = Math.min(iv.t_age, iv.b_age);
    const hi = Math.max(iv.t_age, iv.b_age);
    return age >= lo && age <= hi;
  }

  function nameAtChronoRank(ageMa, rank, intervals) {
    if (ageMa == null || !Number.isFinite(ageMa) || !intervals?.length) return null;
    const hits = intervals.filter((i) => i.rank === rank && intervalContains(i, ageMa));
    if (!hits.length) return null;
    hits.sort(
      (a, b) => Math.abs(a.b_age - a.t_age) - Math.abs(b.b_age - b.t_age) || a.name.localeCompare(b.name)
    );
    return hits[0].name;
  }

  /** Resolve Eon→Age; ranges become "Oligocene–Pliocene" when bounds differ. */
  function resolveChronostratRange(older, younger, intervals) {
    const hi = older != null ? older : younger;
    const lo = younger != null ? younger : older;
    if (hi == null || !intervals?.length) return null;
    const out = {};
    for (const rank of CHRONO_RANKS) {
      const nOld = nameAtChronoRank(hi, rank, intervals);
      const nYoung = nameAtChronoRank(lo, rank, intervals);
      if (!nOld && !nYoung) continue;
      out[rank] = nOld && nYoung && nOld !== nYoung ? `${nOld}–${nYoung}` : nOld || nYoung;
    }
    return Object.keys(out).length ? out : null;
  }

  function formatMaPair(older, younger) {
    if (older == null && younger == null) return "";
    if (older != null && younger != null) {
      if (older === younger) return `${older} Ma`;
      return `${older}–${younger} Ma`;
    }
    if (older != null) return `${older} Ma`;
    return `${younger} Ma`;
  }

  function chronostratPlainListHtml(older, younger, intervals, heading) {
    const chrono = resolveChronostratRange(older, younger, intervals);
    if (!chrono && older == null && younger == null) return "";
    const maLine = formatMaPair(older, younger);
    const ranksHtml = chrono
      ? `<ol class="taxonomy-tree chrono-tree">${CHRONO_RANKS.filter((r) => chrono[r])
          .map(
            (r) =>
              `<li><span class="tax-rank">${esc(r)}</span> <span class="tax-name">${esc(
                chrono[r]
              )}</span></li>`
          )
          .join("")}</ol>`
      : "";
    return `<div class="chrono-plain">
      ${heading ? `<p class="sub">${esc(heading)}</p>` : ""}
      ${maLine ? `<p class="chrono-ma">${esc(maLine)}</p>` : ""}
      ${ranksHtml}
    </div>`;
  }

  function chronostratTaxonomyHtml(data, query, intervals) {
    const { younger, older } = queryAgeBounds(data, query);
    if (younger == null && older == null) return "";
    return chronostratPlainListHtml(older, younger, intervals, "Chronostratigraphy");
  }

  function collectAgeLayers(data, query) {
    const bounds = queryAgeBounds(data, query);
    const pbdb = [];
    for (const f of data.occurrences?.features || []) {
      const p = f.properties || {};
      if ((p.database_source || "").toUpperCase() !== "PBDB") continue;
      let older = numOrNull(p.max_ma);
      let younger = numOrNull(p.min_ma);
      if (older == null && younger == null) continue;
      if (older == null) older = younger;
      if (younger == null) younger = older;
      if (younger > older) {
        const t = younger;
        younger = older;
        older = t;
      }
      pbdb.push({
        older,
        younger,
        label: p.taxon_name || p.accepted_name || "PBDB",
      });
    }
    const macro = [];
    for (const u of data.geology?.macrostrat_units || []) {
      let older = numOrNull(u.age_bottom_ma);
      let younger = numOrNull(u.age_top_ma);
      if (older == null && younger == null) continue;
      if (older == null) older = younger;
      if (younger == null) younger = older;
      if (younger > older) {
        const t = younger;
        younger = older;
        older = t;
      }
      macro.push({
        older,
        younger,
        label: u.unit_name || "Unit",
      });
    }
    return { bounds, pbdb, macro };
  }

  function agesDomain(layers, full) {
    if (full) return { older: PHANEROZOIC_OLDER, younger: 0 };
    const ages = [];
    if (layers.bounds.older != null) ages.push(layers.bounds.older);
    if (layers.bounds.younger != null) ages.push(layers.bounds.younger);
    for (const r of layers.pbdb) {
      ages.push(r.older, r.younger);
    }
    for (const r of layers.macro) {
      ages.push(r.older, r.younger);
    }
    if (!ages.length) return { older: PHANEROZOIC_OLDER, younger: 0 };
    let older = Math.max(...ages);
    let younger = Math.min(...ages);
    const pad = Math.max((older - younger) * 0.08, 0.5);
    older = Math.min(PHANEROZOIC_OLDER, older + pad);
    younger = Math.max(0, younger - pad);
    if (older - younger < 1) {
      older = Math.min(PHANEROZOIC_OLDER, older + 0.5);
      younger = Math.max(0, younger - 0.5);
    }
    return { older, younger };
  }

  function icsColumnBands(rank, intervals, younger, older, yOf, x, width, showLabels) {
    const spanMin = Math.max((older - younger) * 0.02, 0.05);
    return (intervals || [])
      .filter((i) => i.rank === rank)
      .map((i) => {
        const top = Math.max(younger, Math.min(i.t_age, i.b_age));
        const bot = Math.min(older, Math.max(i.t_age, i.b_age));
        if (bot <= top) return "";
        const y1 = yOf(top);
        const y2 = yOf(bot);
        const h = Math.max(1, y2 - y1);
        const label =
          showLabels && h >= 12
            ? `<text x="${x + width / 2}" y="${y1 + Math.min(h / 2 + 3, h - 2)}" text-anchor="middle" class="ages-band-label">${esc(
                i.name
              )}</text>`
            : "";
        return `<rect x="${x}" y="${y1}" width="${width}" height="${h}" fill="${esc(
          i.color
        )}" stroke="rgba(12,18,16,0.4)" stroke-width="0.4">
          <title>${esc(i.name)} · ${esc(i.b_age)}–${esc(i.t_age)} Ma</title>
        </rect>${label}`;
      })
      .join("");
  }

  function overlayRange(x, width, y1, y2, fill, stroke, title) {
    const top = Math.min(y1, y2);
    const h = Math.max(2, Math.abs(y2 - y1));
    return `<rect x="${x}" y="${top}" width="${width}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.25" rx="2">
      <title>${esc(title)}</title>
    </rect>`;
  }

  /** Multi-column ICS chronostrat chart (CGMW colors) with range overlays. */
  function buildAgesChartSvg(layers, intervals, full, opts = {}) {
    const { older, younger } = agesDomain(layers, full);
    const span = older - younger || 1;
    const padT = 22;
    const padB = 32;
    const H = Math.max(360, Number(opts.height) || 480);
    const plotTop = padT;
    const plotH = H - padT - padB;
    const yOf = (age) => plotTop + ((age - younger) / span) * plotH;

    // Age rank = chronostratigraphic Stage on ICS charts; always include the column.
    const cols = [
      { rank: "Eon", label: "Eon", w: 62 },
      { rank: "Era", label: "Era", w: 52 },
      { rank: "Period", label: "Period", w: 70 },
      { rank: "Epoch", label: "Epoch", w: 78 },
      { rank: "Age", label: "Stage", w: span <= 120 ? 86 : 64 },
    ];

    let x = 8;
    const headers = [];
    const bands = [];
    for (const col of cols) {
      headers.push(
        `<text x="${x + col.w / 2}" y="${padT - 8}" text-anchor="middle" class="ages-track-label">${esc(
          col.label
        )}</text>`
      );
      // Stage labels when the band is tall enough; dense full-Phanerozoic still has tooltips.
      bands.push(icsColumnBands(col.rank, intervals, younger, older, yOf, x, col.w, true));
      x += col.w + 2;
    }

    const chartRight = x + 6;
    const axisX = chartRight;
    const ticks = [];
    const niceSteps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
    let step = 10;
    for (const s of niceSteps) {
      if (span / s <= 9) {
        step = s;
        break;
      }
    }
    const startTick = Math.ceil(younger / step) * step;
    for (let a = startTick; a <= older + 1e-9; a += step) {
      const y = yOf(a);
      ticks.push(
        `<line class="ages-axis-tick" x1="${axisX}" y1="${y}" x2="${axisX + 5}" y2="${y}"/>
         <text x="${axisX + 8}" y="${y + 3}" class="ages-tick">${esc(Number(a.toFixed(4)))}</text>`
      );
    }

    let trackX = axisX + 44;
    const trackW = 36;
    const trackGap = 14;
    const overlays = [];

    if (layers.bounds.older != null || layers.bounds.younger != null) {
      const qOld = layers.bounds.older ?? layers.bounds.younger;
      const qYoung = layers.bounds.younger ?? layers.bounds.older;
      overlays.push(
        `<text x="${trackX + trackW / 2}" y="${padT - 8}" text-anchor="middle" class="ages-track-label">Query</text>`
      );
      overlays.push(
        overlayRange(
          trackX,
          trackW,
          yOf(qYoung),
          yOf(qOld),
          "rgba(224,164,90,0.45)",
          "#e0a45a",
          `Query ${formatMaPair(qOld, qYoung)}`
        )
      );
      // Highlight band across ICS columns
      overlays.push(
        overlayRange(
          8,
          chartRight - 14,
          yOf(qYoung),
          yOf(qOld),
          "rgba(224,164,90,0.12)",
          "rgba(224,164,90,0.35)",
          `Query ${formatMaPair(qOld, qYoung)}`
        )
      );
      trackX += trackW + trackGap;
    }

    if (layers.pbdb.length) {
      overlays.push(
        `<text x="${trackX + trackW / 2}" y="${padT - 8}" text-anchor="middle" class="ages-track-label">PBDB</text>`
      );
      layers.pbdb.forEach((r, i) => {
        const inset = layers.pbdb.length > 1 ? (i / (layers.pbdb.length - 1 || 1)) * (trackW - 8) : trackW / 2 - 2;
        const xx = trackX + 4 + inset;
        overlays.push(`<line class="ages-track-pbdb" x1="${xx}" y1="${yOf(r.younger)}" x2="${xx}" y2="${yOf(r.older)}" stroke-width="2.4" stroke-linecap="round">
          <title>${esc(r.label)} ${esc(formatMaPair(r.older, r.younger))}</title>
        </line>`);
      });
      trackX += trackW + trackGap;
    }

    if (layers.macro.length) {
      overlays.push(
        `<text x="${trackX + trackW / 2}" y="${padT - 8}" text-anchor="middle" class="ages-track-label">Macrostrat</text>`
      );
      layers.macro.forEach((r, i) => {
        const inset = layers.macro.length > 1 ? (i / (layers.macro.length - 1 || 1)) * (trackW - 8) : trackW / 2 - 2;
        const xx = trackX + 4 + inset;
        overlays.push(`<line class="ages-track-macro" x1="${xx}" y1="${yOf(r.younger)}" x2="${xx}" y2="${yOf(r.older)}" stroke-width="2.4" stroke-linecap="round">
          <title>${esc(r.label)} ${esc(formatMaPair(r.older, r.younger))}</title>
        </line>`);
      });
      trackX += trackW + trackGap;
    }

    const usedW = Math.max(620, trackX + 8);
    return `<svg class="ages-svg" viewBox="0 0 ${usedW} ${H}" role="img" aria-label="ICS chronostratigraphic chart with age overlays">
      ${headers.join("")}
      ${bands.join("")}
      <rect class="ages-frame" x="8" y="${plotTop}" width="${chartRight - 14}" height="${plotH}" fill="none"/>
      <line class="ages-axis" x1="${axisX}" y1="${plotTop}" x2="${axisX}" y2="${plotTop + plotH}"/>
      ${ticks.join("")}
      ${overlays.join("")}
      <text x="8" y="${H - 10}" class="ages-caption">ICS chronostratigraphy (CGMW colors) · older ↓</text>
    </svg>`;
  }

  function agesPlainTextBlocks(layers, intervals, { listLimit = 8 } = {}) {
    const blocks = [];
    if (layers.bounds.older != null || layers.bounds.younger != null) {
      blocks.push(
        chronostratPlainListHtml(
          layers.bounds.older,
          layers.bounds.younger,
          intervals,
          "Query age"
        )
      );
    }
    if (layers.pbdb.length) {
      const older = Math.max(...layers.pbdb.map((r) => r.older));
      const younger = Math.min(...layers.pbdb.map((r) => r.younger));
      blocks.push(
        chronostratPlainListHtml(
          older,
          younger,
          intervals,
          `PBDB fossil ages (${layers.pbdb.length})`
        )
      );
      const rowsSrc =
        listLimit == null || layers.pbdb.length <= listLimit
          ? layers.pbdb
          : layers.pbdb.slice(0, listLimit);
      if (rowsSrc.length) {
        const rows = rowsSrc
          .map((r) => {
            const chrono = resolveChronostratRange(r.older, r.younger, intervals);
            const stage = chrono?.Age || chrono?.Epoch || "—";
            return `<li><span class="chrono-ma">${esc(formatMaPair(r.older, r.younger))}</span>
              <span class="item-meta"> · ${esc(stage)} · ${esc(r.label)}</span></li>`;
          })
          .join("");
        const more =
          listLimit != null && layers.pbdb.length > listLimit
            ? `<li class="item-meta">…and ${layers.pbdb.length - listLimit} more (open chart for full list)</li>`
            : "";
        blocks.push(`<ul class="list chrono-occ-list">${rows}${more}</ul>`);
      }
    }
    if (layers.macro.length) {
      const older = Math.max(...layers.macro.map((r) => r.older));
      const younger = Math.min(...layers.macro.map((r) => r.younger));
      blocks.push(
        chronostratPlainListHtml(
          older,
          younger,
          intervals,
          `Macrostrat site / unit ages (${layers.macro.length})`
        )
      );
    }
    return blocks.filter(Boolean).join("");
  }

  function agesSourceNotesHtml(layers) {
    const hasQuery = layers.bounds.older != null || layers.bounds.younger != null;
    const parts = [];
    if (hasQuery) {
      parts.push(
        `<li><span class="ages-leg query">Query</span> — age bounds you entered on the form (Ma).</li>`
      );
    }
    if (layers.pbdb.length) {
      parts.push(
        `<li><span class="ages-leg pbdb">PBDB</span> — fossil occurrence ages from the Paleobiology Database (when the organism lived).</li>`
      );
    }
    if (layers.macro.length) {
      parts.push(
        `<li><span class="ages-leg macro">Macrostrat</span> — age range of geologic units at sites where the fossil is found (host rock / locality age).</li>`
      );
    }
    if (!parts.length) return "";
    return `<ul class="ages-notes">${parts.join("")}</ul>`;
  }

  function refreshAgesCharts() {
    const { layers, intervals } = agesChartState.payload || {};
    if (!layers || !intervals) return;
    const host = document.getElementById("ages-chart-host");
    if (host) {
      host.innerHTML = buildAgesChartSvg(layers, intervals, agesChartState.full);
    }
    const popHost = document.getElementById("ages-popout-chart");
    if (popHost) {
      popHost.innerHTML = buildAgesChartSvg(layers, intervals, agesChartState.full, {
        height: 720,
      });
    }
    for (const id of ["ages-full-toggle", "ages-popout-full-toggle"]) {
      const btn = document.getElementById(id);
      if (btn) btn.textContent = agesChartState.full ? "Zoom to data" : "Full Phanerozoic";
    }
  }

  function closeAgesPopout() {
    const pop = document.getElementById("ages-popout");
    if (!pop) return;
    pop.hidden = true;
    document.body.classList.remove("ages-popout-open");
  }

  function disposeAgesPopout() {
    closeAgesPopout();
    document.querySelectorAll("#ages-popout").forEach((el) => el.remove());
  }

  function openAgesPopout() {
    const pop = document.getElementById("ages-popout");
    if (!pop || !agesChartState.payload) return;
    const { layers, intervals } = agesChartState.payload;
    // #results keeps a transform from its entrance animation, which would make
    // position:fixed center in the section instead of the viewport — hoist to body.
    if (pop.parentElement !== document.body) {
      document.body.appendChild(pop);
    }
    const chart = document.getElementById("ages-popout-chart");
    const detail = document.getElementById("ages-popout-detail");
    const notes = document.getElementById("ages-popout-notes");
    if (chart) {
      chart.innerHTML = buildAgesChartSvg(layers, intervals, agesChartState.full, {
        height: 720,
      });
    }
    if (notes) notes.innerHTML = agesSourceNotesHtml(layers);
    if (detail) {
      detail.innerHTML = agesPlainTextBlocks(layers, intervals, { listLimit: null });
    }
    const toggle = document.getElementById("ages-popout-full-toggle");
    if (toggle) {
      toggle.textContent = agesChartState.full ? "Zoom to data" : "Full Phanerozoic";
    }
    pop.hidden = false;
    document.body.classList.add("ages-popout-open");
    document.getElementById("ages-popout-close")?.focus();
  }

  /** @type {{
   *   coastlines: object | null,
   *   coastlineCache: { fossil: object | null, modern: object | null },
   *   apiBase: string,
   *   mode: "fossil" | "modern",
   *   plat: number,
   *   plng: number,
   *   presentLat: number | null,
   *   presentLng: number | null,
   *   timeMa: number,
   *   model: string,
   *   projection: "rectangular" | "orthographic",
   *   scale: number,
   *   panX: number,
   *   panY: number,
   *   centerLng: number,
   *   centerLat: number,
   *   dragging: boolean,
   *   lastX: number,
   *   lastY: number,
   *   loadToken: number,
   * }} */
  const paleomapState = {
    coastlines: null,
    coastlineCache: { fossil: null, modern: null },
    apiBase: "",
    mode: "fossil",
    plat: 0,
    plng: 0,
    presentLat: null,
    presentLng: null,
    timeMa: 0,
    model: "ZAHIROVIC2022",
    projection: "rectangular",
    scale: 1,
    panX: 0,
    panY: 0,
    centerLng: 0,
    centerLat: 0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    loadToken: 0,
  };

  const PALEOMAP_W = 720;
  const PALEOMAP_H = 400;

  function paleomapHasModernCoords() {
    return paleomapState.presentLat != null && paleomapState.presentLng != null;
  }

  function paleomapFocusPoint() {
    if (paleomapState.mode === "modern" && paleomapHasModernCoords()) {
      return { lat: paleomapState.presentLat, lng: paleomapState.presentLng };
    }
    return { lat: paleomapState.plat, lng: paleomapState.plng };
  }

  function paleomapActiveTimeMa() {
    return paleomapState.mode === "modern" ? 0 : paleomapState.timeMa;
  }

  function updatePaleomapModeButtons() {
    const host = document.getElementById("paleomap");
    if (!host) return;
    const canModern = paleomapHasModernCoords();
    host.querySelectorAll(".paleomap-mode-btn").forEach((btn) => {
      const mode = btn.getAttribute("data-mode");
      btn.classList.toggle("is-active", mode === paleomapState.mode);
      if (mode === "modern") {
        btn.disabled = !canModern;
        btn.title = canModern
          ? "Modern coastlines (0 Ma) centered on present-day location"
          : "Present-day coordinates unavailable";
      }
    });
  }

  function updatePaleomapLegend() {
    const host = document.getElementById("paleomap");
    if (!host) return;
    const land = host.querySelector(".paleomap-legend-land");
    const primary = host.querySelector(".paleomap-legend-primary");
    const secondary = host.querySelector(".paleomap-legend-secondary");
    if (paleomapState.mode === "modern") {
      if (land) land.textContent = "Modern continents (coastlines at 0 Ma)";
      if (primary) primary.textContent = "Modern location (present-day coords)";
      if (secondary) secondary.hidden = true;
    } else {
      if (land) land.textContent = "Reconstructed continents (coastlines at fossil age)";
      if (primary) primary.textContent = "Fossil coords (paleolocation at this age)";
      if (secondary) secondary.hidden = !paleomapHasModernCoords();
    }
  }

  function updatePaleomapStatus(extra) {
    const status = document.querySelector("#paleomap .paleomap-status");
    if (!status) return;
    if (extra) {
      status.textContent = extra;
      return;
    }
    const focus = paleomapFocusPoint();
    const time = paleomapActiveTimeMa();
    const modeLabel = paleomapState.mode === "modern" ? "Modern" : "Fossil";
    status.textContent = `${modeLabel} · ${Number(time).toFixed(1)} Ma · ${paleomapState.model} · ${focus.lat.toFixed(
      1
    )}°, ${focus.lng.toFixed(1)}°`;
  }

  function paleomapSectionHtml(gp) {
    if (!gp || gp.lat == null || gp.lng == null || gp.time_ma == null) return "";
    const hasPresent =
      gp.present_lat != null &&
      gp.present_lng != null &&
      Number.isFinite(Number(gp.present_lat)) &&
      Number.isFinite(Number(gp.present_lng));
    return `<div class="paleomap" id="paleomap" data-time-ma="${esc(String(gp.time_ma))}" data-model="${esc(
      gp.model || "ZAHIROVIC2022"
    )}" data-plat="${esc(String(gp.lat))}" data-plng="${esc(String(gp.lng))}" data-present-lat="${esc(
      String(gp.present_lat ?? "")
    )}" data-present-lng="${esc(String(gp.present_lng ?? ""))}">
      <div class="paleomap-toolbar">
        <div class="paleomap-mode" role="group" aria-label="Coordinate mode">
          <button type="button" class="ghost paleomap-mode-btn is-active" data-mode="fossil" title="Reconstructed continents at fossil age">Fossil coords</button>
          <button type="button" class="ghost paleomap-mode-btn" data-mode="modern" title="${
            hasPresent
              ? "Modern coastlines at 0 Ma"
              : "Present-day coordinates unavailable"
          }" ${hasPresent ? "" : "disabled"}>Modern location</button>
        </div>
        <div class="paleomap-proj" role="group" aria-label="Map projection">
          <button type="button" class="ghost paleomap-proj-btn is-active" data-proj="rectangular">Rectangular</button>
          <button type="button" class="ghost paleomap-proj-btn" data-proj="orthographic">Orthographic</button>
        </div>
        <div class="paleomap-zoom" role="group" aria-label="Zoom and reset">
          <button type="button" class="ghost" id="paleomap-zoom-in" title="Zoom in">+</button>
          <button type="button" class="ghost" id="paleomap-zoom-out" title="Zoom out">−</button>
          <button type="button" class="ghost" id="paleomap-reset" title="Reset view">Reset</button>
        </div>
      </div>
      <p class="hint paleomap-status">Loading continental reconstruction…</p>
      <div class="paleomap-frame" id="paleomap-frame" aria-busy="true"></div>
      <ul class="paleomap-legend" aria-label="Map legend">
        <li><span class="paleomap-swatch ocean" aria-hidden="true"></span> Ocean</li>
        <li><span class="paleomap-swatch land" aria-hidden="true"></span><span class="paleomap-legend-land">Reconstructed continents (coastlines at fossil age)</span></li>
        <li><span class="paleomap-swatch paleo" aria-hidden="true"></span><span class="paleomap-legend-primary">Fossil coords (paleolocation at this age)</span></li>
        <li class="paleomap-legend-secondary"${hasPresent ? "" : " hidden"}>
          <span class="paleomap-swatch present" aria-hidden="true"></span>
          <span class="paleomap-legend-secondary-label">Modern location (present-day coords)</span>
        </li>
      </ul>
      <p class="item-meta paleomap-caption">
        Toggle Fossil coords (paleogeography) or Modern location (0 Ma). Drag to pan · scroll to zoom.
        Coastlines from
        <a href="https://gwsdoc.gplates.org/reconstruction/reconstruct-coastlines/" target="_blank" rel="noopener">GPlates Web Service</a>.
      </p>
    </div>`;
  }

  function projectLonLat(lng, lat, state) {
    const w = PALEOMAP_W;
    const h = PALEOMAP_H;
    if (state.projection === "orthographic") {
      const λ0 = (state.centerLng * Math.PI) / 180;
      const φ0 = (state.centerLat * Math.PI) / 180;
      const λ = (Number(lng) * Math.PI) / 180;
      const φ = (Number(lat) * Math.PI) / 180;
      const cosc =
        Math.sin(φ0) * Math.sin(φ) + Math.cos(φ0) * Math.cos(φ) * Math.cos(λ - λ0);
      if (cosc < 0) return null; // far side of globe
      const x = Math.cos(φ) * Math.sin(λ - λ0);
      const y = Math.cos(φ0) * Math.sin(φ) - Math.sin(φ0) * Math.cos(φ) * Math.cos(λ - λ0);
      const R = Math.min(w, h) * 0.46;
      const cx = w / 2;
      const cy = h / 2;
      return [cx + x * R, cy - y * R];
    }
    // Rectangular (equirectangular)
    return [((Number(lng) + 180) / 360) * w, ((90 - Number(lat)) / 180) * h];
  }

  function geoRingToPathProjected(ring, state) {
    if (!Array.isArray(ring) || ring.length < 2) return "";
    const parts = [];
    let penDown = false;
    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const xy = projectLonLat(pt[0], pt[1], state);
      if (!xy) {
        penDown = false;
        continue;
      }
      parts.push(`${penDown ? "L" : "M"}${xy[0].toFixed(1)},${xy[1].toFixed(1)}`);
      penDown = true;
    }
    if (!parts.length) return "";
    return `${parts.join("")}Z`;
  }

  function geoJsonToContinentPathsProjected(fc, state) {
    const paths = [];
    for (const feat of fc?.features || []) {
      const geom = feat?.geometry;
      if (!geom) continue;
      if (geom.type === "Polygon" && Array.isArray(geom.coordinates)) {
        const d = geoRingToPathProjected(geom.coordinates[0], state);
        if (d) paths.push(d);
      } else if (geom.type === "MultiPolygon" && Array.isArray(geom.coordinates)) {
        for (const poly of geom.coordinates) {
          const d = geoRingToPathProjected(poly?.[0], state);
          if (d) paths.push(d);
        }
      }
    }
    return paths;
  }

  function paleomapViewTransform(state) {
    const cx = PALEOMAP_W / 2;
    const cy = PALEOMAP_H / 2;
    const s = state.scale;
    const tx = state.panX;
    const ty = state.panY;
    return `translate(${cx + tx} ${cy + ty}) scale(${s}) translate(${-cx} ${-cy})`;
  }

  function renderPaleomapSvgFromState() {
    const state = paleomapState;
    const w = PALEOMAP_W;
    const h = PALEOMAP_H;
    const paths = geoJsonToContinentPathsProjected(state.coastlines, state)
      .map((d) => `<path class="paleomap-land" d="${d}"/>`)
      .join("");

    let ocean = "";
    if (state.projection === "orthographic") {
      const R = Math.min(w, h) * 0.46;
      ocean = `<circle class="paleomap-ocean paleomap-globe" cx="${w / 2}" cy="${h / 2}" r="${R}"/>`;
    } else {
      ocean = `<rect class="paleomap-ocean" x="0" y="0" width="${w}" height="${h}"/>`;
    }

    // Inverse-scale radius AND stroke together so fill+ring stay one object under scene zoom.
    const inv = 1 / Math.max(state.scale, 0.001);
    const primaryR = (6 * inv).toFixed(2);
    const primaryStroke = (1.2 * inv).toFixed(2);
    const secondaryR = (5 * inv).toFixed(2);
    const secondaryStroke = (1.5 * inv).toFixed(2);

    let markers = "";
    if (state.mode === "modern" && paleomapHasModernCoords()) {
      const present = projectLonLat(state.presentLng, state.presentLat, state);
      if (present) {
        markers += `<circle class="paleomap-point" cx="${present[0]}" cy="${present[1]}" r="${primaryR}" stroke-width="${primaryStroke}">
          <title>Modern location ${state.presentLat.toFixed(2)}°, ${state.presentLng.toFixed(2)}°</title>
        </circle>`;
      }
    } else {
      const paleo = projectLonLat(state.plng, state.plat, state);
      if (paleo) {
        markers += `<circle class="paleomap-point" cx="${paleo[0]}" cy="${paleo[1]}" r="${primaryR}" stroke-width="${primaryStroke}">
          <title>Fossil paleolocation ${state.plat.toFixed(2)}°, ${state.plng.toFixed(2)}°</title>
        </circle>`;
      }
      if (paleomapHasModernCoords()) {
        const present = projectLonLat(state.presentLng, state.presentLat, state);
        if (present) {
          markers += `<circle class="paleomap-present" cx="${present[0]}" cy="${present[1]}" r="${secondaryR}" stroke-width="${secondaryStroke}">
            <title>Modern location ${state.presentLat.toFixed(2)}°, ${state.presentLng.toFixed(2)}°</title>
          </circle>`;
        }
      }
    }

    const modeLabel = state.mode === "modern" ? "Modern location" : "Fossil coords";
    const projLabel =
      state.projection === "orthographic" ? "Orthographic (globe)" : "Rectangular (equirectangular)";
    return `<svg class="paleomap-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Paleogeographic map, ${modeLabel}, ${projLabel}">
      <g class="paleomap-scene" transform="${paleomapViewTransform(state)}">
        ${ocean}
        ${paths}
        ${markers}
      </g>
    </svg>`;
  }

  function applyPaleomapTransformOnly() {
    const scene = document.querySelector("#paleomap-frame .paleomap-scene");
    if (scene) scene.setAttribute("transform", paleomapViewTransform(paleomapState));
  }

  function redrawPaleomap() {
    const frame = document.getElementById("paleomap-frame");
    if (!frame || !paleomapState.coastlines) return;
    frame.innerHTML = renderPaleomapSvgFromState();
    frame.classList.toggle("is-dragging", paleomapState.dragging);
  }

  function resetPaleomapView() {
    const focus = paleomapFocusPoint();
    paleomapState.scale = 1;
    paleomapState.panX = 0;
    paleomapState.panY = 0;
    paleomapState.centerLng = focus.lng;
    paleomapState.centerLat = focus.lat;
    redrawPaleomap();
  }

  async function fetchPaleomapCoastlines(mode) {
    const cacheKey = mode === "modern" ? "modern" : "fossil";
    const cached = paleomapState.coastlineCache[cacheKey];
    if (cached) return cached;
    const timeMa = mode === "modern" ? 0 : paleomapState.timeMa;
    const qs = new URLSearchParams({
      time_ma: String(timeMa),
      model: String(paleomapState.model),
    });
    const resp = await fetch(`${paleomapState.apiBase}/api/v1/paleomap?${qs.toString()}`);
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok || body.status !== "success") {
      throw new Error(body.detail || body.error || `HTTP ${resp.status}`);
    }
    paleomapState.coastlineCache[cacheKey] = body.coastlines;
    return body.coastlines;
  }

  async function applyPaleomapMode(mode, { resetView = true } = {}) {
    if (mode !== "fossil" && mode !== "modern") return;
    if (mode === "modern" && !paleomapHasModernCoords()) return;
    const token = ++paleomapState.loadToken;
    paleomapState.mode = mode;
    updatePaleomapModeButtons();
    updatePaleomapLegend();
    const frame = document.getElementById("paleomap-frame");
    updatePaleomapStatus(
      mode === "modern" ? "Loading modern coastlines…" : "Loading continental reconstruction…"
    );
    if (frame) frame.setAttribute("aria-busy", "true");
    try {
      const coastlines = await fetchPaleomapCoastlines(mode);
      if (token !== paleomapState.loadToken) return;
      paleomapState.coastlines = coastlines;
      if (resetView) resetPaleomapView();
      else redrawPaleomap();
      updatePaleomapStatus();
      if (frame) frame.setAttribute("aria-busy", "false");
    } catch (err) {
      if (token !== paleomapState.loadToken) return;
      updatePaleomapStatus(`Paleomap failed: ${err.message || err}`);
      if (frame) frame.setAttribute("aria-busy", "false");
    }
  }

  function wirePaleomapControls() {
    const host = document.getElementById("paleomap");
    const frame = document.getElementById("paleomap-frame");
    if (!host || !frame || host.dataset.controlsWired === "1") return;
    host.dataset.controlsWired = "1";

    host.querySelectorAll(".paleomap-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-mode");
        if (mode !== "fossil" && mode !== "modern") return;
        if (mode === paleomapState.mode) return;
        applyPaleomapMode(mode);
      });
    });
    host.querySelectorAll(".paleomap-proj-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const proj = btn.getAttribute("data-proj");
        if (proj !== "rectangular" && proj !== "orthographic") return;
        paleomapState.projection = proj;
        host.querySelectorAll(".paleomap-proj-btn").forEach((b) => {
          b.classList.toggle("is-active", b === btn);
        });
        resetPaleomapView();
      });
    });
    document.getElementById("paleomap-zoom-in")?.addEventListener("click", () => {
      paleomapState.scale = Math.min(8, paleomapState.scale * 1.25);
      redrawPaleomap();
    });
    document.getElementById("paleomap-zoom-out")?.addEventListener("click", () => {
      paleomapState.scale = Math.max(0.4, paleomapState.scale / 1.25);
      redrawPaleomap();
    });
    document.getElementById("paleomap-reset")?.addEventListener("click", () => {
      resetPaleomapView();
    });

    // Interactions on the frame so SVG redraws don't drop listeners mid-drag.
    frame.addEventListener(
      "wheel",
      (event) => {
        if (!paleomapState.coastlines) return;
        event.preventDefault();
        const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
        paleomapState.scale = Math.min(8, Math.max(0.4, paleomapState.scale * factor));
        redrawPaleomap();
      },
      { passive: false }
    );

    frame.addEventListener("pointerdown", (event) => {
      if (!paleomapState.coastlines) return;
      if (event.target.closest("button")) return;
      paleomapState.dragging = true;
      paleomapState.lastX = event.clientX;
      paleomapState.lastY = event.clientY;
      frame.classList.add("is-dragging");
      frame.setPointerCapture(event.pointerId);
    });
    frame.addEventListener("pointermove", (event) => {
      if (!paleomapState.dragging) return;
      const dx = event.clientX - paleomapState.lastX;
      const dy = event.clientY - paleomapState.lastY;
      paleomapState.lastX = event.clientX;
      paleomapState.lastY = event.clientY;
      if (paleomapState.projection === "orthographic") {
        paleomapState.centerLng =
          ((((paleomapState.centerLng - dx * 0.35) % 360) + 540) % 360) - 180;
        paleomapState.centerLat = Math.max(
          -89,
          Math.min(89, paleomapState.centerLat + dy * 0.35)
        );
        redrawPaleomap();
      } else {
        paleomapState.panX += dx;
        paleomapState.panY += dy;
        applyPaleomapTransformOnly();
      }
    });
    const endDrag = (event) => {
      if (!paleomapState.dragging) return;
      paleomapState.dragging = false;
      frame.classList.remove("is-dragging");
      try {
        frame.releasePointerCapture(event.pointerId);
      } catch (_) {
        /* ignore */
      }
    };
    frame.addEventListener("pointerup", endDrag);
    frame.addEventListener("pointercancel", endDrag);
  }

  async function loadPaleomap(apiBase) {
    const host = document.getElementById("paleomap");
    if (!host) return;
    const timeMa = Number(host.dataset.timeMa);
    const model = host.dataset.model || "ZAHIROVIC2022";
    const plat = Number(host.dataset.plat);
    const plng = Number(host.dataset.plng);
    const presentLatRaw = host.dataset.presentLat || "";
    const presentLngRaw = host.dataset.presentLng || "";
    if (!apiBase || !Number.isFinite(timeMa) || !Number.isFinite(plat) || !Number.isFinite(plng)) {
      updatePaleomapStatus("Paleomap unavailable.");
      return;
    }
    paleomapState.apiBase = apiBase;
    paleomapState.plat = plat;
    paleomapState.plng = plng;
    paleomapState.timeMa = timeMa;
    paleomapState.model = model;
    paleomapState.presentLat =
      presentLatRaw !== "" && Number.isFinite(Number(presentLatRaw)) ? Number(presentLatRaw) : null;
    paleomapState.presentLng =
      presentLngRaw !== "" && Number.isFinite(Number(presentLngRaw)) ? Number(presentLngRaw) : null;
    paleomapState.coastlines = null;
    paleomapState.coastlineCache = { fossil: null, modern: null };
    paleomapState.mode = "fossil";
    paleomapState.projection = "rectangular";
    paleomapState.scale = 1;
    paleomapState.panX = 0;
    paleomapState.panY = 0;
    paleomapState.centerLng = plng;
    paleomapState.centerLat = plat;
    wirePaleomapControls();
    updatePaleomapModeButtons();
    updatePaleomapLegend();
    await applyPaleomapMode("fossil", { resetView: true });
  }

  /** Macrostrat Wright et al. land/sea paleogeography (separate from GPlates). */
  const macropaleoState = {
    land: null,
    apiBase: "",
    timeMa: 0,
    plat: null,
    plng: null,
    presentLat: null,
    presentLng: null,
    projection: "rectangular",
    scale: 1,
    panX: 0,
    panY: 0,
    centerLng: 0,
    centerLat: 0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    loadToken: 0,
  };

  function deriveMacroPaleoAgeMa(data, query) {
    const gp = data?.extras?.gplates;
    if (gp && gp.time_ma != null && Number.isFinite(Number(gp.time_ma))) {
      return Number(gp.time_ma);
    }
    const amin = query?.age_min != null ? Number(query.age_min) : NaN;
    const amax = query?.age_max != null ? Number(query.age_max) : NaN;
    if (Number.isFinite(amin) && Number.isFinite(amax)) return (amin + amax) / 2;
    if (Number.isFinite(amax)) return amax;
    if (Number.isFinite(amin)) return amin;
    return null;
  }

  function macropaleoSectionHtml(data, query) {
    const age = deriveMacroPaleoAgeMa(data, query);
    if (age == null || !Number.isFinite(age) || age < 0 || age > 550) return "";
    const gp = data?.extras?.gplates || {};
    const plat = gp.lat != null ? String(gp.lat) : "";
    const plng = gp.lng != null ? String(gp.lng) : "";
    const presentLat = gp.present_lat != null ? String(gp.present_lat) : "";
    const presentLng = gp.present_lng != null ? String(gp.present_lng) : "";
    return `<div class="paleomap" id="macropaleo" data-time-ma="${esc(String(age))}" data-plat="${esc(
      plat
    )}" data-plng="${esc(plng)}" data-present-lat="${esc(presentLat)}" data-present-lng="${esc(presentLng)}">
      <div class="paleomap-toolbar">
        <div class="paleomap-proj" role="group" aria-label="Map projection">
          <button type="button" class="ghost macropaleo-proj-btn is-active" data-proj="rectangular">Rectangular</button>
          <button type="button" class="ghost macropaleo-proj-btn" data-proj="orthographic">Orthographic</button>
        </div>
        <div class="paleomap-zoom" role="group" aria-label="Zoom and reset">
          <button type="button" class="ghost" id="macropaleo-zoom-in" title="Zoom in">+</button>
          <button type="button" class="ghost" id="macropaleo-zoom-out" title="Zoom out">−</button>
          <button type="button" class="ghost" id="macropaleo-reset" title="Reset view">Reset</button>
        </div>
      </div>
      <p class="hint paleomap-status" id="macropaleo-status">Loading Macrostrat land/sea reconstruction…</p>
      <div class="paleomap-frame" id="macropaleo-frame" aria-busy="true"></div>
      <ul class="paleomap-legend" aria-label="Map legend">
        <li><span class="paleomap-swatch ocean" aria-hidden="true"></span> Ocean / flooded areas</li>
        <li><span class="paleomap-swatch land" aria-hidden="true"></span> Emergent land (Macrostrat paleogeography)</li>
        <li><span class="paleomap-swatch paleo" aria-hidden="true"></span> Paleolocation (when GPlates available)</li>
        <li><span class="paleomap-swatch present" aria-hidden="true"></span> Present-day location (when known)</li>
      </ul>
      <p class="item-meta paleomap-caption">
        Land vs sea from Macrostrat (Wright et al. 2013), separate from GPlates rotated coastlines.
        Drag to pan · scroll to zoom.
        <a href="https://macrostrat.org/api/v2/paleogeography" target="_blank" rel="noopener">API</a>.
      </p>
    </div>`;
  }

  function macropaleoFocusPoint() {
    if (macropaleoState.plat != null && macropaleoState.plng != null) {
      return { lat: macropaleoState.plat, lng: macropaleoState.plng };
    }
    if (macropaleoState.presentLat != null && macropaleoState.presentLng != null) {
      return { lat: macropaleoState.presentLat, lng: macropaleoState.presentLng };
    }
    return { lat: 0, lng: 0 };
  }

  function updateMacropaleoStatus(extra) {
    const status = document.getElementById("macropaleo-status");
    if (!status) return;
    if (extra) {
      status.textContent = extra;
      return;
    }
    const focus = macropaleoFocusPoint();
    const n = macropaleoState.land?.features?.length ?? 0;
    status.textContent = `${Number(macropaleoState.timeMa).toFixed(0)} Ma · ${n} land polygon(s) · focus ${focus.lat.toFixed(
      1
    )}°, ${focus.lng.toFixed(1)}°`;
  }

  function renderMacropaleoSvgFromState() {
    const state = macropaleoState;
    const w = PALEOMAP_W;
    const h = PALEOMAP_H;
    const paths = geoJsonToContinentPathsProjected(state.land, state)
      .map((d) => `<path class="paleomap-land" d="${d}"/>`)
      .join("");

    let ocean = "";
    if (state.projection === "orthographic") {
      const R = Math.min(w, h) * 0.46;
      ocean = `<circle class="paleomap-ocean paleomap-globe" cx="${w / 2}" cy="${h / 2}" r="${R}"/>`;
    } else {
      ocean = `<rect class="paleomap-ocean" x="0" y="0" width="${w}" height="${h}"/>`;
    }

    const inv = 1 / Math.max(state.scale, 0.001);
    const primaryR = (6 * inv).toFixed(2);
    const primaryStroke = (1.2 * inv).toFixed(2);
    const secondaryR = (5 * inv).toFixed(2);
    const secondaryStroke = (1.5 * inv).toFixed(2);

    let markers = "";
    if (state.plat != null && state.plng != null) {
      const paleo = projectLonLat(state.plng, state.plat, state);
      if (paleo) {
        markers += `<circle class="paleomap-point" cx="${paleo[0]}" cy="${paleo[1]}" r="${primaryR}" stroke-width="${primaryStroke}">
          <title>Paleolocation ${state.plat.toFixed(2)}°, ${state.plng.toFixed(2)}°</title>
        </circle>`;
      }
    }
    if (state.presentLat != null && state.presentLng != null) {
      const present = projectLonLat(state.presentLng, state.presentLat, state);
      if (present) {
        markers += `<circle class="paleomap-present" cx="${present[0]}" cy="${present[1]}" r="${secondaryR}" stroke-width="${secondaryStroke}">
          <title>Modern location ${state.presentLat.toFixed(2)}°, ${state.presentLng.toFixed(2)}°</title>
        </circle>`;
      }
    }

    const projLabel =
      state.projection === "orthographic" ? "Orthographic (globe)" : "Rectangular (equirectangular)";
    return `<svg class="paleomap-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Macrostrat paleogeography map, ${projLabel}">
      <g class="paleomap-scene" transform="${paleomapViewTransform(state)}">
        ${ocean}
        ${paths}
        ${markers}
      </g>
    </svg>`;
  }

  function applyMacropaleoTransformOnly() {
    const scene = document.querySelector("#macropaleo-frame .paleomap-scene");
    if (scene) scene.setAttribute("transform", paleomapViewTransform(macropaleoState));
  }

  function redrawMacropaleo() {
    const frame = document.getElementById("macropaleo-frame");
    if (!frame || !macropaleoState.land) return;
    frame.innerHTML = renderMacropaleoSvgFromState();
    frame.classList.toggle("is-dragging", macropaleoState.dragging);
  }

  function resetMacropaleoView() {
    const focus = macropaleoFocusPoint();
    macropaleoState.scale = 1;
    macropaleoState.panX = 0;
    macropaleoState.panY = 0;
    macropaleoState.centerLng = focus.lng;
    macropaleoState.centerLat = focus.lat;
    redrawMacropaleo();
  }

  function wireMacropaleoControls() {
    const host = document.getElementById("macropaleo");
    const frame = document.getElementById("macropaleo-frame");
    if (!host || !frame || host.dataset.controlsWired === "1") return;
    host.dataset.controlsWired = "1";

    host.querySelectorAll(".macropaleo-proj-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const proj = btn.getAttribute("data-proj");
        if (proj !== "rectangular" && proj !== "orthographic") return;
        macropaleoState.projection = proj;
        host.querySelectorAll(".macropaleo-proj-btn").forEach((b) => {
          b.classList.toggle("is-active", b === btn);
        });
        resetMacropaleoView();
      });
    });
    document.getElementById("macropaleo-zoom-in")?.addEventListener("click", () => {
      macropaleoState.scale = Math.min(8, macropaleoState.scale * 1.25);
      redrawMacropaleo();
    });
    document.getElementById("macropaleo-zoom-out")?.addEventListener("click", () => {
      macropaleoState.scale = Math.max(0.4, macropaleoState.scale / 1.25);
      redrawMacropaleo();
    });
    document.getElementById("macropaleo-reset")?.addEventListener("click", () => {
      resetMacropaleoView();
    });

    frame.addEventListener(
      "wheel",
      (event) => {
        if (!macropaleoState.land) return;
        event.preventDefault();
        const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
        macropaleoState.scale = Math.min(8, Math.max(0.4, macropaleoState.scale * factor));
        redrawMacropaleo();
      },
      { passive: false }
    );

    frame.addEventListener("pointerdown", (event) => {
      if (!macropaleoState.land) return;
      if (event.target.closest("button")) return;
      macropaleoState.dragging = true;
      macropaleoState.lastX = event.clientX;
      macropaleoState.lastY = event.clientY;
      frame.classList.add("is-dragging");
      frame.setPointerCapture(event.pointerId);
    });
    frame.addEventListener("pointermove", (event) => {
      if (!macropaleoState.dragging) return;
      const dx = event.clientX - macropaleoState.lastX;
      const dy = event.clientY - macropaleoState.lastY;
      macropaleoState.lastX = event.clientX;
      macropaleoState.lastY = event.clientY;
      if (macropaleoState.projection === "orthographic") {
        macropaleoState.centerLng =
          ((((macropaleoState.centerLng - dx * 0.35) % 360) + 540) % 360) - 180;
        macropaleoState.centerLat = Math.max(
          -89,
          Math.min(89, macropaleoState.centerLat + dy * 0.35)
        );
        redrawMacropaleo();
      } else {
        macropaleoState.panX += dx;
        macropaleoState.panY += dy;
        applyMacropaleoTransformOnly();
      }
    });
    const endDrag = (event) => {
      if (!macropaleoState.dragging) return;
      macropaleoState.dragging = false;
      frame.classList.remove("is-dragging");
      try {
        frame.releasePointerCapture(event.pointerId);
      } catch (_) {
        /* ignore */
      }
    };
    frame.addEventListener("pointerup", endDrag);
    frame.addEventListener("pointercancel", endDrag);
  }

  async function loadMacropaleo(apiBase) {
    const host = document.getElementById("macropaleo");
    if (!host) return;
    const frame = document.getElementById("macropaleo-frame");
    const timeMa = Number(host.dataset.timeMa);
    const platRaw = host.dataset.plat || "";
    const plngRaw = host.dataset.plng || "";
    const presentLatRaw = host.dataset.presentLat || "";
    const presentLngRaw = host.dataset.presentLng || "";
    if (!apiBase || !Number.isFinite(timeMa)) {
      updateMacropaleoStatus("Macrostrat paleogeography unavailable.");
      return;
    }

    macropaleoState.apiBase = apiBase;
    macropaleoState.timeMa = timeMa;
    macropaleoState.plat =
      platRaw !== "" && Number.isFinite(Number(platRaw)) ? Number(platRaw) : null;
    macropaleoState.plng =
      plngRaw !== "" && Number.isFinite(Number(plngRaw)) ? Number(plngRaw) : null;
    macropaleoState.presentLat =
      presentLatRaw !== "" && Number.isFinite(Number(presentLatRaw)) ? Number(presentLatRaw) : null;
    macropaleoState.presentLng =
      presentLngRaw !== "" && Number.isFinite(Number(presentLngRaw)) ? Number(presentLngRaw) : null;
    macropaleoState.land = null;
    macropaleoState.projection = "rectangular";
    macropaleoState.scale = 1;
    macropaleoState.panX = 0;
    macropaleoState.panY = 0;
    const focus = macropaleoFocusPoint();
    macropaleoState.centerLng = focus.lng;
    macropaleoState.centerLat = focus.lat;
    wireMacropaleoControls();

    const token = ++macropaleoState.loadToken;
    updateMacropaleoStatus("Loading Macrostrat land/sea reconstruction…");
    if (frame) frame.setAttribute("aria-busy", "true");
    try {
      const qs = new URLSearchParams({ time_ma: String(timeMa) });
      const resp = await fetch(`${apiBase}/api/v1/macrostrat-paleogeography?${qs.toString()}`);
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok || body.status !== "success") {
        throw new Error(body.detail || body.error || `HTTP ${resp.status}`);
      }
      if (token !== macropaleoState.loadToken) return;
      macropaleoState.land = body.land;
      macropaleoState.timeMa = body.time_ma != null ? Number(body.time_ma) : timeMa;
      resetMacropaleoView();
      updateMacropaleoStatus();
      if (frame) frame.setAttribute("aria-busy", "false");
    } catch (err) {
      if (token !== macropaleoState.loadToken) return;
      updateMacropaleoStatus(`Macrostrat paleogeography failed: ${err.message || err}`);
      if (frame) frame.setAttribute("aria-busy", "false");
    }
  }

  function agesSectionHtml(data, query, intervals) {
    const layers = collectAgeLayers(data, query);
    const hasQuery = layers.bounds.older != null || layers.bounds.younger != null;
    const hasAny = hasQuery || layers.pbdb.length > 0 || layers.macro.length > 0;
    if (!hasAny) {
      return `<p class="empty">No numeric ages to plot (needs query bounds, PBDB Ma, or Macrostrat units).</p>`;
    }
    agesChartState.payload = { layers, intervals };
    const svg = buildAgesChartSvg(layers, intervals, agesChartState.full);
    const legend = [
      hasQuery ? `<span class="ages-leg query">Query bounds</span>` : "",
      layers.pbdb.length
        ? `<span class="ages-leg pbdb">PBDB · fossil ages (${layers.pbdb.length})</span>`
        : "",
      layers.macro.length
        ? `<span class="ages-leg macro">Macrostrat · site ages (${layers.macro.length})</span>`
        : "",
    ]
      .filter(Boolean)
      .join("");
    const plain = agesPlainTextBlocks(layers, intervals, { listLimit: 8 });
    const notes = agesSourceNotesHtml(layers);
    return `<div class="ages-toolbar">
        <button type="button" class="linkish" id="ages-full-toggle">${
          agesChartState.full ? "Zoom to data" : "Full Phanerozoic"
        }</button>
        <div class="ages-legend">${legend}</div>
      </div>
      ${notes}
      <button type="button" class="ages-chart-open" id="ages-chart-open" aria-haspopup="dialog" aria-controls="ages-popout">
        <div id="ages-chart-host" class="ages-chart-host">${svg}</div>
        <span class="ages-click-hint">Click for more info</span>
      </button>
      <p class="ages-attribution item-meta">Interval names &amp; colours follow the ICS chronostratigraphic chart (CGMW colouring via Macrostrat international timescales).</p>
      <div class="ages-plain-wrap">${plain}</div>
      <div id="ages-popout" class="ages-popout" hidden role="dialog" aria-modal="true" aria-labelledby="ages-popout-title">
        <div class="ages-popout-backdrop" data-ages-close tabindex="-1"></div>
        <div class="ages-popout-panel">
          <header class="ages-popout-head">
            <h3 id="ages-popout-title">Ages · ICS chronostratigraphy</h3>
            <button type="button" class="ghost ages-popout-close" id="ages-popout-close" aria-label="Close">Close</button>
          </header>
          <div class="ages-toolbar">
            <button type="button" class="linkish" id="ages-popout-full-toggle">${
              agesChartState.full ? "Zoom to data" : "Full Phanerozoic"
            }</button>
            <div class="ages-legend">${legend}</div>
          </div>
          <div id="ages-popout-notes" class="ages-popout-notes">${notes}</div>
          <div id="ages-popout-chart" class="ages-chart-host ages-popout-chart">${svg}</div>
          <div id="ages-popout-detail" class="ages-plain-wrap ages-popout-detail">${plain}</div>
        </div>
      </div>`;
  }

  function wireAgesChartToggle() {
    if (!agesChartState.payload) return;

    const bindFullToggle = (id) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        agesChartState.full = !agesChartState.full;
        refreshAgesCharts();
      });
    };
    bindFullToggle("ages-full-toggle");
    bindFullToggle("ages-popout-full-toggle");

    document.getElementById("ages-chart-open")?.addEventListener("click", () => openAgesPopout());
    document.getElementById("ages-popout-close")?.addEventListener("click", () => closeAgesPopout());
    document.querySelector("#ages-popout [data-ages-close]")?.addEventListener("click", () => closeAgesPopout());
  }

  if (!window.__agesEscWired) {
    window.__agesEscWired = true;
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      const pop = document.getElementById("ages-popout");
      if (pop && !pop.hidden) closeAgesPopout();
    });
  }

  function patchNeotomaDiagnostic(data, status, error, recordCount) {
    const diags = data.diagnostics || [];
    const idx = diags.findIndex((d) => d.provider === "NEOTOMA");
    const row = {
      provider: "NEOTOMA",
      status,
      error: error || null,
      record_count: recordCount || 0,
      elapsed_ms: null,
    };
    if (idx >= 0) diags[idx] = { ...diags[idx], ...row };
    else diags.push(row);
    data.diagnostics = diags;
  }

  async function fetchDeferredNeotoma(apiBase, query, data) {
    const waiting = (data.diagnostics || []).some(
      (d) => d.provider === "NEOTOMA" && d.status === "waiting"
    );
    if (!waiting) return;
    if (!query?.taxon) {
      patchNeotomaDiagnostic(data, "skipped", "taxon required", 0);
      renderStatus(data);
      return;
    }

    renderStatus(data);
    try {
      const qs = new URLSearchParams({
        provider: "NEOTOMA",
        taxon: query.taxon,
        limit: String(query.limit || DEFAULT_LIMIT),
      });
      if (query.lat !== "" && query.lat != null) qs.set("lat", query.lat);
      if (query.lng !== "" && query.lng != null) qs.set("lng", query.lng);
      if (query.radius !== "" && query.radius != null) qs.set("radius_km", query.radius);
      if (query.ageMin) qs.set("age_min", query.ageMin);
      if (query.ageMax) qs.set("age_max", query.ageMax);

      const resp = await fetch(`${apiBase}/api/v1/occurrences?${qs.toString()}`);
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok || body.status === "error") {
        patchNeotomaDiagnostic(
          data,
          "error",
          body.detail || body.error || `HTTP ${resp.status}`,
          0
        );
        renderStatus(data);
        return;
      }

      const feats = (Array.isArray(body.features) ? body.features : []).filter((f) => {
        const p = f?.properties || {};
        const coords = f?.geometry?.coordinates;
        const hasCoords = Array.isArray(coords) && coords.length >= 2;
        const hasName = Boolean(p.taxon_name || p.accepted_name);
        const hasId = Boolean(p.occurrence_id);
        return hasCoords && (hasName || hasId);
      });
      data.occurrences = data.occurrences || { features: [], source_totals: [] };
      data.occurrences.features = [...(data.occurrences.features || []), ...feats];

      const totals = data.occurrences.source_totals || [];
      const ti = totals.findIndex((s) => s.provider === "NEOTOMA");
      const neoHasMore = Boolean(body.has_more);
      const neoTotal = {
        provider: "NEOTOMA",
        returned: feats.length,
        total: body.total != null ? Number(body.total) : null,
        has_more: neoHasMore,
      };
      if (ti >= 0) totals[ti] = neoTotal;
      else totals.push(neoTotal);
      data.occurrences.source_totals = totals;

      // Recompute available total from source_totals (prefer upstream totals).
      data.occurrences.total_records = totals.reduce((sum, s) => {
        if (s.total != null && Number.isFinite(Number(s.total))) return sum + Number(s.total);
        return sum + (Number(s.returned) || 0);
      }, 0);

      patchNeotomaDiagnostic(
        data,
        "ok",
        feats.length ? null : "No Neotoma occurrences for this taxon",
        feats.length
      );
      renderStatus(data);

      if (paging.ctx) {
        const neo = paging.ctx.providers?.NEOTOMA;
        if (neo) {
          neo.loaded = feats.length;
          neo.offset = body.next_offset != null ? body.next_offset : feats.length;
          neo.total = body.total != null ? Number(body.total) : neo.total;
          neo.hasMore = neoHasMore;
        }
        paging.ctx.hasMore = anyProviderHasMore(paging.ctx.providers);
      }
      const occPager = sectionPagers.occ;
      if (occPager && feats.length) {
        occPager.items.push(...feats);
        occPager.availableTotal = occurrenceAvailableCount(data);
        // Re-render current page (Neotoma rows appear when user pages to them).
        const start = occPager.page * occPager.size;
        const bodyEl = document.getElementById("occ-body");
        if (bodyEl) {
          bodyEl.innerHTML = occPager.items
            .slice(start, start + occPager.size)
            .map(occRowHtml)
            .join("");
        }
        const status = document.querySelector(`[data-pager-status="occ"]`);
        const next = document.querySelector(`[data-pager-next="occ"]`);
        if (status) {
          const loaded = occPager.items.length;
          const end = Math.min(loaded, start + occPager.size);
          const catalog = occPager.availableTotal;
          status.innerHTML = `<strong>${esc(`${start + 1}–${Math.max(start + 1, end)}`)}</strong> of ${esc(
            loaded.toLocaleString()
          )} loaded${
            catalog != null && catalog > loaded
              ? ` · ${esc(catalog.toLocaleString())} available`
              : ""
          }`;
        }
        if (next) next.disabled = !(start + occPager.size < occPager.items.length || paging.ctx?.hasMore);
      }
    } catch (err) {
      patchNeotomaDiagnostic(data, "error", String(err.message || err), 0);
      renderStatus(data);
    }
  }

  function resolveApiBase() {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = (params.get("api") || "").trim().replace(/\/$/, "");
    return fromQuery || DEFAULT_API;
  }

  function fieldIds() {
    return ["taxon", "lat", "lng", "radius_km", "age_min", "age_max"];
  }

  exampleBtn.addEventListener("click", () => {
    document.getElementById("taxon").value = "Canis dirus";
    document.getElementById("lat").value = "34.05";
    document.getElementById("lng").value = "-118.25";
    document.getElementById("radius_km").value = "500";
    document.getElementById("age_min").value = "";
    document.getElementById("age_max").value = "";
  });

  clearBtn.addEventListener("click", () => {
    paging.cancel = true;
    paging.busy = false;
    paging.ctx = null;
    specimenPaging.cancel = true;
    specimenPaging.busy = false;
    specimenPaging.ctx = null;
    for (const id of fieldIds()) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.value = "";
    }
    Object.keys(sectionPagers).forEach((k) => delete sectionPagers[k]);
    hint.textContent = "Provide a taxon/mineral and/or lat + lng.";
    hint.classList.remove("error");
    statusEl.hidden = true;
    statusEl.innerHTML = "";
    disposeAgesPopout();
    resultsEl.hidden = true;
    resultsEl.innerHTML = "";
    hideSectionNav();
    document.getElementById("taxon").focus();
  });

  /** Read only the typed value — never the placeholder attribute. */
  function fieldValue(id) {
    const el = document.getElementById(id);
    if (!el) return "";
    const raw = el.value;
    if (raw == null) return "";
    return String(raw).trim();
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    hint.textContent = "";
    hint.classList.remove("error");
    paging.cancel = true;
    paging.busy = false;
    specimenPaging.cancel = true;
    specimenPaging.busy = false;
    specimenPaging.ctx = null;

    const taxon = fieldValue("taxon");
    const lat = fieldValue("lat");
    const lng = fieldValue("lng");
    const radius = fieldValue("radius_km");
    const ageMin = fieldValue("age_min");
    const ageMax = fieldValue("age_max");
    const limit = DEFAULT_LIMIT;

    if (!taxon && !(lat && lng)) {
      hint.textContent = "Provide a taxon/mineral and/or both latitude and longitude.";
      hint.classList.add("error");
      return;
    }
    if ((lat && !lng) || (!lat && lng)) {
      hint.textContent = "Provide both latitude and longitude, or leave both blank.";
      hint.classList.add("error");
      return;
    }
    if ((ageMin !== "" && Number(ageMin) < 0) || (ageMax !== "" && Number(ageMax) < 0)) {
      hint.textContent = "Age bounds must be ≥ 0 Ma (million years ago).";
      hint.classList.add("error");
      return;
    }
    if (ageMin !== "" && ageMax !== "" && Number(ageMin) > Number(ageMax)) {
      hint.textContent = "Age min (younger) cannot be greater than age max (older).";
      hint.classList.add("error");
      return;
    }

    const apiBase = resolveApiBase();
    const query = { taxon, lat, lng, radius, ageMin, ageMax, limit };

    const qs = new URLSearchParams();
    if (taxon) qs.set("taxon", taxon);
    // Only include optional filters when the user actually typed a value.
    if (lat !== "") qs.set("lat", lat);
    if (lng !== "") qs.set("lng", lng);
    if (radius !== "") qs.set("radius_km", radius);
    if (ageMin !== "") qs.set("age_min", ageMin);
    if (ageMax !== "") qs.set("age_max", ageMax);
    qs.set("limit", String(limit));

    const url = `${apiBase}/api/v1/synthesize?${qs.toString()}`;
    submitBtn.disabled = true;
    startSynthesizeDots();
    statusEl.hidden = false;
    statusEl.innerHTML = `<p class="hint">Querying upstream sources… first hits after Render sleep can take ~30–60s.</p>`;
    disposeAgesPopout();
    resultsEl.hidden = true;
    resultsEl.innerHTML = "";
    hideSectionNav();

    try {
      const resp = await fetch(url);
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(formatApiError(body) || body.status || `HTTP ${resp.status}`);
      }
      if (body.status !== "success") {
        throw new Error(body.detail || "Synthesize failed");
      }
      renderStatus(body);
      await loadIcsIntervals();
      renderResults(body, limit, { apiBase, query });
      scrollToTaxonomyOnMobile();
    } catch (err) {
      hint.textContent = String(err.message || err);
      hint.classList.add("error");
      statusEl.hidden = true;
    } finally {
      stopSynthesizeDots();
      submitBtn.disabled = false;
      submitBtn.textContent = "Synthesize";
    }
  });

  function formatApiError(body) {
    const d = body?.detail;
    if (typeof d === "string") return d;
    if (Array.isArray(d)) return d.map((x) => x.msg || JSON.stringify(x)).join("; ");
    return "";
  }

  function esc(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  /** Mindat formulas use <sub>/<sup> and entities like &middot; — render safely. */
  function formatFormula(raw) {
    if (raw == null || raw === "") return "";
    let s = esc(raw);
    s = s
      .replace(/&lt;(\/?)(sub|sup)&gt;/gi, "<$1$2>")
      .replace(/&amp;(middot|nbsp|deg|times|minus|#x?[0-9a-f]+);/gi, "&$1;");
    return s;
  }

  function pagerBarHtml(id, pageSize, linksHtml = "") {
    const opts = PAGE_SIZE_CHOICES.map(
      (n) =>
        `<option value="${n}"${n === pageSize ? " selected" : ""}>${n}</option>`
    ).join("");
    return `<div class="pager-bar" id="${esc(id)}-pager">
      <button type="button" class="ghost pager-prev" data-pager-prev="${esc(id)}">Previous</button>
      <label class="pager-size-field">
        <span>Display per page</span>
        <select data-pager-size="${esc(id)}">${opts}</select>
      </label>
      <button type="button" class="ghost pager-next" data-pager-next="${esc(id)}">Next</button>
      <span class="pager-status" data-pager-status="${esc(id)}"></span>
      ${linksHtml ? `<span class="pager-links">${linksHtml}</span>` : ""}
    </div>`;
  }

  /**
   * Client-side section pager. Optionally fetches more from the API when Next
   * walks past the end of the local buffer.
   */
  function mountPager({
    id,
    items,
    pageSize = DEFAULT_LIMIT,
    render,
    getHasMore = () => false,
    onNeedMore = null,
    availableTotal = null,
  }) {
    const state = {
      id,
      items,
      page: 0,
      size: Math.max(1, Math.min(Number(pageSize) || DEFAULT_LIMIT, MAX_LIMIT)),
      render,
      getHasMore,
      onNeedMore,
      availableTotal,
      busy: false,
    };
    sectionPagers[id] = state;

    async function refresh() {
      const start = state.page * state.size;
      const slice = state.items.slice(start, start + state.size);
      const body = document.getElementById(`${id}-body`);
      if (body) body.innerHTML = state.render(slice);

      const loaded = state.items.length;
      const hasMore = Boolean(state.getHasMore());
      const catalog =
        state.availableTotal != null && Number.isFinite(Number(state.availableTotal))
          ? Number(state.availableTotal)
          : null;
      const end = Math.min(loaded, start + state.size);
      const canPrev = state.page > 0;
      const canNext = start + state.size < loaded || hasMore;

      const prev = document.querySelector(`[data-pager-prev="${id}"]`);
      const next = document.querySelector(`[data-pager-next="${id}"]`);
      const status = document.querySelector(`[data-pager-status="${id}"]`);
      const sizeSel = document.querySelector(`[data-pager-size="${id}"]`);
      if (prev) prev.disabled = !canPrev || state.busy;
      if (next) next.disabled = !canNext || state.busy;
      if (sizeSel) sizeSel.value = String(state.size);
      if (status) {
        if (!loaded) {
          status.textContent = "No rows";
        } else {
          const range = `${(start + 1).toLocaleString()}–${Math.max(start + 1, end).toLocaleString()}`;
          const ofLoaded = `of ${loaded.toLocaleString()} loaded`;
          const ofCatalog =
            catalog != null && catalog > loaded
              ? ` · ${catalog.toLocaleString()} available`
              : catalog != null
                ? ` · ${catalog.toLocaleString()} total`
                : "";
          status.innerHTML = `<strong>${esc(range)}</strong> ${esc(ofLoaded)}${esc(ofCatalog)}`;
        }
      }
    }

    async function goNext() {
      if (state.busy) return;
      const start = state.page * state.size;
      if (start + state.size < state.items.length) {
        state.page += 1;
        await refresh();
        return;
      }
      if (!state.getHasMore() || !state.onNeedMore) return;
      state.busy = true;
      await refresh();
      try {
        const ok = await state.onNeedMore(state);
        if (ok && state.page * state.size < state.items.length) {
          // still on last partial page — advance if we now have a full next page worth
        }
        if (state.items.length > start + state.size) state.page += 1;
      } finally {
        state.busy = false;
        await refresh();
      }
    }

    function goPrev() {
      if (state.page <= 0 || state.busy) return;
      state.page -= 1;
      void refresh();
    }

    async function setSize(n) {
      const next = Math.max(1, Math.min(Number(n) || DEFAULT_LIMIT, MAX_LIMIT));
      if (next === state.size) {
        await refresh();
        return;
      }
      state.size = next;
      // Always restart at the first page when the page size changes.
      state.page = 0;
      await refresh();
      // Growing the page may need more rows than the current buffer holds.
      while (
        state.items.length < state.size &&
        state.getHasMore() &&
        typeof state.onNeedMore === "function" &&
        !state.busy
      ) {
        state.busy = true;
        await refresh();
        try {
          const added = await state.onNeedMore(state);
          if (!added) break;
        } finally {
          state.busy = false;
        }
        await refresh();
      }
    }

    document.querySelector(`[data-pager-prev="${id}"]`)?.addEventListener("click", () => goPrev());
    document.querySelector(`[data-pager-next="${id}"]`)?.addEventListener("click", () => {
      void goNext();
    });
    const sizeSel = document.querySelector(`[data-pager-size="${id}"]`);
    if (sizeSel) {
      sizeSel.addEventListener("change", (ev) => {
        void setSize(ev.target.value);
      });
      // Some browsers only fire input for keyboard changes on <select>.
      sizeSel.addEventListener("input", (ev) => {
        void setSize(ev.target.value);
      });
    }

    void refresh();
    return state;
  }

  function occurrenceAvailableCount(data) {
    const totals = data.occurrences?.source_totals;
    if (Array.isArray(totals) && totals.length) {
      return totals.reduce((sum, s) => {
        if (s.total != null && Number.isFinite(Number(s.total))) {
          return sum + Number(s.total);
        }
        return sum + (Number(s.returned) || 0);
      }, 0);
    }
    return Number(data.occurrences?.total_records) || 0;
  }

  function diagnosticRecordCount(data, provider) {
    const row = (data.diagnostics || []).find((d) => d.provider === provider);
    if (!row || row.status !== "ok") return 0;
    const n = Number(row.record_count);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function literatureAvailableCount(data) {
    // Prefer upstream catalog totals on Crossref / OpenAlex diagnostics.
    const fromDiags =
      diagnosticRecordCount(data, "CROSSREF") + diagnosticRecordCount(data, "OPENALEX");
    if (fromDiags > 0) return fromDiags;
    return (data.literature || []).length;
  }

  function renderStatus(data) {
    const pills = (data.diagnostics || [])
      .map((d) => {
        const cls =
          d.status === "ok"
            ? "ok"
            : d.status === "error"
              ? "error"
              : d.status === "waiting"
                ? "waiting"
                : "skipped";
        const title = d.error ? ` title="${esc(d.error)}"` : "";
        const n = Number(d.record_count);
        const count =
          d.status === "ok" && Number.isFinite(n) && n > 0
            ? ` · ${esc(n.toLocaleString())}`
            : "";
        const label = d.status === "waiting" ? "waiting…" : d.status;
        return `<span class="pill ${cls}"${title}>${esc(d.provider)} · ${esc(label)}${count}</span>`;
      })
      .join("");

    // Catalog / upstream totals — not the display-capped page currently in view.
    const available = occurrenceAvailableCount(data);
    const litAvailable = literatureAvailableCount(data);
    const occLabel = `Occurrences <strong>${esc(available.toLocaleString())}</strong>`;
    const litLabel = `Literature <strong>${esc(litAvailable.toLocaleString())}</strong>`;

    statusEl.hidden = false;
    statusEl.innerHTML = `
      <div class="status-meta">
        <span><strong>${esc(Math.round(data.execution_time_ms))} ms</strong> wall time</span>
        <span>Cache <strong>${esc(data.cache_status)}</strong></span>
        <span>${occLabel}</span>
        <span>${litLabel}</span>
      </div>
      <div class="pills">${pills}</div>
    `;
  }

  function sectionId(title) {
    return `section-${String(title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")}`;
  }

  function block(title, sub, inner) {
    if (!inner) return "";
    const id = sectionId(title);
    return `
      <section class="block" id="${esc(id)}" data-section-title="${esc(title)}">
        <h2>${esc(title)}</h2>
        ${sub ? `<p class="sub">${sub}</p>` : ""}
        ${inner}
      </section>
    `;
  }

  function hideSectionNav() {
    if (sectionNav) sectionNav.hidden = true;
    if (sectionNavList) sectionNavList.innerHTML = "";
  }

  function isMobileLayout() {
    return window.matchMedia("(max-width: 1200px)").matches;
  }

  /** After synthesize on mobile, land on Taxonomy (below sticky sections nav). */
  function scrollToTaxonomyOnMobile() {
    if (!isMobileLayout()) return;
    const target = document.getElementById(sectionId("Taxonomy"));
    if (!target) return;
    requestAnimationFrame(() => {
      const navH =
        sectionNav && !sectionNav.hidden ? sectionNav.getBoundingClientRect().height : 0;
      const top = window.scrollY + target.getBoundingClientRect().top - navH - 10;
      window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      setActiveSectionLink(target.id);
    });
  }

  function setActiveSectionLink(sectionId) {
    if (!sectionNavList || !sectionId) return;
    sectionNavList.querySelectorAll("a").forEach((a) => {
      a.classList.toggle("is-active", a.dataset.target === sectionId);
    });
  }

  function updateActiveSectionFromScroll() {
    if (!sectionNav || sectionNav.hidden || !resultsEl) return;
    const sections = [...resultsEl.querySelectorAll(".block[id]")];
    if (!sections.length) return;

    // Account for fixed footer so the last section can still win.
    const footerH = document.querySelector(".foot")?.getBoundingClientRect().height || 0;
    const docBottom = window.scrollY + window.innerHeight;
    const pageBottom = document.documentElement.scrollHeight - footerH - 24;
    if (docBottom >= pageBottom) {
      setActiveSectionLink(sections[sections.length - 1].id);
      return;
    }

    const marker = Math.min(160, window.innerHeight * 0.28);
    let active = sections[0];
    for (const sec of sections) {
      if (sec.getBoundingClientRect().top <= marker) active = sec;
    }
    setActiveSectionLink(active.id);
  }

  function renderSectionNav() {
    if (!sectionNav || !sectionNavList) return;
    const sections = [...resultsEl.querySelectorAll(".block[id]")];
    if (!sections.length) {
      hideSectionNav();
      return;
    }

    sectionNavList.innerHTML = sections
      .map((sec) => {
        const title = sec.dataset.sectionTitle || sec.querySelector("h2")?.textContent || sec.id;
        return `<li><a href="#${esc(sec.id)}" data-target="${esc(sec.id)}">${esc(title)}</a></li>`;
      })
      .join("");
    sectionNav.hidden = false;

    sectionNavList.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        const target = document.getElementById(link.dataset.target);
        if (!target) return;
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        setActiveSectionLink(link.dataset.target);
        history.replaceState(null, "", `#${link.dataset.target}`);
      });
    });

    if (!sectionScrollBound) {
      sectionScrollBound = true;
      window.addEventListener("scroll", updateActiveSectionFromScroll, { passive: true });
      window.addEventListener("resize", updateActiveSectionFromScroll, { passive: true });
    }
    updateActiveSectionFromScroll();
  }

  function occRowHtml(f) {
    const p = f.properties || {};
    const coords = f.geometry?.coordinates;
    const where =
      Array.isArray(coords) && coords.length >= 2
        ? `${Number(coords[1]).toFixed(3)}, ${Number(coords[0]).toFixed(3)}`
        : "—";
    const paleo =
      p.paleolat != null && p.paleolng != null
        ? `${Number(p.paleolat).toFixed(2)}, ${Number(p.paleolng).toFixed(2)}`
        : "—";
    return `<tr>
      <td>${esc(p.database_source)}</td>
      <td>${esc(p.taxon_name || p.accepted_name || "—")}</td>
      <td>${esc(where)}</td>
      <td>${esc(paleo)}</td>
      <td>${esc(p.max_ma ?? "—")}–${esc(p.min_ma ?? "—")}</td>
    </tr>`;
  }

  function specimenRowHtml(s) {
    return `<li>
      <div class="item-title">${esc(s.scientific_name || "Specimen")}</div>
      <div class="item-meta">${esc(s.institution_code || "")} ${esc(s.catalog_number || "")}${
        s.url ? ` · <a href="${esc(s.url)}" target="_blank" rel="noopener">link</a>` : ""
      }</div>
    </li>`;
  }

  const PIE_COLORS = [
    "#6fbfa6",
    "#e0a45a",
    "#7ec98a",
    "#d4b35a",
    "#5a9e8a",
    "#c4894a",
    "#8ebf9a",
    "#e8c07a",
    "#4a7d6e",
    "#b8734a",
    "#9aafa3",
    "#c4a882",
  ];

  function countField(rows, key) {
    const counts = {};
    for (const row of rows || []) {
      const label = String(row?.[key] ?? "").trim() || "Unknown";
      counts[label] = (counts[label] || 0) + 1;
    }
    return Object.entries(counts)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  function pieFigure(slices, title) {
    const total = slices.reduce((sum, s) => sum + s.count, 0);
    if (!total) return "";
    const R = 40;
    const CX = 50;
    const CY = 50;
    let angle = -Math.PI / 2;
    const paths = [];
    slices.forEach((slice, i) => {
      const frac = slice.count / total;
      if (frac <= 0) return;
      const color = PIE_COLORS[i % PIE_COLORS.length];
      const tip = `${slice.name}: ${slice.count} (${Math.round(frac * 100)}%)`;
      if (frac >= 0.999) {
        paths.push(
          `<circle cx="${CX}" cy="${CY}" r="${R}" fill="${color}"><title>${esc(tip)}</title></circle>`
        );
        return;
      }
      const next = angle + frac * 2 * Math.PI;
      const x1 = CX + R * Math.cos(angle);
      const y1 = CY + R * Math.sin(angle);
      const x2 = CX + R * Math.cos(next);
      const y2 = CY + R * Math.sin(next);
      const large = frac > 0.5 ? 1 : 0;
      paths.push(
        `<path d="M ${CX} ${CY} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${R} ${R} 0 ${large} 1 ${x2.toFixed(
          2
        )} ${y2.toFixed(2)} Z" fill="${color}"><title>${esc(tip)}</title></path>`
      );
      angle = next;
    });
    const legend = slices
      .map((s, i) => {
        const pct = Math.round((s.count / total) * 100);
        return `<li>
          <span class="pie-swatch" style="background:${PIE_COLORS[i % PIE_COLORS.length]}"></span>
          <span class="pie-label">${esc(s.name)}</span>
          <span class="pie-count">${esc(s.count)} · ${esc(pct)}%</span>
        </li>`;
      })
      .join("");
    return `<figure class="pie-chart">
      <figcaption>${esc(title)}</figcaption>
      <div class="pie-body">
        <svg viewBox="0 0 100 100" role="img" aria-label="${esc(title)} composition">${paths.join(
          ""
        )}</svg>
        <ul class="pie-legend">${legend}</ul>
      </div>
    </figure>`;
  }

  function formatTotals(sourceTotals, features) {
    if (sourceTotals?.length) {
      return sourceTotals
        .filter((s) => (Number(s.returned) || 0) > 0 || s.total != null)
        .map((s) => {
          const returned = Number(s.returned) || 0;
          if (returned <= 0 && (s.total == null || Number(s.total) === 0)) return null;
          if (s.total != null && Number.isFinite(Number(s.total))) {
            return `${esc(s.provider)} ${esc(returned)} of ${esc(Number(s.total).toLocaleString())}`;
          }
          return returned > 0 ? `${esc(s.provider)} ${esc(returned)}` : null;
        })
        .filter(Boolean)
        .join(" · ");
    }
    const counts = {};
    for (const f of features || []) {
      const src = (f.properties || {}).database_source || "Unknown";
      counts[src] = (counts[src] || 0) + 1;
    }
    return Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([src, n]) => `${esc(src)} ${esc(n)}`)
      .join(" · ");
  }

  const PAGEABLE_PROVIDERS = ["GBIF", "PBDB", "NEOTOMA"];

  function countProviderFeatures(features, provider) {
    return (features || []).filter(
      (f) => ((f.properties || {}).database_source || "").toUpperCase() === provider
    ).length;
  }

  function resolveProviderState(provider, features, sourceTotals, pageLimit) {
    const hasSourceTotals = Array.isArray(sourceTotals) && sourceTotals.length > 0;
    const fromApi = hasSourceTotals
      ? sourceTotals.find((s) => s.provider === provider)
      : null;
    const returned = fromApi
      ? Number(fromApi.returned) || 0
      : countProviderFeatures(features, provider);
    const total = fromApi && fromApi.total != null ? Number(fromApi.total) : null;
    let hasMore;
    if (fromApi && typeof fromApi.has_more === "boolean") {
      hasMore = fromApi.has_more;
    } else if (total != null && Number.isFinite(total)) {
      hasMore = returned < total;
    } else if (!hasSourceTotals) {
      hasMore = returned > 0;
    } else {
      hasMore = returned > 0 && returned >= pageLimit;
    }
    return { loaded: returned, total, hasMore, offset: returned };
  }

  function buildProviderStates(features, sourceTotals, pageLimit) {
    const providers = {};
    for (const p of PAGEABLE_PROVIDERS) {
      providers[p] = resolveProviderState(p, features, sourceTotals, pageLimit);
    }
    return providers;
  }

  function anyProviderHasMore(providers) {
    return Object.values(providers || {}).some((p) => p && p.hasMore);
  }

  function formatProviderLoads(providers) {
    return PAGEABLE_PROVIDERS.map((name) => {
      const p = providers[name];
      if (!p || (!p.loaded && !p.hasMore && p.total == null)) return null;
      if (p.loaded <= 0 && !p.hasMore) return null;
      const totalPart =
        p.total != null ? ` of ${Number(p.total).toLocaleString()}` : p.hasMore ? "+" : "";
      return `${name} <strong>${p.loaded.toLocaleString()}</strong>${totalPart}`;
    })
      .filter(Boolean)
      .join(" · ");
  }

  function formatOccProgress(ctx, prefix = "Showing") {
    const loads = formatProviderLoads(ctx.providers || {});
    return `${prefix} <strong>${ctx.loadedRows.toLocaleString()}</strong> loaded occurrence(s)${
      loads ? ` · ${loads}` : ""
    }.`;
  }

  function renderResults(data, limit = DEFAULT_LIMIT, opts = {}) {
    const units = data.geology?.macrostrat_units || [];
    let features = data.occurrences?.features || [];
    const specimens = data.specimens?.records || [];
    const media = data.media_3d?.records || [];
    const minerals = data.minerals?.minerals || [];
    const localities = data.minerals?.localities || [];
    const literature = data.literature || [];
    const hierarchy = data.taxonomy?.hierarchy || [];
    const pbdbHier = data.taxonomy?.pbdb_hierarchy || [];
    const otHier = data.taxonomy?.opentree_hierarchy || [];
    const wormsHier = data.taxonomy?.worms_hierarchy || [];
    const sourceTotals = data.occurrences?.source_totals || [];
    // Drop hollow Neotoma rows (old API parsed the wrong fields → blank table lines).
    const usableFeatures = features.filter((f) => {
      const src = (f.properties || {}).database_source || "";
      if (src.toUpperCase() !== "NEOTOMA") return true;
      const coords = f.geometry?.coordinates;
      const hasCoords = Array.isArray(coords) && coords.length >= 2;
      const p = f.properties || {};
      return hasCoords && Boolean(p.taxon_name || p.accepted_name || p.occurrence_id);
    });
    if (usableFeatures.length !== features.length) {
      features = usableFeatures;
      if (data.occurrences) data.occurrences.features = usableFeatures;
      const neoKept = usableFeatures.filter(
        (f) => (f.properties || {}).database_source === "NEOTOMA"
      ).length;
      const diags = data.diagnostics || [];
      const ni = diags.findIndex((d) => d.provider === "NEOTOMA");
      if (ni >= 0) {
        diags[ni] = { ...diags[ni], record_count: neoKept };
        if (neoKept === 0 && diags[ni].status === "ok") {
          diags[ni].error = "No mappable Neotoma occurrences";
        }
      }
    }
    const providers = buildProviderStates(features, sourceTotals, DEFAULT_LIMIT);
    const canPage = anyProviderHasMore(providers);

    const chronoTaxHtml = chronostratTaxonomyHtml(data, opts.query, icsIntervals || []);
    const taxHtml = hierarchy.length
      ? `<ol class="taxonomy-tree">${hierarchy
          .map(
            (r) =>
              `<li><span class="tax-rank">${esc(r.rank)}</span> <span class="tax-name">${esc(
                r.name
              )}</span> <span class="item-meta">${esc(r.source || "")}</span></li>`
          )
          .join("")}</ol>
        <p class="item-meta">
          ${data.taxonomy?.scientific_name ? esc(data.taxonomy.scientific_name) : ""}
          ${data.taxonomy?.taxonomic_status ? ` · ${esc(data.taxonomy.taxonomic_status)}` : ""}
          ${data.taxonomy?.gbif_url ? ` · <a href="${esc(data.taxonomy.gbif_url)}" target="_blank" rel="noopener">GBIF</a>` : ""}
          ${data.taxonomy?.pbdb_url ? ` · <a href="${esc(data.taxonomy.pbdb_url)}" target="_blank" rel="noopener">PBDB</a>` : ""}
          ${data.taxonomy?.opentree_url ? ` · <a href="${esc(data.taxonomy.opentree_url)}" target="_blank" rel="noopener">OpenTree</a>` : ""}
          ${data.taxonomy?.worms_url ? ` · <a href="${esc(data.taxonomy.worms_url)}" target="_blank" rel="noopener">WoRMS</a>` : ""}
        </p>
        ${
          pbdbHier.length
            ? `<p class="sub">PBDB paleo classification</p><ol class="taxonomy-tree">${pbdbHier
                .map(
                  (r) =>
                    `<li><span class="tax-rank">${esc(r.rank)}</span> <span class="tax-name">${esc(
                      r.name
                    )}</span></li>`
                )
                .join("")}</ol>`
            : ""
        }
        ${
          otHier.length
            ? `<p class="sub">Open Tree of Life</p><ol class="taxonomy-tree">${otHier
                .map(
                  (r) =>
                    `<li><span class="tax-rank">${esc(r.rank)}</span> <span class="tax-name">${esc(
                      r.name
                    )}</span></li>`
                )
                .join("")}</ol>`
            : ""
        }
        ${
          wormsHier.length
            ? `<p class="sub">WoRMS${
                data.taxonomy?.worms_is_marine != null
                  ? data.taxonomy.worms_is_marine
                    ? " · marine"
                    : " · non-marine"
                  : ""
              }${data.taxonomy?.worms_is_extinct ? " · extinct" : ""}</p><ol class="taxonomy-tree">${wormsHier
                .map(
                  (r) =>
                    `<li><span class="tax-rank">${esc(r.rank)}</span> <span class="tax-name">${esc(
                      r.name
                    )}</span></li>`
                )
                .join("")}</ol>`
            : ""
        }
        ${chronoTaxHtml}`
      : `${chronoTaxHtml || `<p class="empty">No taxonomy hierarchy.</p>`}`;

    const lithSlices = countField(units, "lithology");
    const envSlices = countField(units, "environment");
    const geologyCharts =
      units.length && (lithSlices.length || envSlices.length)
        ? `<div class="pie-row">
            ${pieFigure(lithSlices, "Lithology")}
            ${pieFigure(envSlices, "Environment")}
          </div>`
        : "";
    const geologyHtml = units.length
      ? `${geologyCharts}<ul class="list" id="geology-body"></ul>${pagerBarHtml("geology", DEFAULT_LIMIT)}`
      : `<p class="empty">No Macrostrat units.</p>`;

    const browse = (data.occurrences?.browse_links || [])
      .map(
        (l) =>
          `<a class="occ-link" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(
            l.label || l.provider
          )}</a>`
      )
      .join("");
    const viewAllApi = data.occurrences?.view_all_url
      ? `<a class="occ-link" href="${esc(data.occurrences.view_all_url)}" target="_blank" rel="noopener">Full JSON response</a>`
      : "";
    const totalsLine = formatTotals(sourceTotals, features);
    const availableOcc = occurrenceAvailableCount(data);

    const occHtml = features.length
      ? `<div class="table-wrap"><table>
          <thead><tr><th>Source</th><th>Taxon</th><th>Lat, lng</th><th>Paleolat, paleolng</th><th>Ma</th></tr></thead>
          <tbody id="occ-body"></tbody>
        </table></div>
        ${pagerBarHtml("occ", DEFAULT_LIMIT, `${viewAllApi}${browse}`)}`
      : `<p class="empty">No occurrences.</p>`;

    const specReturned = Number(data.specimens?.returned) || specimens.length;
    const specTotal =
      data.specimens?.total != null && Number.isFinite(Number(data.specimens.total))
        ? Number(data.specimens.total)
        : null;
    const specHasMore =
      typeof data.specimens?.has_more === "boolean"
        ? data.specimens.has_more
        : Boolean(specTotal != null && specReturned < specTotal);
    const specimenHtml = specimens.length
      ? `<ul class="list" id="specimen-body"></ul>${pagerBarHtml("specimen", DEFAULT_LIMIT)}`
      : `<p class="empty">No specimen vouchers.</p>`;

    const mediaHtml = media.length
      ? `<ul class="list" id="media-body"></ul>${pagerBarHtml("media", DEFAULT_LIMIT)}`
      : `<p class="empty">No 3D / CT media.</p>`;

    const mineralRows = [
      ...minerals.map((m) => ({ kind: "mineral", raw: m })),
      ...localities.map((loc) => ({ kind: "locality", raw: loc })),
    ];
    const mineralHtml = mineralRows.length
      ? `<ul class="list" id="mineral-body"></ul>${pagerBarHtml("mineral", DEFAULT_LIMIT)}`
      : `<p class="empty">No minerals / localities.</p>`;

    const litHtml = literature.length
      ? `<ul class="list" id="literature-body"></ul>${pagerBarHtml("literature", DEFAULT_LIMIT)}`
      : `<p class="empty">No literature hits.</p>`;

    const occSub = `${availableOcc.toLocaleString()} available${
      totalsLine ? ` · ${totalsLine}` : ""
    }`;

    const ageLayers = collectAgeLayers(data, opts.query);
    const agesCount =
      (ageLayers.bounds.older != null || ageLayers.bounds.younger != null ? 1 : 0) +
      ageLayers.pbdb.length +
      ageLayers.macro.length;
    agesChartState.full = false;
    const agesHtml = agesSectionHtml(data, opts.query, icsIntervals || []);
    const paleomapHtml = paleomapSectionHtml(data.extras?.gplates);
    const macropaleoHtml = macropaleoSectionHtml(data, opts.query);
    const specimenProviders = [
      ...new Set(
        specimens.map((s) => s.provider).filter(Boolean)
      ),
    ];
    const specimenProviderLabel = specimenProviders.length
      ? specimenProviders.join(" · ")
      : "iDigBio · GeoCASe";

    disposeAgesPopout();
    resultsEl.hidden = false;
    resultsEl.innerHTML = [
      block(
        "Taxonomy",
        data.taxonomy?.accepted_name
          ? `Accepted: ${data.taxonomy.accepted_name}`
          : "Full rank hierarchy",
        taxHtml
      ),
      block("Geology", `${units.length} Macrostrat unit(s)`, geologyHtml),
      block(
        "Ages",
        agesCount ? `ICS chronostrat chart · query, PBDB, Macrostrat` : "No ages in this result",
        agesHtml
      ),
      paleomapHtml
        ? block(
            "GPlates",
            `Rotated coastlines · ${Number(data.extras.gplates.time_ma).toFixed(1)} Ma · ${
              data.extras.gplates.model || "ZAHIROVIC2022"
            }`,
            paleomapHtml
          )
        : "",
      macropaleoHtml
        ? block(
            "Macrostrat paleogeography",
            `Land vs sea · ${Number(deriveMacroPaleoAgeMa(data, opts.query)).toFixed(0)} Ma · Wright et al. 2013`,
            macropaleoHtml
          )
        : "",
      block("Occurrences", occSub, occHtml),
      block(
        "Specimens",
        `${(specTotal ?? specimens.length).toLocaleString()} available · ${specimenProviderLabel}`,
        specimenHtml
      ),
      block("3D media", data.media_3d?.has_3d_assets ? "MorphoSource hits" : "None", mediaHtml),
      block(
        "Minerals",
        `${data.minerals?.mineral_count ?? 0} mineral(s), ${data.minerals?.locality_count ?? 0} localities`
          + (data.minerals?.link_mode ? ` · linked via ${data.minerals.link_mode}` : "")
          + (data.minerals?.linked_taxon ? ` · taxon ${data.minerals.linked_taxon}` : ""),
        mineralHtml
      ),
      block("Literature", `${literature.length} work(s)`, litHtml),
    ].join("");
    renderSectionNav();
    wireAgesChartToggle();
    void loadPaleomap(opts.apiBase);
    void loadMacropaleo(opts.apiBase);

    Object.keys(sectionPagers).forEach((k) => delete sectionPagers[k]);

    if (units.length) {
      mountPager({
        id: "geology",
        items: units,
        pageSize: DEFAULT_LIMIT,
        render: (slice) =>
          slice
            .map(
              (u) => `<li>
              <div class="item-title">${esc(u.unit_name || "Unit")}</div>
              <div class="item-meta">${esc(u.lithology || "—")} · ${esc(u.age_top_ma ?? "?")}–${esc(
                u.age_bottom_ma ?? "?"
              )} Ma · ${esc(u.environment || "")}</div>
            </li>`
            )
            .join(""),
      });
    }

    if (features.length) {
      const occItems = features.slice();
      paging.cancel = false;
      paging.ctx = {
        apiBase: opts.apiBase,
        query: opts.query,
        providers,
        hasMore: canPage,
      };
      mountPager({
        id: "occ",
        items: occItems,
        pageSize: DEFAULT_LIMIT,
        availableTotal: availableOcc,
        getHasMore: () => Boolean(paging.ctx?.hasMore),
        onNeedMore: opts.apiBase
          ? async (state) => {
              const added = await fetchNextOccurrencePages(paging.ctx, state.items);
              return added > 0;
            }
          : null,
        render: (slice) => slice.map(occRowHtml).join(""),
      });
    }

    if (specimens.length) {
      const specItems = specimens.slice();
      specimenPaging.cancel = false;
      specimenPaging.ctx = {
        apiBase: opts.apiBase,
        query: opts.query,
        offset: specReturned,
        total: specTotal,
        hasMore: specHasMore,
      };
      mountPager({
        id: "specimen",
        items: specItems,
        pageSize: DEFAULT_LIMIT,
        availableTotal: specTotal,
        getHasMore: () => Boolean(specimenPaging.ctx?.hasMore),
        onNeedMore: opts.apiBase
          ? async (state) => {
              const added = await fetchNextSpecimenPage(specimenPaging.ctx, state.items);
              return added > 0;
            }
          : null,
        render: (slice) => slice.map(specimenRowHtml).join(""),
      });
    }

    if (media.length) {
      mountPager({
        id: "media",
        items: media,
        pageSize: DEFAULT_LIMIT,
        render: (slice) =>
          slice
            .map(
              (m) => `<li>
              <div class="item-title">${esc(m.title || m.media_id || "Media")}</div>
              <div class="item-meta">${esc(m.modality || m.media_type || "")} · ${esc(
                m.physical_object_taxonomy || ""
              )}${m.url ? ` · <a href="${esc(m.url)}" target="_blank" rel="noopener">open</a>` : ""}</div>
            </li>`
            )
            .join(""),
      });
    }

    if (mineralRows.length) {
      mountPager({
        id: "mineral",
        items: mineralRows,
        pageSize: DEFAULT_LIMIT,
        render: (slice) =>
          slice
            .map((row) => {
              if (row.kind === "mineral") {
                const m = row.raw;
                return `<li>
                <div class="item-title">${esc(m.name || "Mineral")}</div>
                <div class="item-meta formula">${formatFormula(m.formula)}${
                  m.url ? ` · <a href="${esc(m.url)}" target="_blank" rel="noopener">Mindat</a>` : ""
                }</div>
              </li>`;
              }
              const loc = row.raw;
              return `<li>
                <div class="item-title">${esc(loc.name || "Locality")}</div>
                <div class="item-meta">${esc(loc.country || "")} · ${esc(loc.lat ?? "")}, ${esc(
                  loc.lon ?? ""
                )}</div>
              </li>`;
            })
            .join(""),
      });
    }

    if (literature.length) {
      mountPager({
        id: "literature",
        items: literature,
        pageSize: DEFAULT_LIMIT,
        render: (slice) =>
          slice
            .map((L) => {
              const authors = (L.authors || []).slice(0, 3).join(", ");
              const href = L.url || (L.doi ? `https://doi.org/${L.doi}` : null);
              const title = href
                ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(L.title || L.doi || "Work")}</a>`
                : esc(L.title || "Work");
              return `<li>
              <div class="item-title">${title}</div>
              <div class="item-meta">${esc(L.provider || "")} · ${esc(authors)}${
                L.year ? ` · ${esc(L.year)}` : ""
              }${L.cited_by_count != null ? ` · cited ${esc(L.cited_by_count)}` : ""}</div>
            </li>`;
            })
            .join(""),
      });
    }

    if (opts.apiBase) {
      void fetchDeferredNeotoma(opts.apiBase, opts.query, data);
    }
  }

  async function fetchNextSpecimenPage(ctx, items) {
    if (!ctx?.hasMore || !ctx.apiBase) return 0;
    const qs = new URLSearchParams();
    qs.set("provider", "IDIGBIO");
    qs.set("offset", String(ctx.offset));
    qs.set("limit", String(FETCH_PAGE_SIZE));
    if (ctx.query?.taxon) qs.set("taxon", ctx.query.taxon);
    const resp = await fetch(`${ctx.apiBase}/api/v1/specimens?${qs.toString()}`);
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok || body.status !== "success") {
      throw new Error(formatApiError(body) || body.detail || `HTTP ${resp.status}`);
    }
    const rows = body.records || [];
    items.push(...rows);
    ctx.offset = body.next_offset != null ? body.next_offset : ctx.offset + (body.returned || rows.length);
    if (body.total != null) ctx.total = body.total;
    ctx.hasMore = Boolean(body.has_more);
    const pager = sectionPagers.specimen;
    if (pager && body.total != null) pager.availableTotal = body.total;
    return rows.length;
  }

  async function fetchNextOccurrencePages(ctx, items) {
    if (!ctx?.hasMore || !ctx.apiBase) return 0;
    const due = PAGEABLE_PROVIDERS.filter((p) => ctx.providers[p]?.hasMore);
    if (!due.length) {
      ctx.hasMore = false;
      return 0;
    }
    const pages = await Promise.all(due.map((p) => fetchOccPage(ctx, p)));
    let added = 0;
    for (let i = 0; i < due.length; i++) {
      const provider = due[i];
      const page = pages[i];
      const feats = applyPageToProvider(ctx, provider, page);
      items.push(...feats);
      added += feats.length;
    }
    ctx.hasMore = anyProviderHasMore(ctx.providers);
    return added;
  }

  function mapGbifRecord(rec) {
    const lat = rec.decimalLatitude;
    const lng = rec.decimalLongitude;
    const key = rec.key;
    return {
      type: "Feature",
      geometry:
        lat != null && lng != null
          ? { type: "Point", coordinates: [lng, lat] }
          : null,
      properties: {
        occurrence_id: key != null ? `gbif:occ:${key}` : null,
        database_source: "GBIF",
        taxon_name: rec.scientificName || rec.species,
        accepted_name: rec.acceptedScientificName || rec.scientificName,
        dwc_eventDate: rec.eventDate || (rec.year != null ? String(rec.year) : null),
        max_ma: null,
        min_ma: null,
        basis_of_record: rec.basisOfRecord,
        country: rec.country,
        dataset_key: rec.datasetKey,
        gbif_url: key != null ? `https://www.gbif.org/occurrence/${key}` : null,
      },
    };
  }

  async function fetchGbifDirect(state, query) {
    const q = query || {};
    const qs = new URLSearchParams();
    qs.set("limit", String(FETCH_PAGE_SIZE));
    qs.set("offset", String(state.offset));
    qs.set("hasCoordinate", "true");
    if (q.taxon) qs.set("scientificName", q.taxon);
    if (q.lat && q.lng) {
      const r = q.radius || "10";
      qs.set("geoDistance", `${q.lat},${q.lng},${r}km`);
    }
    const resp = await fetch(`https://api.gbif.org/v1/occurrence/search?${qs.toString()}`);
    const payload = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(payload.message || `GBIF HTTP ${resp.status}`);
    }
    const features = (payload.results || []).map(mapGbifRecord);
    const total = payload.count != null ? Number(payload.count) : null;
    const nextOffset = state.offset + features.length;
    const end = Boolean(payload.endOfRecords) || (total != null && nextOffset >= total);
    const windowHit = nextOffset >= 100000;
    const hasMore = !end && features.length > 0 && !windowHit && (total == null || nextOffset < total);
    return {
      status: "success",
      provider: "GBIF",
      features,
      returned: features.length,
      total,
      offset: state.offset,
      next_offset: hasMore ? nextOffset : null,
      has_more: hasMore,
      window_exhausted: windowHit && total != null && total > 100000,
    };
  }

  async function fetchOccPage(ctx, provider) {
    const state = ctx.providers[provider];
    const qs = new URLSearchParams();
    qs.set("provider", provider);
    qs.set("offset", String(state.offset));
    qs.set("limit", String(FETCH_PAGE_SIZE));
    const q = ctx.query || {};
    if (q.taxon) qs.set("taxon", q.taxon);
    if (q.lat) qs.set("lat", q.lat);
    if (q.lng) qs.set("lng", q.lng);
    if (q.radius) qs.set("radius_km", q.radius);
    if (q.ageMin) qs.set("age_min", q.ageMin);
    if (q.ageMax) qs.set("age_max", q.ageMax);

    const resp = await fetch(`${ctx.apiBase}/api/v1/occurrences?${qs.toString()}`);
    if (resp.status === 404 && provider === "GBIF") {
      return fetchGbifDirect(state, q);
    }
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok || body.status !== "success") {
      throw new Error(
        `${provider}: ${formatApiError(body) || body.detail || `HTTP ${resp.status}`}`
      );
    }
    return body;
  }

  function applyPageToProvider(ctx, provider, page) {
    const state = ctx.providers[provider];
    const feats = page.features || [];
    state.loaded += feats.length;
    state.offset = page.next_offset != null ? page.next_offset : state.offset + (page.returned || feats.length);
    if (page.total != null) state.total = page.total;
    state.hasMore = Boolean(page.has_more);
    if (page.window_exhausted) state.hasMore = false;
    return feats;
  }
})();
