const DASHBOARD_RELEASE="4.0";
// Sprint 1 UI layer. No FHIR requests, AI prompts, or clinical thresholds here.
const VIEW_NAMES = { overview: "Overview", timeline: "Health Timeline", visit: "Visit Preparation", privacy: "Privacy & Data" };

function initializeWorkspace() {
  initializeTimeline();
  document.querySelector(".skip-link").addEventListener("click", event => {
    event.preventDefault();
    const target = document.getElementById(!document.getElementById("auth-gate").hidden ? "auth-gate" : document.getElementById("record").hidden ? "main-content" : "workspace-content");
    target.focus();
    target.scrollIntoView({block:"start"});
  });
  window.addEventListener("hashchange", () => {
    if (!document.getElementById("record").hidden) openCurrentView(true);
  });
  document.querySelectorAll("[data-view-link]").forEach(link => {
    link.addEventListener("click", event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const view = link.dataset.viewLink;
      if (location.hash !== "#" + view) history.pushState(null, "", "#" + view);
      openCurrentView(true);
    });
  });
  document.getElementById("result-search").addEventListener("input", filterResultGroups);
  document.getElementById("manage-ai").addEventListener("click", () => {
    history.pushState(null, "", "#visit");
    openCurrentView();
    document.getElementById("visit-extras").open=true;
    document.getElementById("ai-visit").open=true;
    document.getElementById("ai-synthetic").focus();
    document.getElementById("ai-visit").scrollIntoView({block:"start"});
  });
  document.getElementById("privacy-signout").addEventListener("click", () =>
    document.getElementById("sign-out").click()
  );
}

function openCurrentView(focus = false) {
  const hash = location.hash.slice(1);
  const view = Object.prototype.hasOwnProperty.call(VIEW_NAMES, hash) ? hash : "overview";
  document.querySelectorAll("[data-view]").forEach(section => {
    section.hidden = section.dataset.view !== view;
  });
  document.querySelectorAll(".workspace-nav [data-view-link]").forEach(link => {
    if (link.dataset.viewLink === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  document.getElementById("breadcrumb").textContent = "Patient workspace / " + VIEW_NAMES[view];
  document.querySelector(".skip-link").href = "#workspace-content";
  document.title = VIEW_NAMES[view] + " | HealthLens";
  if (view === "timeline") timelineOnView();
  if (focus) {
    const workspace = document.getElementById("workspace-content");
    workspace.focus({preventScroll:true});
    window.scrollTo({top:0, behavior:"auto"});
  }
}

function formatMeasurementDate(item) {
  const raw = observationDate(item);
  if (!raw || !Number.isFinite(Date.parse(raw))) return "Date not recorded";
  // Preserve the recorded date, avoiding day shifts caused by browser timezone.
  const date = raw.match(/^\d{4}(?:-\d{2})?(?:-\d{2})?/);
  if (!date) return raw;
  if (date[0].length !== 10) return date[0];
  return new Intl.DateTimeFormat("en-CA", {
    year:"numeric",month:"short",day:"numeric",timeZone:"UTC"
  }).format(new Date(date[0]+"T00:00:00Z"));
}

function measurementGroups(data) {
  const groups = new Map();
  data.results.forEach((item, index) => {
    if (["cancelled","entered-in-error"].includes(item.status)) return;
    if (!Number.isFinite(observationTime(item))) return;
    const codes = Array.isArray(item.code?.coding) ? item.code.coding : [];
    const coding = codes.find(c => c.system === "http://loinc.org" && c.code) ||
      codes.find(c => c.code);
    const name = codeText(item.code) || "Unnamed observation";
    const key = coding ? [coding.system || "", coding.code].join("|") :
      "uncoded|" + index; // No trend comparisons for uncoded tests.
    if (!groups.has(key)) groups.set(key, {name, records:[], coded:!!coding?.system});
    groups.get(key).records.push(item);
  });
  for (const group of groups.values()) {
    group.records.sort((a,b) => observationTime(b)-observationTime(a));
  }
  return [...groups.values()].sort((a,b) =>
    observationTime(b.records[0])-observationTime(a.records[0]) ||
    a.name.localeCompare(b.name));
}

function recentResultValue(item) {
  if (Array.isArray(item.component) && item.component.length) {
    const loinc = (concept, code) => (concept?.coding || []).some(c => c.system === "http://loinc.org" && c.code === code);
    const systolic = item.component.find(c => loinc(c.code, "8480-6"))?.valueQuantity;
    const diastolic = item.component.find(c => loinc(c.code, "8462-4"))?.valueQuantity;
    if (item.component.length === 2 && systolic && diastolic && !systolic.comparator && !diastolic.comparator &&
        Number.isFinite(systolic.value) && Number.isFinite(diastolic.value) &&
        systolic.system === "http://unitsofmeasure.org" && systolic.code === "mm[Hg]" &&
        diastolic.system === systolic.system && diastolic.code === systolic.code) {
      const num = n => n.toLocaleString("en-CA", {maximumFractionDigits:2,useGrouping:false});
      return num(systolic.value) + " / " + num(diastolic.value) + " mmHg";
    }
    return item.component.map(c => (codeText(c.code) || "Component") + ": " + observationValue(c)).join(" / ");
  }
  return observationValue(item);
}

function renderDashboard(data) {
  const name = formatName(data.patient);
  document.getElementById("sidebar-name").textContent = name;
  document.getElementById("patient-initials").textContent =
    name.split(/\s+/).filter(Boolean).slice(0,2).map(s=>s[0]).join("").toUpperCase();
  const partial = hasUnavailableSections(data);
  document.getElementById("connection-status").textContent = partial ?
    "SMART sandbox · partial retrieval" : "SMART sandbox · connected";
  document.getElementById("retrieved-time").textContent = "Retrieved " +
    new Intl.DateTimeFormat("en-CA",{dateStyle:"medium",timeStyle:"short"}).format(new Date());
  for (const section of RECORD_SECTIONS) {
    const count = document.getElementById("count-"+section.key);
    if (count) count.textContent = data.retrieval[section.key].status === "unavailable" ? "Unavailable" : data[section.key].length;
  }
  document.getElementById("question-count").textContent = visitQuestions.length ?
    visitQuestions.length+" record-based question"+(visitQuestions.length===1?"":"s")+" available." :
    "No record-specific questions generated.";
  const groups = measurementGroups(data);
  renderRecentResults(groups, data);
  renderChanges(groups, data);
  loadTimeline(data);
  updateConsentDisplay();
}

function renderRecentResults(groups, data) {
  const tbody = document.getElementById("recent-results");
  tbody.replaceChildren();
  const rows = groups.slice(0,6);
  for (const group of rows) {
    const item = group.records[0];
    const tr = document.createElement("tr");
    const status = item.status && !["final","amended","corrected"].includes(item.status) ? " ("+item.status+")" : "";
    for (const value of [group.name+status, recentResultValue(item), formatMeasurementDate(item)]) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  const empty = document.getElementById("recent-empty");
  empty.hidden = !!rows.length;
  empty.textContent = data.retrieval.results.status==="unavailable" ? "Observation retrieval failed." : "No dated results returned.";
  document.getElementById("recent-table").hidden = !rows.length;
  document.getElementById("recent-total").textContent = rows.length ?
    "Showing "+rows.length+" tests · "+data.results.length+" observation records returned" :
    data.retrieval.results.status==="unavailable" ? "Results unavailable" : data.results.length+" observation records returned";
}

function comparableQuantities(a,b) {
  if (!a || !b || a.component?.length || b.component?.length) return false;
  // Exact numeric values only; never compare inequality bounds or mix units.
  const q = a.valueQuantity, r = b.valueQuantity;
  if (!q || !r || q.comparator || r.comparator || !Number.isFinite(q.value) || !Number.isFinite(r.value)) return false;
  if (!["final","amended","corrected"].includes(a.status) || !["final","amended","corrected"].includes(b.status)) return false;
  if (!q.system || !q.code || !r.system || !r.code) return false;
  return q.system===r.system && q.code===r.code && observationTime(a)>observationTime(b);
}

function renderChanges(groups, data) {
  const list = document.getElementById("change-list");
  list.replaceChildren();
  const comparable = groups.filter(g => g.coded && comparableQuantities(g.records[0],g.records[1])).slice(0,3);
  for (const group of comparable) {
    const [a,b] = group.records;
    const row = document.createElement("div");
    const title = document.createElement("span");
    title.className = "change-name";
    title.textContent = group.name;
    const vals = document.createElement("span");
    vals.className = "change-delta";
    vals.textContent = formatQuantity(b.valueQuantity)+" → "+formatQuantity(a.valueQuantity);
    const dates = document.createElement("p");
    dates.textContent = formatMeasurementDate(b)+" to "+formatMeasurementDate(a);
    row.append(title,vals,dates);
    list.append(row);
  }
  if (!comparable.length) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.textContent = data.retrieval.results.status==="unavailable" ?
      "Results unavailable." : "No pairs with comparable recorded codes, units and measurement dates.";
    list.append(empty);
  }
  if (comparable.length) {
    const note = document.createElement("div");
    note.className = "muted small";
    note.textContent = "These are recorded differences, not an interpretation of clinical significance.";
    list.append(note);
  }
}

function filterResultGroups() {
  const query = document.getElementById("result-search").value.trim().toLowerCase();
  let count = 0;
  document.querySelectorAll("#results > li").forEach(row => {
    const name = row.querySelector("summary");
    row.hidden = !!name && !name.textContent.toLowerCase().includes(query);
    if (!row.hidden) count++;
  });
  document.getElementById("no-matches").hidden = count!==0;
}

function updateConsentDisplay() {
  const checked = document.getElementById("ai-synthetic").checked;
  document.getElementById("privacy-ai-state").textContent = checked ?
    "Opted in for this session across Overview, Health Timeline and Visit Preparation. Runs only when you request it." :
    "Not opted in. Local AI is optional and runs on supported devices.";
  document.getElementById("dashboard-ai-state").textContent = aiBusy ?
    "Optional AI · Working in "+(aiJobScope==="overview"?"Overview":aiJobScope==="timeline"?"Health Timeline":"Visit Preparation") : displayedAIPlan ?
      (displayedAIPlan.mode==="ai" ? "Local AI · Plan generated" : "Rule-based fallback · Plan ready") :
      checked ? "Optional AI · Opted in" : "Optional AI · Not running";
}
