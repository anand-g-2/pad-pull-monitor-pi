(() => {
  "use strict";

  const STATUS_POLL_MS = 1000;
  const OVERVIEW_REFRESH_MS = 10000;
  const $ = (sel, root = document) => root.querySelector(sel);
  const role = (name) => $(`[data-role="${name}"]`);

  async function getJSON(url, options) {
    const resp = await fetch(url, options);
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `${url} failed (${resp.status})`);
    return data;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  // ============================== Navigation ==============================
  const navButtons = document.querySelectorAll(".nav-item[data-page]");
  const pages = document.querySelectorAll(".page[data-page]");
  let currentPage = "overview";

  function showPage(name) {
    if (currentPage === "calibration" && name !== "calibration" && window.PadCalibration) {
      window.PadCalibration.onHide(); // release the camera preview
    }
    navButtons.forEach((b) => b.classList.toggle("active", b.dataset.page === name));
    pages.forEach((p) => (p.hidden = p.dataset.page !== name));
    currentPage = name;
    if (name === "overview") loadOverview();
    if (name === "analytics") loadAnalytics();
    if (name === "live") loadConfig();
    if (name === "calibration" && window.PadCalibration) window.PadCalibration.onShow();
  }
  navButtons.forEach((b) => b.addEventListener("click", () => showPage(b.dataset.page)));

  // ============================== Shared: batch table ==============================
  function resultChip(result) {
    return el("span", `result-chip ${result === "NC" ? "result-nc" : "result-ok"}`, result);
  }

  function snapshotCell(row) {
    const td = el("td");
    if (row.snapshot) {
      const a = el("a");
      a.href = `/snapshots/${encodeURIComponent(row.snapshot)}`;
      a.target = "_blank";
      a.rel = "noopener";
      const img = el("img", "snap-thumb");
      img.src = a.href;
      img.alt = `NC snapshot, batch ${row.batch_no}`;
      img.loading = "lazy";
      a.appendChild(img);
      td.appendChild(a);
    } else {
      td.textContent = "—";
    }
    return td;
  }

  function renderBatchTable(container, rows, emptyText, compact) {
    container.textContent = "";
    if (!rows.length) {
      container.appendChild(el("div", "table-empty", emptyText));
      return;
    }
    const wrap = el("div", "table-scroll");
    const table = el("table", "data-table");
    const head = el("tr");
    const cols = compact
      ? ["TIME", "SOURCE", "BATCH", "PADS", "LEFT", "REASON", "SNAPSHOT"]
      : ["TIME", "SOURCE", "BATCH", "PADS", "PULLED", "LEFT", "RESULT", "REASON", "SNAPSHOT"];
    cols.forEach((c) => head.appendChild(el("th", null, c)));
    const thead = el("thead");
    thead.appendChild(head);
    table.appendChild(thead);
    const tbody = el("tbody");
    rows.forEach((r) => {
      const tr = el("tr");
      tr.appendChild(el("td", "num", r.ts));
      tr.appendChild(el("td", null, r.source || "—"));
      tr.appendChild(el("td", "num", r.batch_no));
      tr.appendChild(el("td", "num", r.pads_in));
      if (!compact) tr.appendChild(el("td", "num", r.pulled));
      tr.appendChild(el("td", "num", r.leftover));
      if (!compact) {
        const td = el("td");
        td.appendChild(resultChip(r.result));
        tr.appendChild(td);
      }
      tr.appendChild(el("td", null, r.reason || "—"));
      tr.appendChild(snapshotCell(r));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    container.appendChild(wrap);
  }

  function fillStats(prefix, t) {
    role(`${prefix}-batches`).textContent = t.batches;
    role(`${prefix}-pads`).textContent = t.pads;
    role(`${prefix}-pulled`).textContent = t.pulled;
    const nc = role(`${prefix}-nc`);
    nc.textContent = t.nc;
    nc.classList.toggle("has-nc", t.nc > 0);
    role(`${prefix}-batches-sub`).textContent = t.batches ? `${t.ok} OK · ${t.nc_batches} NC` : "";
    role(`${prefix}-pulled-sub`).textContent = t.left ? `${t.left} left behind` : t.pads ? "none left behind" : "";
    const late = t.timeouts ? `${t.timeouts} late batch${t.timeouts > 1 ? "es" : ""}` : "";
    role(`${prefix}-nc-sub`).textContent =
      [t.batches ? `${t.nc_rate}% of batches` : "", late].filter(Boolean).join(" · ");
  }

  function drawCharts(prefix, data) {
    PadCharts.renderBarChart(role(`${prefix}-chart-batches`), {
      labels: data.labels, a: data.batches.ok, b: data.batches.nc, names: ["OK", "NC"],
    });
    PadCharts.renderBarChart(role(`${prefix}-chart-pads`), {
      labels: data.labels, a: data.pads.pulled, b: data.pads.left, names: ["Pulled", "Left behind"],
      empty: "No pads recorded yet for this period.",
    });
  }

  // ============================== Overview ==============================
  async function loadOverview() {
    try {
      const data = await getJSON("/api/overview");
      fillStats("ov", data.totals);
      drawCharts("ov", data);
      renderBatchTable(role("ov-nc-table"), data.recent_nc, "No NCs recorded. 👍", true);
    } catch (err) {
      console.error("overview load failed", err); // keep last values on screen
    }
  }
  setInterval(() => currentPage === "overview" && loadOverview(), OVERVIEW_REFRESH_MS);

  // ============================== Live Monitoring ==============================
  const startBtn = role("start-btn");
  const stopBtn = role("stop-btn");
  const processText = role("process-text");
  const liveError = role("live-error");
  const stream = role("stream");
  const placeholder = role("placeholder");
  const liveBadge = role("live-badge");
  const statusBadge = role("status-badge");

  // What Start will use (read-only here; changed on the Calibration page)
  let setupReady = false;

  function setSetup(roleName, text, ok) {
    const item = role(roleName);
    item.querySelector("span").textContent = text;
    item.classList.toggle("setup-missing", !ok);
  }

  async function loadConfig() {
    try {
      const cfg = await getJSON("/api/config");
      const camOk = cfg.camera_index !== null && cfg.camera_index !== undefined;
      setSetup("setup-camera",
        cfg.test_video ? "TEST VIDEO" : camOk ? `index ${cfg.camera_index}` : "not assigned", camOk || !!cfg.test_video);
      setSetup("setup-roi",
        cfg.roi.exists ? `${cfg.roi.polygon.length} corners${cfg.roi.saved_at ? " · saved " + cfg.roi.saved_at : ""}` : "not drawn",
        cfg.roi.exists);
      setSetup("setup-model", cfg.model || "no trained model", !!cfg.model);
      const bt = cfg.batch_timer;
      setSetup("setup-timer", `${+bt.interval_s} s + ${+bt.tolerance_s} s tolerance`, true);
      setupReady = (camOk || !!cfg.test_video) && cfg.roi.exists && !!cfg.model;
      renderStatus(status);
    } catch (err) {
      showLiveError(err.message);
    }
  }
  document.addEventListener("pad:config-changed", loadConfig);
  role("goto-calibration").addEventListener("click", () => showPage("calibration"));

  function showLiveError(msg) {
    liveError.textContent = msg || "";
    liveError.hidden = !msg;
  }

  let streaming = false;
  let busy = false;
  let lastBatches = -1;
  let status = { state: "idle", events: [], batches: 0, pads: 0, pulled: 0, nc: 0, last_nc: null };

  function setStream(on) {
    if (on === streaming) return;
    streaming = on;
    if (on) {
      stream.src = `/api/watch?t=${Date.now()}`;
    } else {
      stream.removeAttribute("src");
    }
    stream.hidden = !on;
    placeholder.hidden = on;
    liveBadge.hidden = !on;
  }

  const STATE_LABEL = {
    idle: ["Idle", ""], starting: ["Starting…", "processing"], running: ["Live", "processing"],
    reconnecting: ["Reconnecting…", "error"], stopped: ["Stopped", ""], error: ["Error", "error"],
  };

  function renderStatus(s) {
    const running = ["running", "starting", "reconnecting"].includes(s.state);
    const [label, cls] = STATE_LABEL[s.state] || [s.state, ""];
    statusBadge.textContent = label;
    statusBadge.className = "status-badge" + (cls ? " " + cls : "");

    const pill = role("feed-pill");
    pill.classList.toggle("live", s.state === "running");
    pill.classList.toggle("error", s.state === "error" || s.state === "reconnecting");
    role("feed-text").textContent =
      s.state === "running" ? `Monitoring camera ${s.camera_index}`
      : s.state === "reconnecting" ? "Camera lost - reconnecting"
      : s.state === "starting" ? "Starting…"
      : s.state === "error" ? "Monitor error" : "Monitor idle";
    role("nav-live-dot").hidden = !running;

    setStream(s.state === "running" || (s.state === "reconnecting" && streaming));
    startBtn.disabled = busy || running || !setupReady;
    stopBtn.disabled = busy || !running;

    if (!busy) {
      if (s.state === "running") processText.textContent = s.notice
        ? `⚠ ${s.notice}`
        : `Camera ${s.camera_index} · model ${s.model} · since ${(s.started_at || "").slice(11)}`;
      else if (s.state === "starting") processText.textContent = "Loading the model and opening the camera… (the first start can take a minute or two)";
      else if (s.state === "reconnecting") processText.textContent = s.notice || "Reconnecting to the camera…";
      else if (s.state === "stopped") processText.textContent = "Stopped.";
      else if (!setupReady) processText.textContent = "Finish the setup in Calibration before starting.";
      else processText.textContent = "";
    }
    if (s.state === "error") showLiveError(s.error);

    const chip = role("mon-state");
    const ms = s.monitor_state || "—";
    chip.textContent = ms;
    chip.className = "state-chip" + (ms.startsWith("WAIT") ? " s-approach" : ms === "PULLING" ? " s-pulling" : ms.startsWith("POST") ? " s-verify" : "");
    role("mon-pads-roi").textContent = running ? s.pads_in_roi : "—";
    role("mon-puller").textContent = running ? s.puller_score.toFixed(2) : "—";
    role("mon-fps").textContent = running && s.fps ? `${s.fps} fps` : "—";
    renderBatchTimer(s, running);
    role("run-batches").textContent = s.batches;
    role("run-pads").textContent = s.pads;
    role("run-pulled").textContent = s.pulled;
    const nc = role("run-nc");
    nc.textContent = s.nc;
    nc.classList.toggle("has-nc", s.nc > 0);

    const log = role("event-log");
    log.textContent = "";
    if (!s.events.length) log.appendChild(el("li", "event-empty", "No events yet."));
    s.events.forEach((e) => {
      const li = el("li");
      li.appendChild(el("span", "ev-time", e.t));
      const cls = / NC /.test(e.text) ? "ev-nc" : / OK /.test(e.text) ? "ev-ok" : null;
      li.appendChild(el("span", cls, e.text.replace(/^\s*[\d.]+s\s+/, "")));
      log.appendChild(li);
    });

    updateNcModal(s);

    // a new batch was judged -> refresh whichever dashboard is open
    if (s.batches !== lastBatches) {
      if (lastBatches !== -1 && currentPage === "overview") loadOverview();
      if (lastBatches !== -1 && currentPage === "analytics") loadAnalytics();
      lastBatches = s.batches;
    }
  }

  // ============================== Batch timer card ==============================
  function mmss(sec) {
    const v = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
  }

  function renderBatchTimer(s, running) {
    const card = role("bt-card"), bar = role("bt-live-bar"), note = role("bt-live-note");
    const limit = s.batch_limit_s, since = s.since_batch;
    role("bt-live-limit").textContent = limit ? `· limit ${+limit} s` : "";
    const late = running && s.batch_timer === "expired";
    card.classList.toggle("bt-late", late);
    card.classList.toggle("bt-stopped", running && s.batch_timer === "idle" && since !== null);
    if (!running) {
      role("bt-live-time").textContent = "--:--";
      bar.style.width = "0%";
      note.textContent = "Starts when monitoring starts.";
      return;
    }
    if (since === null) {            // no batch since Start
      role("bt-live-time").textContent = "--:--";
      bar.style.width = "0%";
      note.textContent = "Waiting for the first batch.";
      return;
    }
    role("bt-live-time").textContent = mmss(since);
    bar.style.width = `${Math.min(100, (100 * since) / limit)}%`;
    if (s.batch_timer === "running") {
      note.textContent = `Next batch due within ${Math.ceil(s.next_batch_in)} s`
        + (since > s.batch_interval_s ? " (later than usual)" : "");
    } else if (late) {
      note.textContent = `Overdue by ${mmss(since - limit)} - NC raised`;
    } else {
      note.textContent = "Stopped (NC acknowledged) - restarts at the next batch.";
    }
  }

  async function pollStatus() {
    try {
      status = await getJSON("/api/monitor/status");
      renderStatus(status);
    } catch (err) {
      console.error("status poll failed", err);
    }
  }

  async function control(action) {
    busy = true;
    showLiveError("");
    processText.textContent = action === "start" ? "Starting…" : "Stopping…";
    startBtn.disabled = stopBtn.disabled = true;
    try {
      await getJSON(`/api/monitor/${action}`, { method: "POST" });
    } catch (err) {
      showLiveError(err.message);
    } finally {
      busy = false;
      pollStatus();
    }
  }
  startBtn.addEventListener("click", () => control("start"));
  stopBtn.addEventListener("click", () => control("stop"));

  // ============================== NC alert ==============================
  // The alert closes itself after NC_AUTO_CLOSE_S seconds (acknowledging the NC
  // exactly as the button would); the button just closes it sooner.
  const NC_AUTO_CLOSE_S = 5;
  const ncModal = role("nc-modal");
  const ncAckBtn = role("nc-ack-btn");
  let shownNcKey = null;
  let dismissedNcKey = null;   // closed on this screen; don't reopen while the ack is in flight
  let ncTimer = null;

  function stopNcCountdown() {
    if (ncTimer) clearInterval(ncTimer);
    ncTimer = null;
  }

  function startNcCountdown() {
    stopNcCountdown();
    let left = NC_AUTO_CLOSE_S;
    ncAckBtn.textContent = `OK (${left})`;
    ncTimer = setInterval(() => {
      left -= 1;
      if (left > 0) {
        ncAckBtn.textContent = `OK (${left})`;
      } else {
        stopNcCountdown();
        acknowledgeNc();
      }
    }, 1000);
  }

  function hideNcModal() {
    stopNcCountdown();
    ncModal.hidden = true;
  }

  function updateNcModal(s) {
    const nc = s.last_nc;
    if (!nc || nc.acknowledged) {
      hideNcModal();
      return;
    }
    const key = `${s.started_at}/${nc.id}`;
    if (key === dismissedNcKey) return;
    if (key === shownNcKey && !ncModal.hidden) return;
    shownNcKey = key;
    const late = nc.kind === "timeout";
    role("nc-title").textContent = late ? "No new batch arrived in time" : "Pad left on the belt after the pull";
    role("nc-reason").textContent = late
      ? `At ${nc.time}: batch ${nc.batch} not detected - ${nc.reason}.`
      : `Batch ${nc.batch} at ${nc.time}: ${nc.reason}.`;
    role("nc-detail").textContent = late ? "" : `Pads in batch: ${nc.pads_in} · left behind: ${nc.leftover}`;
    role("nc-hint").textContent = (late
      ? "Check why the line stopped sending batches. The batch timer stays stopped after this alert closes, and starts again when the next batch is detected."
      : "Remove the pad left on the belt before the next batch arrives.")
      + ` This alert closes by itself in ${NC_AUTO_CLOSE_S} s; the NC stays in the records.`;
    const img = role("nc-snapshot");
    if (nc.snapshot) {
      // the snapshot is written in the background, so retry briefly if it isn't on disk yet
      let tries = 0;
      img.onerror = () => {
        if (++tries <= 5) setTimeout(() => (img.src = `/snapshots/${encodeURIComponent(nc.snapshot)}?r=${tries}`), 800);
      };
      img.src = `/snapshots/${encodeURIComponent(nc.snapshot)}`;
      img.hidden = false;
    } else {
      img.hidden = true;
    }
    role("nc-error").hidden = true;
    ncModal.hidden = false;
    ncAckBtn.focus();
    startNcCountdown();
  }

  async function acknowledgeNc() {
    const nc = status.last_nc;
    hideNcModal();
    if (!nc) return;
    dismissedNcKey = `${status.started_at}/${nc.id}`;
    try {
      await getJSON("/api/monitor/ack", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: nc.id }),
      });
    } catch (err) {
      // the alert stays closed on this screen; the NC is still in the records
      console.error("NC acknowledge failed", err);
    }
    pollStatus();
  }

  ncAckBtn.addEventListener("click", acknowledgeNc);

  // ============================== Analytics ==============================
  function todayISO() {
    const now = new Date();
    return new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  const an = { range: "day", mode: "daily" };
  const rangeButtons = document.querySelectorAll('[data-role="range-select"] .segmented-btn');
  const modeButtons = document.querySelectorAll('[data-role="mode-select"] .segmented-btn');
  const inputs = {
    date: role("input-date"), month: role("input-month"), from: role("input-from"), to: role("input-to"),
  };
  inputs.date.value = inputs.from.value = inputs.to.value = todayISO();
  inputs.month.value = todayISO().slice(0, 7);

  function updateFields() {
    role("field-date").hidden = !(an.range === "day" || an.range === "week");
    role("field-month").hidden = an.range !== "month";
    role("field-from").hidden = role("field-to").hidden = an.range !== "custom";
    role("mode-select").hidden = !(an.range === "week" || an.range === "month");
  }

  rangeButtons.forEach((btn) =>
    btn.addEventListener("click", () => {
      rangeButtons.forEach((b) => b.classList.toggle("active", b === btn));
      an.range = btn.dataset.range;
      loadAnalytics();
    })
  );
  modeButtons.forEach((btn) =>
    btn.addEventListener("click", () => {
      modeButtons.forEach((b) => b.classList.toggle("active", b === btn));
      an.mode = btn.dataset.mode;
      loadAnalytics();
    })
  );
  let debounce = null;
  Object.values(inputs).forEach((i) =>
    i.addEventListener("change", () => {
      clearTimeout(debounce);
      debounce = setTimeout(loadAnalytics, 150);
    })
  );

  function analyticsQuery() {
    const p = new URLSearchParams({ range: an.range });
    if (an.range === "day" || an.range === "week") p.set("date", inputs.date.value || todayISO());
    if (an.range === "month") p.set("date", `${inputs.month.value || todayISO().slice(0, 7)}-01`);
    if (an.range === "week" || an.range === "month") p.set("mode", an.mode);
    if (an.range === "custom") {
      p.set("from", inputs.from.value || todayISO());
      p.set("to", inputs.to.value || todayISO());
    }
    return p.toString();
  }

  let anSeq = 0;
  async function loadAnalytics() {
    updateFields();
    const err = role("analytics-error");
    err.hidden = true;
    const q = analyticsQuery();
    role("csv-link").href = `/api/analytics.csv?${q}`;
    const id = ++anSeq;
    try {
      const data = await getJSON(`/api/analytics?${q}`);
      if (id !== anSeq) return; // a newer filter change owns the screen
      fillStats("an", data.totals);
      drawCharts("an", data);
      role("an-table-sub").textContent =
        `${data.from}${data.to !== data.from ? " → " + data.to : ""}` +
        (data.rows_total > data.rows.length ? ` · showing latest ${data.rows.length} of ${data.rows_total}` : "");
      renderBatchTable(role("an-table"), data.rows, "No batches recorded for this period.", false);
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    }
  }

  // ============================== Start ==============================
  updateFields();
  loadConfig();
  // open on the page named in the address, e.g. http://localhost:5050/#live (kiosk start-up)
  const startPage = location.hash.slice(1);
  if (startPage && startPage !== "overview" && [...pages].some((p) => p.dataset.page === startPage)) showPage(startPage);
  else loadOverview();
  pollStatus();
  setInterval(pollStatus, STATUS_POLL_MS);
})();
