// Existing SMART authorization, FHIR retrieval, review, optional AI and sharing.
var params = new URLSearchParams(location.search);
var cameBackFromAuth = params.has("code") || params.has("error") || params.has("state");
var summary = null;
var visitQuestions = [];
var shareGeneration = 0;
var shareBusy = false;
var activeShareLink = "";
let sessionEnding=false;
const SESSION_MARKER = "healthlens-connected";

// AI stays optional; the original app never waits for a model download.
const AI_MODEL = "Qwen2.5-0.5B-Instruct-q4f32_1-MLC";
const WEBLLM_MODULE = "https://esm.run/@mlc-ai/web-llm@0.2.89";
let aiEnginePromise = null;
let aiCandidates = [];
let displayedAIPlan = null;
let aiBusy = false;
let aiJobScope="";
let aiProgressStatusId="ai-status";
let aiJobIsCurrent=()=>false;

const RECORD_SECTIONS = [
  { key: "problems", resource: "Condition", label: "Conditions" },
  { key: "allergies", resource: "AllergyIntolerance", label: "Allergies" },
  { key: "medications", resource: "MedicationRequest", label: "Medication requests" },
  { key: "immunizations", resource: "Immunization", label: "Immunizations" },
  { key: "results", resource: "Observation", label: "Observations" }
];

// Keep both landing and workspace hidden until session resolution.
// A new session opens the public landing; callback/resume opens the workspace.
function startHealthLens() {
  window.healthLensBootStarted=true;
  if(window.healthLensAssetFailed)return;
  // Detect an old stylesheet or visit module even when its URL returned 200.
  const styleReady=typeof getComputedStyle!=="function"||getComputedStyle(document.documentElement).getPropertyValue("--healthlens-release").trim()==="5.0";
  const modulesReady=typeof TIMELINE_RELEASE!=="undefined"&&TIMELINE_RELEASE==="5.0"&&
    typeof DASHBOARD_RELEASE!=="undefined"&&DASHBOARD_RELEASE==="5.0"&&
    typeof VISIT_RELEASE!=="undefined"&&VISIT_RELEASE==="5.0"&&
    typeof INSIGHT_RELEASE!=="undefined"&&INSIGHT_RELEASE==="5.0"&&
    typeof GROUNDING_RELEASE!=="undefined"&&GROUNDING_RELEASE==="5.0"&&
    typeof PRIVACY_RELEASE!=="undefined"&&PRIVACY_RELEASE==="5.0";
  if(!styleReady||!modulesReady||typeof visitSetEditing!=="function"||typeof insightInitialize!=="function"){showError("Some HealthLens files are from different releases. Upload all Sprint 5 files, then refresh.");return;}
  let expectedSession=cameBackFromAuth;
  try { expectedSession=expectedSession||sessionStorage.getItem(SESSION_MARKER)==="1"; } catch (_) {}
  document.getElementById("auth-title").textContent=expectedSession?"Connecting your health record":"Opening HealthLens";
  document.getElementById("auth-loading").textContent=expectedSession?"Retrieving your sandbox record…":"Checking your connection…";
  document.getElementById("auth-loading").hidden=false;
  try { initializeWorkspace(); visitInitialize(); insightInitialize(); privacyInitialize(); }
  catch (_) { showError(); return; }
  try{
    if(sessionStorage.getItem(PRIVACY_SIGNED_OUT)==="1"&&!cameBackFromAuth){showLanding();return;}
  }catch(_){}
  if (!window.FHIR) { showError(); return; }
  Promise.resolve().then(()=>FHIR.oauth2.ready()).then(client=>{
    document.getElementById("auth-title").textContent="Connecting your health record";
    document.getElementById("auth-loading").textContent="Retrieving your sandbox record…";
    return loadSummary(client).then(showSummary).catch(()=>showError());
  },()=>{
    if(expectedSession)showError();
    else showLanding();
  }).catch(()=>showError());
}

function showLanding() {
  document.documentElement?.setAttribute("data-healthlens-ready","");
  document.getElementById("auth-gate").hidden=true;
  document.getElementById("record").hidden=true;
  document.getElementById("signed-out").hidden=false;
  document.querySelector(".skip-link").href="#main-content";
}

function returnHome() {
  sessionEnding=true;
  document.getElementById("record").hidden=true;
  shareGeneration++;shareBusy=false;activeShareLink="";
  document.getElementById("share-link").value="";
  document.getElementById("qr").textContent="";
  document.getElementById("share-result").hidden=true;
  // Leaving the page must still work if a cached module failed to load.
  try{if(typeof insightConsentChanged==="function")insightConsentChanged(false);}catch(_){}
  try{
    if(typeof privacyClearSmartStorage==="function")privacyClearSmartStorage();
    else {sessionStorage.removeItem(SESSION_MARKER);sessionStorage.setItem("healthlens-signed-out","1");}
  }catch(_){}
  summary=null;
  if(typeof location.replace==="function")location.replace("./");
  else location.href="./";
}
// A restored page can contain old clinical content. Re-resolve the session.
window.addEventListener("pagehide",()=>{document.getElementById("record").hidden=true;});
window.addEventListener("pageshow",event=>{
  if(event.persisted){document.getElementById("record").hidden=true;location.reload?.();}
});

document.getElementById("sign-out").addEventListener("click", function (event) {
  event.preventDefault();
  returnHome();
});

document.getElementById("auth-home").addEventListener("click", event=>{event.preventDefault();returnHome();});
document.getElementById("share").addEventListener("click", async function () {
  if(shareBusy||activeShareLink)return;
  if (!summary || hasUnavailableSections(summary)) {
    document.getElementById("share-status").textContent =
      "Sharing is unavailable until all requested record sections can be retrieved.";
    return;
  }
  const generation=shareGeneration;
  shareBusy=true;
  privacyShareStarted();
  this.disabled=true;
  this.textContent="Creating health link…";
  try { await createHealthLink(summary,generation); }
  catch (_) {
    if(generation===shareGeneration){
      document.getElementById("share-status").textContent="Could not confirm health link creation. Please try again.";
      privacyShareFailed();
    }
  } finally {
    if(generation===shareGeneration){
      shareBusy=false;
      this.textContent="Create health link";
      this.disabled=!!activeShareLink||!summary||hasUnavailableSections(summary);
      privacyRenderSharing();
    }
  }
});
document.getElementById("copy-share-link").addEventListener("click", async function () {
  const status=document.getElementById("share-copy-status");
  if(!activeShareLink)return;
  try{await navigator.clipboard.writeText(activeShareLink);status.textContent="Health link copied. Share it only with your intended recipient.";}
  catch(_){const box=document.getElementById("share-link");box.focus();box.select?.();status.textContent="Select and copy the link above.";}
});

document.getElementById("ai-synthetic").addEventListener("change", function () {insightConsentChanged(this.checked);});
document.getElementById("ai-focus").addEventListener("change", function () { resetAIOutput(); updateAIButton(); });
document.getElementById("generate-ai-plan").addEventListener("click", generateAIVisitPlan);
document.getElementById("copy-ai-plan").addEventListener("click", copyAIPlan);
startHealthLens();

// The sandbox does not implement Patient/$summary. These reads are the
// sections of an International Patient Summary, scoped to the signed-in patient.
async function loadSummary(client) {
  const id = client.patient.id;
  if (!id) throw new Error("No patient was selected.");

  const [patient, ...sections] = await Promise.all([
    client.patient.read(),
    ...RECORD_SECTIONS.map(section => fetchSection(client, section, id))
  ]);

  const data = { patient: patient, retrieval: {} };
  sections.forEach(section => {
    data[section.key] = section.records;
    data.retrieval[section.key] = { status: section.status };
  });
  if(sessionEnding)throw new Error("Session ended");
  privacyCaptureConnection(client);
  summary = data;
  return data;
}

// Successful empty responses and failures are kept separate. This
// prevents an unsuccessful API call from being labeled a record gap.
async function fetchSection(client, section, id) {
  try {
    const records = await search(client, section.resource, id);
    if (!Array.isArray(records)) throw new Error("Unexpected response type");
    return {
      key: section.key, records: records,
      status: records.length ? "retrieved" : "empty"
    };
  } catch (error) {
    console.warn(section.resource + " retrieval failed.");
    return { key: section.key, records: [], status: "unavailable" };
  }
}

function hasUnavailableSections(data) {
  return RECORD_SECTIONS.some(section =>
    data.retrieval?.[section.key]?.status === "unavailable"
  );
}

function search(client, type, patientId) {
  return client.request(
    type + "?patient=" + encodeURIComponent(patientId) + "&_count=100",
    {
      pageLimit: 0,
      flat: true
    }
  ).then(function (resources) {
    return resources;
  });
}


function showSummary(data) {
  if(sessionEnding)return;
  document.getElementById("signed-out").hidden = true;
  document.getElementById("record").hidden = true;
  var patient = data.patient;
  document.getElementById("identity").textContent = [
    formatName(patient),
    patient.gender || "gender not recorded",
    patient.birthDate || "birth date not recorded",
    formatAge(patient.birthDate)
  ].join(" · ");
  fillList("problems", data.problems, conditionLabel, data.retrieval.problems.status);
  fillList("allergies", data.allergies, function (item) { return codeText(item.code); }, data.retrieval.allergies.status);
  fillList("medications", data.medications, medicationLabel, data.retrieval.medications.status);
  fillList("immunizations", data.immunizations, immunizationLabel, data.retrieval.immunizations.status);
  renderObservationGroups(data.results, data.retrieval.results.status);
  renderRecordReview(data);
  renderDashboard(data);
  visitLoad(data);
  insightLoadRecord(data);
  privacyNewRecord();
  resetShare(data);
  privacyRender(data);
  // Go straight to Overview on callback. Preserve the SMART client's own
  // URL/session handling (path, query parameters and history state).
  if(cameBackFromAuth){
    history.replaceState(history.state,"","#overview");
  }
  openCurrentView();
  try { sessionStorage.setItem(SESSION_MARKER,"1");sessionStorage.removeItem(PRIVACY_SIGNED_OUT); } catch (_) {}
  document.documentElement?.setAttribute("data-healthlens-ready","");
  document.getElementById("auth-gate").hidden=true;
  document.getElementById("auth-loading").hidden=true;
  document.getElementById("record").hidden=false;
  if(location.hash==="#timeline")timelineOnView();
}

function fillList(id, items, label, status) {
  var list = document.getElementById(id);
  list.textContent = "";
  if (status === "unavailable") {
    var unavailable = document.createElement("li");
    unavailable.className = "unavailable";
    unavailable.textContent = "Unavailable — retrieval failed";
    list.appendChild(unavailable);
    return;
  }
  if (!items.length) {
    var empty = document.createElement("li");
    empty.textContent = "No records returned";
    list.appendChild(empty);
    return;
  }
  items.forEach(function (item) {
    var li = document.createElement("li");
    li.textContent = label(item) || "Unnamed";
    list.appendChild(li);
  });
}

// SMART Health Link: encrypt the IPS, host it on the public SHL demo API,
// then put that short manifest URL in the link. Spec:
// https://hl7.org/fhir/uv/smart-health-cards-and-links/links-specification.html
function resetShare(data) {
  shareGeneration++;shareBusy=false;activeShareLink="";
  const partial=!data||hasUnavailableSections(data);
  const button=document.getElementById("share");
  button.hidden=false;button.disabled=partial;button.textContent="Create health link";
  document.getElementById("share-result").hidden=true;
  document.getElementById("share-link").hidden=true;
  document.getElementById("share-link").value="";
  document.getElementById("qr").textContent="";
  document.getElementById("qr").style.display="none";
  document.getElementById("copy-share-link").disabled=true;
  document.getElementById("share-copy-status").textContent="";
  document.getElementById("share-status").textContent=partial?"Sharing unavailable: some record sections could not be retrieved. Reconnect to try again.":"";
  privacyRenderSharing();
}

function showShareResult(viewer,generation) {
  if(generation!==shareGeneration||sessionEnding)return;
  activeShareLink=viewer;
  privacyShareSucceeded();
  const box=document.getElementById("share-link");
  box.value=viewer;box.hidden=false;
  document.getElementById("share-result").hidden=false;
  document.getElementById("share").hidden=true;
  document.getElementById("copy-share-link").disabled=false;
  const status=document.getElementById("share-status");
  try{drawQr(viewer);status.textContent="Your health link is ready.";}
  catch(_){document.getElementById("qr").textContent="";document.getElementById("qr").style.display="none";status.textContent="Your health link is ready to copy. QR code is unavailable.";}
}

async function createHealthLink(data,generation=shareGeneration) {
  var status = document.getElementById("share-status");
  status.textContent = "Encrypting the summary…";
  var jose = await import("https://cdn.jsdelivr.net/npm/jose@4.15.5/+esm");
  var bundle = ipsBundle(data);
  var keyBytes = crypto.getRandomValues(new Uint8Array(32));
  var key = base64url(keyBytes);
  var token = await new jose.CompactEncrypt(new TextEncoder().encode(JSON.stringify(bundle)))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", cty: "application/fhir+json" })
    .encrypt(keyBytes);

  if(generation!==shareGeneration)return;
  status.textContent = "Hosting the encrypted file…";
  var created = await fetch("https://api.vaxx.link/api/shl", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}"
  });
  if (!created.ok) throw new Error("Could not create a health link (" + created.status + ").");
  var shl = await created.json();
  if(generation!==shareGeneration)return;
  var uploaded = await fetch("https://api.vaxx.link/api/shl/" + encodeURIComponent(shl.id) + "/file", {
    method: "POST",
    headers: {
      "content-type": "application/fhir+json",
      authorization: "Bearer " + shl.managementToken
    },
    body: token
  });
  if (!uploaded.ok) throw new Error("Could not host the encrypted summary (" + uploaded.status + ").");

  var payload = {
    url: "https://api.vaxx.link/api/shl/" + shl.id,
    key: key,
    label: "International Patient Summary"
  };
  var shlink = "shlink:/" + base64url(JSON.stringify(payload));
  var viewer = "https://viewer.tcpdev.org/shlink.html#" + shlink;

  showShareResult(viewer,generation);
}

function drawQr(text) {
  var holder = document.getElementById("qr");
  holder.style.display = "block";
  holder.textContent = "";
  new QRCode(holder, {
    text: text,
    width: 240,
    height: 240,
    correctLevel: QRCode.CorrectLevel.L
  });
}

function ipsBundle(data) {
  var patient = data.patient;
  var entries = [entry(patient)];
  var problems = data.problems.map(entry);
  var allergies = data.allergies.map(entry);
  var medications = data.medications.map(entry);
  var immunizations = data.immunizations.map(entry);
  var results = data.results.map(entry);
  entries = entries.concat(problems, allergies, medications, immunizations, results);

  var composition = {
    resourceType: "Composition",
    status: "final",
    type: loinc("60591-5", "Patient summary Document"),
    subject: { reference: "urn:uuid:" + patient.id },
    date: new Date().toISOString(),
    title: "International Patient Summary",
    author: [{ display: "SMART Patient App" }],
    section: [
      section("Problems", "11450-4", problems),
      section("Allergies and intolerances", "48765-2", allergies),
      section("Medications", "10160-0", medications),
      section("Immunizations", "11369-6", immunizations),
      section("Results", "30954-2", results)
    ]
  };
  entries.unshift(entry(composition));

  return {
    resourceType: "Bundle",
    type: "document",
    timestamp: new Date().toISOString(),
    entry: entries
  };
}

function entry(resource) {
  if (!resource.id) resource.id = crypto.randomUUID();
  return { fullUrl: "urn:uuid:" + resource.id, resource: resource };
}

function section(title, code, entries) {
  var section = { title: title, code: loinc(code, title) };
  if (entries.length) {
    section.entry = entries.map(function (item) { return { reference: item.fullUrl }; });
  } else {
    section.emptyReason = { text: "No information available" };
  }
  return section;
}

function loinc(code, display) {
  return { coding: [{ system: "http://loinc.org", code: code, display: display }] };
}

function codeText(codeable) {
  if (!codeable) return "";
  if (codeable.text) return codeable.text;
  var coding = (codeable.coding || [])[0];
  return (coding && (coding.display || coding.code)) || "";
}

function medicationName(resource) {
  return codeText(resource.medicationCodeableConcept)
    || (resource.medicationReference && resource.medicationReference.display)
    || "Medication";
}

// Use the clinical measurement date when present. Do not treat the
// issue or import date as a measurement date.
function observationDate(item) {
  return item.effectiveDateTime ||
    item.effectivePeriod?.start ||
    item.effectiveInstant ||
    null;
}

function observationTime(item) {
  const date = observationDate(item);
  const time = date ? Date.parse(date) : NaN;
  return Number.isFinite(time) ? time : -Infinity;
}

function formatQuantity(quantity) {
  if (!quantity || quantity.value == null) return "Value not recorded";

  const formatted = Number(quantity.value).toLocaleString("en-CA", {
    maximumFractionDigits: 2,
    useGrouping: false
  });
  return [quantity.comparator, formatted, quantity.unit || quantity.code]
    .filter(part => part != null && part !== "")
    .join(" ");
}

// Present common FHIR Observation.value[x] types. The original
// quantities and resource fields are preserved for export/analysis.
function observationValue(item) {
  if (item.valueQuantity?.value != null) {
    return formatQuantity(item.valueQuantity);
  }
  if (item.valueCodeableConcept) {
    return codeText(item.valueCodeableConcept) || "Value not recorded";
  }
  if (item.valueString != null) return item.valueString;
  if (item.valueBoolean != null) return item.valueBoolean ? "Yes" : "No";
  if (item.valueInteger != null) return String(item.valueInteger);
  if (item.valueTime != null) return String(item.valueTime);
  if (item.valueDateTime != null) return String(item.valueDateTime);
  if (item.valueRange) {
    const lower = item.valueRange.low;
    const upper = item.valueRange.high;
    return [
      lower && lower.value != null ? formatQuantity(lower) : "Lower bound not recorded",
      upper && upper.value != null ? formatQuantity(upper) : "Upper bound not recorded"
    ].join(" to ");
  }
  if (item.valueRatio) {
    return formatQuantity(item.valueRatio.numerator) + " / " +
      formatQuantity(item.valueRatio.denominator);
  }
  if (item.dataAbsentReason) {
    const reason = codeText(item.dataAbsentReason);
    return reason ? "Value unavailable (" + reason + ")" : "Value unavailable";
  }
  return "Value not recorded";
}

function resultLine(item) {
  const name = codeText(item.code) || "Observation";
  const date = observationDate(item) || "Date not recorded";
  const value = Array.isArray(item.component) && item.component.length
    ? item.component.map(component =>
        (codeText(component.code) || "Component") + ": " +
        observationValue(component)
      ).join(" / ")
    : observationValue(item);

  return name + ": " + value + " — " + date;
}

// Group by a standard LOINC code where available, otherwise another
// coded identifier, falling back to display text for uncoded tests.
// Grouping never removes records or modifies the raw FHIR resources.
function renderObservationGroups(observations, status) {
  const container = document.getElementById("results");
  const heading = document.getElementById("results-heading");
  container.textContent = "";
  if (status === "unavailable") {
    heading.textContent = "Results (unavailable)";
    const unavailable = document.createElement("li");
    unavailable.className = "unavailable";
    unavailable.textContent = "Unavailable — retrieval failed";
    container.appendChild(unavailable);
    return;
  }
  heading.textContent = "Results (" + observations.length + ")";

  if (!observations.length) {
    const empty = document.createElement("li");
    empty.textContent = "No observations returned";
    container.appendChild(empty);
    return;
  }

  const groups = new Map();

  observations.forEach((item, index) => {
    const name = codeText(item.code) || "Unnamed observation";
    const codes = Array.isArray(item.code?.coding) ? item.code.coding : [];
    const coding = codes.find(c =>
      c.system === "http://loinc.org" && c.code
    ) || codes.find(c => c.code);

    const key = coding
      ? "code:" + (coding.system || "") + ":" + coding.code
      : item.code && codeText(item.code)
        ? "text:" + name
        : "uncoded:" + index;

    if (!groups.has(key)) {
      groups.set(key, { name: name, records: [] });
    }

    groups.get(key).records.push(item);
  });

  const sortedGroups = [...groups.values()]
    .sort((a, b) => a.name.localeCompare(b.name));

  sortedGroups.forEach(group => {
    group.records.sort((a, b) => {
      const aTime = observationTime(a);
      const bTime = observationTime(b);
      return aTime === bTime ? 0 : bTime > aTime ? 1 : -1;
    });

    const listItem = document.createElement("li");
    const details = document.createElement("details");
    const label = document.createElement("summary");
    label.textContent = group.name + " (" + group.records.length +
      (group.records.length === 1 ? " result)" : " results)");

    const history = document.createElement("ul");
    group.records.forEach(item => {
      const row = document.createElement("li");
      row.textContent = resultLine(item);
      history.appendChild(row);
    });

    details.appendChild(label);
    details.appendChild(history);
    listItem.appendChild(details);
    container.appendChild(listItem);
  });
}

// ================= HEALTHLENS RECORD REVIEW ENGINE =================
// These deterministic checks examine record structure and provenance.
// No disease diagnoses, clinical thresholds or treatment rules are used.

function codedKey(concept) {
  const coding = (concept?.coding || []).find(c => c.code && c.system);
  if (coding) return "coded:" + coding.system + "|" + coding.code;
  const label = codeText(concept).trim().toLowerCase();
  return label ? "label:" + label : null;
}

function codeHasValue(concept, code) {
  return (concept?.coding || []).some(c => c.code === code);
}

function conditionLabel(item) {
  const date = item.onsetDateTime || item.onsetPeriod?.start || item.recordedDate;
  const status = codeText(item.clinicalStatus);
  return [codeText(item.code) || "Condition",
          status ? "Status: " + status : "Status not recorded",
          date ? "Dated " + date : null].filter(Boolean).join(" · ");
}

function medicationLabel(item) {
  return [medicationName(item),
          "Request status: " + (item.status || "not recorded"),
          item.authoredOn ? "Ordered " + item.authoredOn : null]
    .filter(Boolean).join(" · ");
}

function immunizationLabel(item) {
  return [codeText(item.vaccineCode) || "Immunization",
          item.occurrenceDateTime || item.occurrenceString || "Date not recorded"]
    .join(" · ");
}

function repeatedRecords(records, keyFn) {
  const groups = new Map();
  records.forEach(item => {
    const key = keyFn(item);
    if (!key) return;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  return [...groups.values()].filter(group => group.length > 1);
}

function medicationKey(item) {
  if (item.medicationReference?.reference) {
    return "reference:" + item.medicationReference.reference;
  }
  return codedKey(item.medicationCodeableConcept);
}

function describeRepeated(groups, labelFn) {
  const visible = groups.slice(0, 5).map(group =>
    labelFn(group[0]) + " (" + group.length + " records)"
  );
  if (groups.length > 5) visible.push("and " + (groups.length - 5) + " more groups");
  return visible.join("; ");
}

function hasObservationValue(item) {
  return Object.keys(item).some(key =>
    /^value[A-Z]/.test(key) && item[key] != null && item[key] !== ""
  );
}

function observationHasRecordedContent(item) {
  // Panels may refer to member observations without having a separate
  // top-level value. Explicit absence reasons are not undocumented gaps.
  return hasObservationValue(item) ||
    Boolean(item.dataAbsentReason) ||
    Boolean(item.component?.length) ||
    Boolean(item.hasMember?.length);
}

function activeMedicationMissingDirections(item) {
  return item.status === "active" &&
    (!Array.isArray(item.dosageInstruction) || !item.dosageInstruction.length);
}

function analyzeRecord(data) {
  const findings = [];
  const questions = [];
  const addFinding = (kind, title, description, question) => {
    findings.push({ kind, title, description, question: question || null });
    if (question) questions.push(question);
  };
  const available = key =>
    data.retrieval?.[key]?.status === "retrieved" ||
    data.retrieval?.[key]?.status === "empty";

  RECORD_SECTIONS.forEach(section => {
    if (!available(section.key)) {
      addFinding("Data unavailable", section.label + " could not be retrieved",
        "No assessment was made for this section. Reload the app to try retrieving it again.");
    }
  });

  if (available("allergies") && !data.allergies.length) {
    addFinding("Completeness", "No allergy records returned",
      "The connected record returned no AllergyIntolerance resources. This does not mean there are no known allergies.",
      "Can we confirm whether my allergy and intolerance information is up to date?");
  }
  if (available("medications") && !data.medications.length) {
    addFinding("Completeness", "No medication requests returned",
      "No prescription-order records were returned. This does not establish whether you take any medications.",
      "Can we confirm whether my current medications are documented in my record?");
  }
  if (available("problems") && !data.problems.length) {
    addFinding("Completeness", "No condition records returned",
      "No Condition resources were returned. This may reflect the available record rather than your health history.",
      "Is my problem list and health history up to date?");
  }
  if (available("immunizations") && !data.immunizations.length) {
    addFinding("Completeness", "No immunization records returned",
      "No Immunization resources were returned. Vaccinations may be recorded in another system.",
      "Is my vaccination history documented here, or stored somewhere else?");
  }

  if (available("problems") && data.problems.length) {
    const reviewable = data.problems.filter(item =>
      !codeHasValue(item.verificationStatus, "entered-in-error") &&
      !codeHasValue(item.verificationStatus, "refuted")
    );
    const repeated = repeatedRecords(reviewable, item => codedKey(item.code));
    if (repeated.length) {
      addFinding("Reconciliation", "Repeated condition entries",
        describeRepeated(repeated, item => codeText(item.code) || "Condition") +
        ". Repeated entries may represent separate episodes, updates, or records that need reconciliation; they are not confirmed duplicates.",
        "Do the repeated condition entries represent different episodes or should any entries be reconciled?");
    }
    const missingStatus = reviewable.filter(item => !codeText(item.clinicalStatus));
    if (missingStatus.length) {
      addFinding("Completeness", "Condition status not recorded",
        missingStatus.length + " condition record(s) lack a readable clinical status.",
        "Can we clarify which of my listed conditions are current and which are historical?");
    }
  }

  if (available("medications") && data.medications.length) {
    const active = data.medications.filter(item => item.status === "active");
    const repeatedActive = repeatedRecords(active, medicationKey);
    if (repeatedActive.length) {
      addFinding("Reconciliation", "Multiple active requests for the same medication",
        describeRepeated(repeatedActive, medicationName) +
        ". Separate prescriptions may be intentional, so this is a review point rather than a medication error.",
        "Can we reconcile the multiple active requests and confirm which prescriptions are current?");
    }
    const missingDirections = active.filter(activeMedicationMissingDirections);
    if (missingDirections.length) {
      const names = [...new Set(missingDirections.map(medicationName))].slice(0, 5);
      addFinding("Completeness", "Directions not returned for active prescriptions",
        missingDirections.length + " active medication request(s) have no dosageInstruction returned: " +
        names.join(", ") + ". Directions may be documented elsewhere.",
        "Can we verify the directions for the prescriptions whose instructions are not visible in this record?");
    }
    questions.push("Can we review my medication requests against the medications I actually use?");
  }

  if (available("results") && data.results.length) {
    const reviewable = data.results.filter(item =>
      item.status !== "cancelled" && item.status !== "entered-in-error"
    );
    const undated = reviewable.filter(item =>
      !observationDate(item) && !item.effectiveTiming
    );
    if (undated.length) {
      addFinding("Completeness", "Measurement dates not returned",
        undated.length + " observation record(s) have no measurement date in the supported effective date, period, instant, or timing fields.",
        "Are measurement dates available for the results that do not have a date in this summary?");
    }
    const missingValue = reviewable.filter(item => !observationHasRecordedContent(item));
    if (missingValue.length) {
      addFinding("Completeness", "Observation values not returned",
        missingValue.length + " observation record(s) have no returned value, component, member, or explicit absence reason. These may be incomplete records or other observation types.",
        "Can we clarify whether results without a recorded value have additional information elsewhere?");
    }
  }

  return { findings, questions: [...new Set(questions)] };
}

function renderRecordReview(data) {
  const availability = document.getElementById("source-status");
  availability.textContent = "";
  RECORD_SECTIONS.forEach(section => {
    const status = data.retrieval[section.key].status;
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.className = "source-label";
    label.textContent = section.label;
    const value = document.createElement("span");
    value.className = "source-value source-" + status;
    value.textContent = status === "unavailable" ? "Unavailable" :
      status === "empty" ? "0 records returned" :
      data[section.key].length + " records";
    li.appendChild(label);
    li.appendChild(value);
    availability.appendChild(li);
  });

  const review = analyzeRecord(data);
  const findings = document.getElementById("review-findings");
  findings.textContent = "";
  document.getElementById("findings-heading").textContent =
    "Record review points (" + review.findings.length + ")";
  if (!review.findings.length) {
    const li = document.createElement("li");
    li.textContent = "No review points were identified by these checks. Other record issues may still exist.";
    findings.appendChild(li);
  }
  review.findings.forEach(finding => {
    const li = document.createElement("li");
    li.className = "finding";
    const kind = document.createElement("span");
    kind.className = "finding-kind";
    kind.textContent = finding.kind;
    const title = document.createElement("strong");
    title.textContent = finding.title;
    const description = document.createElement("p");
    description.textContent = finding.description;
    const details = document.createElement("details");
    const disclosure = document.createElement("summary");
    disclosure.append(kind, title);
    details.append(disclosure, description);
    li.appendChild(details);
    findings.appendChild(li);
  });
  visitQuestions = review.questions;
  // Sprint 3 builds the grounded AI shortlist after timeline data is loaded.
}

// ================= OPTIONAL, LOCAL WEBLLM VISIT COACH =================
// The model sees a bounded, clinical-field allowlist, never full FHIR resources.
// Grounded directives are validated before rendering facts and questions.

function selectPromptCandidates(candidates, focus) {
  // Balanced small shortlist, tuned to requested focus, no medical ranking.
  const sorted=[...candidates].sort((a,b)=>Number(b.topic===focus)-Number(a.topic===focus));
  const shortlist=[], seen=new Set();
  const offer=c=>{if(c&&!shortlist.includes(c)&&shortlist.length<10)shortlist.push(c);};
  if(focus!=="general")sorted.filter(c=>c.topic===focus).slice(0,4).forEach(offer);
  const defaults=new Set(visitDefaultIds(candidates));
  sorted.filter(c=>defaults.has(c.id)).forEach(offer);
  for(const c of shortlist)seen.add(c.topic==="results"?"results:"+c.category:c.topic+":"+c.source);
  for(const c of sorted){
    const key=c.topic==="results"?"results:"+c.category:c.topic+":"+c.source;
    if(!seen.has(key)){offer(c);seen.add(key);}
    if(shortlist.length===10)return shortlist;
  }
  for(const c of sorted){
    offer(c);
    if(shortlist.length===10)break;
  }
  return shortlist;
}

function updateAIButton() {
  const verified = document.getElementById("ai-synthetic").checked;
  document.getElementById("generate-ai-plan").disabled =
    aiBusy || !verified || !groundRecordCatalog(visitState.data,aiCandidates).length;
  document.getElementById("ai-focus").disabled=aiBusy;
  updateConsentDisplay();
  insightSyncControls();
}

function resetAIOutput() {
  displayedAIPlan = null;
  document.getElementById("ai-output").hidden = true;
  for(const id of ["ai-plan-title","ai-plan-opening","ai-plan-questions","ai-fallback-note","ai-copy-status"])document.getElementById(id).textContent="";
  document.getElementById("visit-apply-ai").hidden=true;
  const status = document.getElementById("ai-status");
  if (!groundRecordCatalog(visitState.data,aiCandidates).length) {
    status.textContent = "No record-specific visit questions are available yet.";
  } else if (!navigator.gpu) {
    status.textContent = "WebGPU is not available in this browser. The rule-based visit plan remains available.";
  } else {
    status.textContent = "Ready. The first local model download may take several minutes.";
  }
}

// Fixed error categories keep the diagnosis useful without exposing raw FHIR,
// model output, library exceptions, or network URLs in the patient interface.
function aiFailure(code) {
  const error=new Error(code);
  error.healthLensAICode=code;
  return error;
}
function aiFailureMessage(error) {
  const messages={
    WEBGPU_UNAVAILABLE:"WebGPU is unavailable in this browser. Try a current Chrome or Edge browser on a supported device.",
    GPU_ADAPTER_UNAVAILABLE:"The browser could not access a compatible GPU. Check browser graphics acceleration and try again.",
    MODULE_LOAD_FAILED:"The AI library could not download. Check your connection or any content blockers and retry.",
    MODEL_NOT_REGISTERED:"The pinned AI library does not contain the configured model.",
    MODEL_LOAD_FAILED:"The local model could not download or initialize. Check your connection, available device memory and storage, then retry.",
    INFERENCE_FAILED:"The model loaded, but local inference failed. Reload the page before trying again.",
    INVALID_OUTPUT:"The model ran, but did not return valid evidence-linked discussion topics after two attempts."
  };
  const code=error?.healthLensAICode;
  const safeCode=Object.prototype.hasOwnProperty.call(messages,code)?code:"INFERENCE_FAILED";
  return messages[safeCode]+" ("+safeCode+")";
}
async function getAIEngine() {
  if (!navigator.gpu) throw aiFailure("WEBGPU_UNAVAILABLE");
  if (!aiEnginePromise) {
    aiEnginePromise = (async () => {
      let adapter;
      try { adapter=await navigator.gpu.requestAdapter(); }
      catch (_) { throw aiFailure("GPU_ADAPTER_UNAVAILABLE"); }
      if(!adapter) throw aiFailure("GPU_ADAPTER_UNAVAILABLE");
      let webllm;
      try { webllm=await import(WEBLLM_MODULE); }
      catch (_) { throw aiFailure("MODULE_LOAD_FAILED"); }
      if(typeof webllm.CreateMLCEngine!=="function")throw aiFailure("MODULE_LOAD_FAILED");
      if(Array.isArray(webllm.prebuiltAppConfig?.model_list)&&
         !webllm.prebuiltAppConfig.model_list.some(entry=>entry.model_id===AI_MODEL)){
        throw aiFailure("MODEL_NOT_REGISTERED");
      }
      try {
        return await webllm.CreateMLCEngine(AI_MODEL, {
          initProgressCallback: report => {
            const status = document.getElementById(aiProgressStatusId);
            if(aiBusy&&aiJobIsCurrent()){
              const progress=Number.isFinite(report.progress)? " ("+Math.round(report.progress*100)+"%)":"";
              status.textContent="Downloading and preparing the local model"+progress+"…";
            }
          }
        });
      } catch (_) { throw aiFailure("MODEL_LOAD_FAILED"); }
    })().catch(error => {
      aiEnginePromise = null;
      throw error;
    });
  }
  return aiEnginePromise;
}

// Let the model return concise evidence directives without a JSON grammar engine.
async function aiValidatedCompletion(engine,messages,validate,current,status,maxTokens=100) {
  try{
  for(let attempt=0;attempt<2;attempt++){
    if(!current())return null;
    if(attempt)status.textContent="The model returned an unsupported answer. Retrying once…";
    let response;
    try {
      response=await engine.chat.completions.create({
        messages:attempt?messages.map((message,index)=>index===0?{...message,content:message.content+" Remember: use only the exact ID:intent or ID+ID:connect format from the prompt, separated by semicolons."}:message):messages,
        temperature:attempt?0.2:0.1,max_tokens:maxTokens,stream:false
      });
    } catch (_) {
      // Reinitialize a possibly broken engine on the next explicit retry.
      aiEnginePromise=null;
      throw aiFailure("INFERENCE_FAILED");
    }
    if(!current())return null;
    try { return validate(response.choices?.[0]?.message?.content); }
    catch (_) { /* retry once, without providing previous generated content */ }
  }
  throw aiFailure("INVALID_OUTPUT");
  }finally{
    // Clear the library chat context where supported, not cached model files.
    try{if(typeof engine.resetChat==="function")await engine.resetChat(false);}
    catch(_){aiEnginePromise=null;}
  }
}
function interruptRevokedAI(){
  const pending=aiEnginePromise, job=aiJobIsCurrent;
  if(aiBusy&&pending)Promise.resolve(pending).then(async engine=>{
    if(aiBusy&&aiJobIsCurrent===job&&!job()&&typeof engine.interruptGenerate==="function")await engine.interruptGenerate();
  }).catch(()=>{});
}
function buildAIMessages(catalog,focus,data=visitState.data) {
  return groundMessages("visit",catalog,data,focus);
}
function validateAIPlan(raw,catalog) {
  const topics=groundReadDirectives(raw,catalog);
  return {mode:"ai",opening:VISIT_DEFAULT_OPENING,openingFallback:false,
    questions:topics.map(t=>({source:t.label,question:t.question,evidence:t.sources.map(x=>x.label+": "+x.text).join(" • "),
      explanation:t.explanation,sources:t.sources,comparisons:t.sources.flatMap(x=>x.comparisons||[]),
      groupKey:t.sources.length===1?t.sources[0].groupKey||null:null,kind:"AI discussion topic"}))};
}

function makeFallbackPlan(candidates) {
  return {
    mode: "rule-based",
    opening: "I would like to review my record and clarify my questions during my visit.",
    questions: candidates.slice(0, 4),
    openingFallback: false
  };
}

async function generateAIVisitPlan() {
  if (aiBusy || !document.getElementById("ai-synthetic").checked) return;

  const revision=visitState.revision, consent=insightState.consentRevision;
  const current=()=>revision===visitState.revision&&consent===insightState.consentRevision&&document.getElementById("ai-synthetic").checked;
  const focus = document.getElementById("ai-focus").value;
  const candidates = selectPromptCandidates(aiCandidates, focus);
  const catalog=groundRecordCatalog(visitState.data,aiCandidates,focus);
  if(!catalog.length)return;
  const status = document.getElementById("ai-status");
  aiBusy = true;aiJobScope="visit";aiProgressStatusId="ai-status";aiJobIsCurrent=current;
  displayedAIPlan = null;
  document.getElementById("ai-output").hidden = true;
  document.getElementById("ai-focus").disabled = true;
  updateAIButton();

  try {
    const messages=buildAIMessages(catalog,focus);
    groundSetPreview("visit",messages);
    status.textContent = "Preparing the local AI model…";
    const engine = await getAIEngine();
    if(!current())return;
    status.textContent = "Generating your visit plan…";
    const plan=await aiValidatedCompletion(engine,messages,
      raw=>validateAIPlan(raw,catalog),current,status,120);
    if(!current()||!plan)return;
    renderAIPlan(plan);
    status.textContent = "Local AI created evidence-linked discussion topics. Review the questions and source facts before adding them.";
  } catch (error) {
    // Never pretend rule-based output was produced by an AI model.
    if(!current())return;
    console.warn("HealthLens local AI:",aiFailureMessage(error));
    renderAIPlan(makeFallbackPlan(candidates));
    status.textContent = aiFailureMessage(error)+" Your rule-based suggestions and agenda are still available.";
  } finally {
    aiBusy = false;aiJobScope="";aiProgressStatusId="ai-status";aiJobIsCurrent=()=>false;
    updateAIButton();
  }
}

function renderAIPlan(plan) {
  displayedAIPlan = plan;
  document.getElementById("visit-apply-ai").hidden=plan.mode!=="ai";
  document.getElementById("ai-plan-title").textContent =
    plan.mode === "ai" ? "Personalized AI visit questions" : "Your rule-based visit plan";
  document.getElementById("ai-plan-opening").textContent = plan.opening;
  const list = document.getElementById("ai-plan-questions");
  list.textContent = "";
  plan.questions.forEach(item => {
    const li = document.createElement("li");
    const question = document.createElement("strong");
    question.textContent = item.question;
    const evidence = document.createElement("span");
    evidence.className = "ai-evidence";
    evidence.textContent = item.evidence;
    li.appendChild(question);
    if(item.explanation)li.appendChild(timelineNode("p",item.explanation,"small muted"));
    const details=timelineNode("details",null,"visit-why");
    details.append(timelineNode("summary","Source evidence"),evidence);
    li.appendChild(details);
    list.appendChild(li);
  });
  const note = document.getElementById("ai-fallback-note");
  note.hidden = !plan.openingFallback;
  note.textContent = plan.openingFallback
    ? "The model organized the questions; the opening uses standard wording."
    : "";
  document.getElementById("ai-copy-status").textContent = "";
  document.getElementById("ai-output").hidden = false;
}

async function copyAIPlan() {
  if (!displayedAIPlan) return;
  const status = document.getElementById("ai-copy-status");
  const text = [displayedAIPlan.opening, "",
    ...displayedAIPlan.questions.map((item, i) =>
      (i + 1) + ". " + item.question)
  ].join("\n");
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = "Visit plan copied.";
  } catch (error) {
    status.textContent = "Could not copy automatically. Select and copy the plan above.";
  }
}

function formatName(patient) {
  var names = Array.isArray(patient.name) ? patient.name : [];
  var name = names.filter(function (item) { return item.use === "official"; })[0] || names[0];
  if (!name) return "Name not recorded";
  if (name.text) return name.text;
  var given = Array.isArray(name.given) ? name.given.join(" ") : "";
  return (given + " " + (name.family || "")).trim() || "Name not recorded";
}

function formatAge(birthDate) {
  if (!birthDate) return "age not recorded";
  var parts = birthDate.split("-");
  var year = Number(parts[0]);
  var month = Number(parts[1] || 1) - 1;
  var day = Number(parts[2] || 1);
  var today = new Date();
  var age = today.getFullYear() - year;
  if (today.getMonth() < month || (today.getMonth() === month && today.getDate() < day)) age -= 1;
  return age + " years";
}

function base64url(value) {
  var bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  var binary = "";
  bytes.forEach(function (byte) { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/=+$/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function showError(message) {
  // Do not display OAuth error payloads or a partially initialized dashboard.
  document.getElementById("record").hidden=true;
  document.getElementById("signed-out").hidden=true;
  document.getElementById("auth-gate").hidden=false;
  document.getElementById("auth-title").textContent="Connection unavailable";
  document.getElementById("auth-loading").hidden=true;
  document.getElementById("auth-actions").hidden=false;
  const node=document.getElementById("error");
  node.hidden=false;
  node.textContent=typeof message==="string"?message:"We couldn't open your health record. Reconnect or refresh after checking that all HealthLens files have been uploaded.";
  document.querySelector(".skip-link").href="#auth-gate";
}
