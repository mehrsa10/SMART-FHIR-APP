// HealthLens Sprint 2.1 — health categories, paired BP display, and visit selections.
// Read-only presentation of the FHIR observations already retrieved by app.js.
// No network calls, clinical thresholds, diagnostic rules, or model inference.
const TIMELINE_CHART_STATUSES = new Set(["final","amended","corrected"]);
const TIMELINE_EXCLUDED_STATUSES = new Set(["cancelled","entered-in-error"]);
const timelineState = {
  groups: [], rows: new Map(), selected: new Map(), active: null,
  category: "all", search: "", range: "all", from:"", to:"",
  series: "", points: [], plotLines: [], pointIndex: 0, geometry: [], band: null, latestRow:null, latestRows:[],
  retrieval:"empty", patientId:null
};
const tl = id => document.getElementById(id);
const HEALTH_TOPICS = [
  ["cardiovascular","Cardiovascular"],
  ["blood-sugar","Blood sugar"],
  ["cholesterol","Cholesterol"],
  ["kidney","Kidney function"],
  ["blood-count","Blood count"],
  ["electrolytes","Electrolytes"],
  ["body","Body measurements"],
  ["other-vitals","Other vital signs"],
  ["other","Other results"]
];
const BP_SERIES = [
  {key:"systolic",label:"Systolic",color:"#2D625A",dash:[]},
  {key:"diastolic",label:"Diastolic",color:"#805C39",dash:[6,4]}
];
function timelineTopicLabel(key) {
  return HEALTH_TOPICS.find(topic=>topic[0]===key)?.[1] || "Other results";
}
// Navigation only: source measurement labels/known component codes select a
// display topic, never a diagnosis, risk category, or clinical interpretation.
// Unmatched or unfamiliar labels remain in Other results.
function timelineDisplayName(group) {
  const name=group?.name||"Unnamed observation";
  const lower=name.toLowerCase();
  if(group?.isBloodPressure)return "Blood pressure";
  if((group?.coding?.system==="http://loinc.org"&&group.coding.code==="4548-4")||/hemoglobin a1c|hba1c/i.test(name))return "HbA1c (hemoglobin A1c)";
  if(/low density lipoprotein cholesterol|\bldl cholesterol\b/.test(lower))return "LDL cholesterol";
  if(/high density lipoprotein cholesterol|\bhdl cholesterol\b/.test(lower))return "HDL cholesterol";
  if(/estimated glomerular filtration rate|\begfr\b/.test(lower))return "eGFR";
  return name;
}
function timelineHealthTopic(group) {
  const name=(group.name||"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
  const code=group.coding?.system==="http://loinc.org"?group.coding.code:null;
  if(group.isBloodPressure||["8480-6","8462-4","85354-9"].includes(code)||
     /\b(blood pressure|systolic|diastolic|heart rate|pulse rate)\b/.test(name))return "cardiovascular";
  if(code==="4548-4"||/\b(hba1c|a1c|hemoglobin a1c|glucose|blood sugar|glycated hemoglobin)\b/.test(name))return "blood-sugar";
  if(/\b(cholesterol|triglyceride[s]?|hdl|ldl|lipoprotein)\b/.test(name))return "cholesterol";
  if(/\b(creatinine|egfr|glomerular filtration|urea nitrogen|microalbumin|albumin creatinine|urine albumin)\b/.test(name))return "kidney";
  if(/\b(hemoglobin|haemoglobin|hematocrit|haematocrit|erythrocyte[s]?|leukocyte[s]?|neutrophil[s]?|lymphocyte[s]?|monocyte[s]?|eosinophil[s]?|basophil[s]?|platelet[s]?|mcv|mch|mchc|rdw|rbc|wbc|mpv|blood count|red cells|white cells|red blood cell[s]?|white blood cell[s]?|platelet distribution)\b/.test(name))return "blood-count";
  if(/\b(sodium|potassium|chloride|calcium|carbon dioxide|bicarbonate|magnesium|phosphate|phosphorus)\b/.test(name))return "electrolytes";
  if(/\b(body height|body weight|body mass index|bmi|waist circumference|head circumference|height|weight)\b/.test(name))return "body";
  if(group.categories.has("vital-signs")||/\b(body temperature|oral temperature|respiratory rate|oxygen saturation|pulse oximetry)\b/.test(name))return "other-vitals";
  return "other";
}
function timelineBPSide(group) {
  if(!group?.coded||group.coding?.system!=="http://loinc.org")return null;
  return group.coding.code==="8480-6"?"systolic":group.coding.code==="8462-4"?"diastolic":null;
}
function timelineCombineBP(groups) {
  // Only the standard LOINC component codes are combined. Keep panel contexts
  // distinct; standalone readings and panel readings cannot silently merge.
  // The original rows and raw observation groups are kept intact.
  const contexts=new Map(), consumed=new Set(), paired=[];
  for(const group of groups){
    const side=timelineBPSide(group);
    if(!side)continue;
    const [shape,parent]=JSON.parse(group.key);
    const context=JSON.stringify([shape,parent]);
    if(!contexts.has(context))contexts.set(context,{});
    contexts.get(context)[side]=group;
  }
  for(const [context,pair] of contexts) {
    if(!pair.systolic||!pair.diastolic)continue;
    const members=[pair.systolic,pair.diastolic];
    const rows=[];
    for(const member of members){
      consumed.add(member.key);
      const side=timelineBPSide(member);
      member.rows.forEach(row=>{row.bpSide=side;rows.push(row);});
    }
    rows.sort((a,b)=>(b.time??-Infinity)-(a.time??-Infinity)||a.key.localeCompare(b.key));
    const [shape,parent]=JSON.parse(context);
    const parentCode=parent?JSON.parse(parent)[1]:null;
    const bpContext=shape==="component"?[pair.systolic.parentName,parentCode?"Panel "+parentCode:""].filter(Boolean).join(" · "):"Standalone observations";
    paired.push({key:"blood-pressure:"+context,name:"Blood pressure",parentName:pair.systolic.parentName,bpContext,
      coded:true,coding:null,isBloodPressure:true,aliases:["systolic","diastolic","8480-6","8462-4",...members.map(g=>g.name)],
      categories:new Set(members.flatMap(g=>[...g.categories])),rows});
  }
  return [...groups.filter(g=>!consumed.has(g.key)),...paired].sort((a,b)=>a.name.localeCompare(b.name)||a.parentName.localeCompare(b.parentName));
}
function timelineHealthBuckets(groups) {
  return HEALTH_TOPICS.map(([key,label])=>({key,label,groups:groups.filter(g=>g.topic===key)})).filter(bucket=>bucket.groups.length);
}
function timelineUniqueLatest(rows) {
  const dated=rows.filter(r=>r.time!==null&&!TIMELINE_EXCLUDED_STATUSES.has(r.status))
    .sort((a,b)=>b.time-a.time||a.key.localeCompare(b.key));
  return dated.length&&(!dated[1]||dated[0].time>dated[1].time)?dated[0]:null;
}
function timelineBPPreview(group) {
  const sys=timelineUniqueLatest(group.rows.filter(r=>r.bpSide==="systolic"));
  const dia=timelineUniqueLatest(group.rows.filter(r=>r.bpSide==="diastolic"));
  // Only render a compact ratio when both are from the very same source
  // Observation, with exact UCUM mm[Hg] quantities.
  const a=sys?.value.valueQuantity,b=dia?.value.valueQuantity;
  const mm=JSON.stringify(["http://unitsofmeasure.org","mm[Hg]"]);
  if(sys&&dia&&sys.time===dia.time&&sys.key.split(":")[0]===dia.key.split(":")[0]&&
      timelineEligible(sys)&&timelineEligible(dia)&&timelineUnitKey(a)===mm&&timelineUnitKey(b)===mm){
    return {value:timelineDisplayNumber(a.value)+" / "+timelineDisplayNumber(b.value)+" mmHg",date:timelineFormatDate(sys.rawDate)};
  }
  return {value:"View both readings",date:""};
}
function timelinePreview(group) {
  if(group.isBloodPressure)return timelineBPPreview(group);
  const row=timelineUniqueLatest(group.rows);
  if(!row)return {value:"View history",date:"No unique latest dated entry"};
  const q=row.value.valueQuantity;
  const value=q&&Number.isFinite(q.value)?
    [q.comparator,timelineDisplayNumber(q.value),q.unit||q.code].filter(Boolean).join(" "):timelineValue(row);
  return {value,date:timelineFormatDate(row.rawDate)+(TIMELINE_CHART_STATUSES.has(row.status)?"":" · "+row.status)};
}

function timelineCoding(concept) {
  const coding = Array.isArray(concept?.coding) ? concept.coding : [];
  return coding.find(c => c.system === "http://loinc.org" && c.code) ||
    coding.find(c => c.system && c.code) || null;
}
function timelineCodeKey(concept) {
  const c = timelineCoding(concept);
  return c ? JSON.stringify([c.system,c.code]) : null;
}
function timelineCategoryKeys(item) {
  const categories = new Set();
  for (const category of Array.isArray(item.category) ? item.category : []) {
    for (const c of Array.isArray(category.coding) ? category.coding : []) {
      if (c.system === "http://terminology.hl7.org/CodeSystem/observation-category" && c.code) categories.add(c.code);
    }
  }
  return categories.size ? [...categories] : ["uncategorized"];
}
function timelineCategoryLabel(value) {
  const labels = {"laboratory":"Laboratory results","vital-signs":"Vital signs","social-history":"Social history",
    "survey":"Surveys","exam":"Exam","imaging":"Imaging","procedure":"Procedures","therapy":"Therapy",
    "activity":"Activity","uncategorized":"Uncategorized"};
  return labels[value] || value;
}
function timelineDateKey(raw) {
  // Require a complete, valid calendar date. Partial dates remain in the table.
  if (typeof raw !== "string") return null;
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/);
  if (!match) return null;
  const epoch = Date.parse(match[1]+"T00:00:00Z");
  if (!Number.isFinite(epoch) || new Date(epoch).toISOString().slice(0,10) !== match[1]) return null;
  if (raw.length > 10 && (!/(Z|[+-]\d{2}:\d{2})$/.test(raw) || !Number.isFinite(Date.parse(raw)))) return null;
  return match[1];
}
function timelineTimestamp(raw) {
  return timelineDateKey(raw) ? Date.parse(raw.length===10 ? raw+"T00:00:00Z" : raw) : null;
}
function timelineFormatDate(raw) {
  if (!raw) return "Date not recorded";
  const day=timelineDateKey(raw);
  return day ? new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"short",day:"numeric",timeZone:"UTC"}).format(new Date(day+"T00:00:00Z")) : String(raw)+" (incomplete date)";
}
function timelineUnitKey(q) {
  return q && typeof q.system==="string" && q.system && typeof q.code==="string" && q.code ?
    JSON.stringify([q.system,q.code]) : null;
}
function timelineUnitLabel(q) {return q?.system==="http://unitsofmeasure.org"&&q.code==="mm[Hg]"?"mmHg":q?.unit || q?.code || "Unit not recorded";}
function timelineDisplayNumber(n) {
  return Number(n).toLocaleString("en-CA",{maximumSignificantDigits:6,useGrouping:false});
}
function timelineExactQuantity(q) {
  if (q?.value == null) return "Value not recorded";
  return [q.comparator, String(q.value), q.unit || q.code].filter(x=>x!=null && x!=="").join(" ");
}
function timelineValue(row) {
  return row.value.valueQuantity?.value != null ? timelineExactQuantity(row.value.valueQuantity) : observationValue(row.value);
}
function timelineReferenceText(row) {
  const ranges = Array.isArray(row.value.referenceRange) ? row.value.referenceRange : [];
  if (!ranges.length) return "Not returned";
  return ranges.map(r => {
    const bounds = [];
    if (r.low?.value != null) bounds.push("Low "+timelineExactQuantity(r.low));
    if (r.high?.value != null) bounds.push("High "+timelineExactQuantity(r.high));
    if (r.text) bounds.push(r.text);
    const type = codeText(r.type);
    if (type) bounds.push("Type: "+type);
    const populations = (Array.isArray(r.appliesTo)?r.appliesTo:[]).map(codeText).filter(Boolean);
    if (populations.length) bounds.push("Applies to: "+populations.join(", "));
    if (r.age) {
      const age = [r.age.low && timelineExactQuantity(r.age.low),r.age.high && timelineExactQuantity(r.age.high)].filter(Boolean);
      if (age.length) bounds.push("Age: "+age.join(" to "));
    }
    return bounds.join(" · ") || "Range recorded; bounds not returned";
  }).join("; ");
}
function timelineRowKey(index, componentIndex) {return index+":"+componentIndex;}
function buildTimelineGroups(observations) {
  const map=new Map(), rows=new Map();
  const add = (item,index,value,componentIndex,parentCode) => {
    const component=componentIndex>=0;
    const coding=timelineCoding(value.code);
    const codeKey=timelineCodeKey(value.code);
    // Components are identified by both the parent panel and component code.
    // Uncoded measurements are never merged by display name.
    const groupKey=codeKey && (!component || parentCode) ?
      JSON.stringify([component?"component":"observation",component?parentCode:null,codeKey]) :
      "uncoded:"+timelineRowKey(index,componentIndex);
    const name=codeText(value.code) || (component?"Unnamed component":"Unnamed observation");
    const parentName=component ? (codeText(item.code)||"Unnamed panel") : "";
    if (!map.has(groupKey)) map.set(groupKey,{key:groupKey,name,parentName,coding,coded:!!codeKey&&(!component||!!parentCode),categories:new Set(),rows:[]});
    const group=map.get(groupKey);
    const rawDate=observationDate(item), day=timelineDateKey(rawDate);
    const row={key:timelineRowKey(index,componentIndex),name,parentName,groupKey,groupCoded:group.coded,
      rawDate,day,time:timelineTimestamp(rawDate),status:item.status||"unknown",value,sourceId:item.id||null};
    timelineCategoryKeys(item).forEach(k=>group.categories.add(k));
    group.rows.push(row); rows.set(row.key,row);
  };
  observations.forEach((item,index)=>{
    if (!item || typeof item!=="object") return;
    const components=Array.isArray(item.component)?item.component:[];
    if (components.length) {
      components.forEach((c,i)=>{if(c)add(item,index,c,i,timelineCodeKey(item.code));});
      // Some observations contain both a panel-level value and component values.
      if (Object.keys(item).some(key=>/^value[A-Z]/.test(key)) || item.dataAbsentReason) add(item,index,item,-1,null);
    } else add(item,index,item,-1,null);
  });
  const groups=[...map.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.parentName.localeCompare(b.parentName));
  groups.forEach(g=>g.rows.sort((a,b)=>(b.time??-Infinity)-(a.time??-Infinity)||a.key.localeCompare(b.key)));
  const presentation=timelineCombineBP(groups);
  const pairedCount=presentation.filter(group=>group.isBloodPressure).length;
  presentation.forEach(group=>{
    group.topic=timelineHealthTopic(group);group.displayName=timelineDisplayName(group);
    if(group.isBloodPressure&&pairedCount>1)group.displayName+=" ("+group.bpContext+")";
  });
  return {groups:presentation,rows};
}
function timelineEligible(row) {
  const q=row.value.valueQuantity;
  return row.groupCoded && row.time!==null && TIMELINE_CHART_STATUSES.has(row.status) &&
    q && !q.comparator && Number.isFinite(q.value) && !!timelineUnitKey(q);
}
function timelineSeries(rows) {
  const series=new Map();
  for(const row of rows) {
    if(!timelineEligible(row))continue;
    const q=row.value.valueQuantity,key=timelineUnitKey(q);
    if(!series.has(key))series.set(key,{key,label:timelineUnitLabel(q),rows:[]});
    series.get(key).rows.push(row);
  }
  return [...series.values()].sort((a,b)=>b.rows.length-a.rows.length||a.label.localeCompare(b.label));
}
function timelineSharedBand(points) {
  // Only a single identical, bounded range, with the same coded unit on
  // both limits and every point. Qualifiers and differing ranges remain table-only.
  if(!points.length)return null;
  let band=null;
  for(const row of points) {
    const ranges=row.value.referenceRange;
    if(!Array.isArray(ranges)||ranges.length!==1)return null;
    const r=ranges[0], q=row.value.valueQuantity, u=timelineUnitKey(q);
    if(!Number.isFinite(r.low?.value)||!Number.isFinite(r.high?.value)||r.low.comparator||r.high.comparator||
      r.low.value>r.high.value||timelineUnitKey(r.low)!==u||timelineUnitKey(r.high)!==u||
      r.age||r.appliesTo?.length||r.text||r.type)return null;
    const candidate={low:r.low.value,high:r.high.value,unit:timelineUnitLabel(q)};
    if(band&&(band.low!==candidate.low||band.high!==candidate.high))return null;
    band=candidate;
  }
  return band;
}
function timelineCompare(points) {
  if(points.length<2)return null;
  const first=points[0],last=points[points.length-1];
  if(first.time>=last.time)return null;
  // Tied earliest/latest measurements leave the endpoints ambiguous.
  if(points[1].time===first.time||points[points.length-2].time===last.time)return null;
  const delta=last.value.valueQuantity.value-first.value.valueQuantity.value;
  if(!Number.isFinite(delta))return null;
  return {first,last,delta};
}
function timelineDefaultGroup(groups) {
  // Prefer a long, comparable numeric history; deterministic ordering, not clinical ranking.
  const bp=groups.find(g=>g.isBloodPressure);
  if(bp)return bp;
  let best=null, count=0;
  for(const g of groups) {
    const n=timelineSeries(g.rows)[0]?.rows.length||0;
    if(n>count){best=g;count=n;}
  }
  return best||groups[0]||null;
}
function timelineRowsInRange(group) {
  if (!group)return [];
  if(!timelineState.from&&!timelineState.to)return group.rows.slice();
  return group.rows.filter(r=>r.day&&(!timelineState.from||r.day>=timelineState.from)&&(!timelineState.to||r.day<=timelineState.to));
}
function timelineFilteredGroups() {
  // Search across all topics, including both standard BP component names.
  const query=timelineState.search.trim().toLowerCase();
  return timelineState.groups.filter(g=>(!query||
    [g.name,g.displayName,g.parentName,g.bpContext,g.coding?.code,timelineTopicLabel(g.topic),...(g.aliases||[])].join(" ").toLowerCase().includes(query)));
}
function timelineNode(tag,text,className) {
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(className)node.className=className;
  return node;
}
function timelineOption(select,label,value) {
  const option=timelineNode("option",label);
  option.value=value;select.appendChild(option);
}
function timelineSetActive(group) {
  timelineState.active=group?.key||null;
  timelineState.series="";
  timelineState.range="all";timelineState.from="";timelineState.to="";
  tl("timeline-start").value="";tl("timeline-end").value="";
  timelineSetDateError("");
}
function timelineSetDateError(text) {
  tl("timeline-date-error").textContent=text;
  tl("timeline-date-error").hidden=!text;
}
function timelineSetPressed() {
  document.querySelectorAll("[data-timeline-range]").forEach(b=>b.setAttribute("aria-pressed",String(timelineState.range===b.dataset.timelineRange)));
}
function timelineOpenAll() {
  timelineState.category="all";timelineState.search="";
  tl("timeline-search").value="";
  timelineSetActive(null);
  timelineRenderPicker(false);timelineRenderDetail();
}
function timelineOpenTopic(key,focusDetail=false) {
  const bucket=timelineHealthBuckets(timelineFilteredGroups()).find(b=>b.key===key);
  if(!bucket)return;
  timelineState.category=key;
  timelineSetActive(timelineDefaultGroup(bucket.groups));
  timelineRenderPicker();timelineRenderDetail();
  if(focusDetail){
    tl("timeline-measurement-name").focus();
    tl("timeline-measurement-name").scrollIntoView({block:"start"});
  }
}
function timelineOpenMeasurement(group,focusDetail=false) {
  timelineState.category=group.topic;timelineSetActive(group);
  timelineRenderPicker();timelineRenderDetail();
  if(focusDetail){
    tl("timeline-measurement-name").focus();
    tl("timeline-measurement-name").scrollIntoView({block:"start"});
  }
}
function timelineRenderTopicOverview(buckets) {
  const box=tl("timeline-category-cards");box.replaceChildren();
  for(const bucket of buckets){
    const row=timelineNode("button",null,"timeline-category-card");row.type="button";
    const header=timelineNode("span",null,"timeline-category-card-label");
    header.append(timelineNode("span",bucket.label,"timeline-category-card-title"),
      timelineNode("span",bucket.groups.length+" "+(bucket.groups.length===1?"measurement":"measurements"),"timeline-category-card-count"));
    const preview=timelineNode("span",null,"timeline-category-preview");
    // Show a maximum of three measurements per category. More are discoverable
    // after opening the category; don't rank them by clinical risk.
    const groups=bucket.groups.slice().sort((a,b)=>Number(!!b.isBloodPressure)-Number(!!a.isBloodPressure)||a.name.localeCompare(b.name));
    groups.slice(0,3).forEach(g=>{
      const item=timelineNode("span",null,"timeline-category-result"),value=timelinePreview(g);
      const right=timelineNode("span",value.value,"timeline-category-result-value");
      if(value.date)right.appendChild(timelineNode("small",value.date));
      item.append(timelineNode("span",g.displayName,"timeline-category-result-name"),right);preview.appendChild(item);
    });
    if(groups.length>3)preview.appendChild(timelineNode("span","+"+(groups.length-3)+" more","small muted"));
    const arrow=timelineNode("span","→","timeline-category-arrow");arrow.setAttribute("aria-hidden","true");
    row.append(header,preview,arrow);row.addEventListener("click",()=>timelineOpenTopic(bucket.key,true));box.appendChild(row);
  }
  tl("timeline-category-empty").hidden=!!buckets.length;
  tl("timeline-category-empty").textContent=timelineState.retrieval==="unavailable"?"Observation retrieval failed.":"No matching health categories.";
}
function timelineRenderPicker(preserveFocus=true) {
  const groups=timelineFilteredGroups(),buckets=timelineHealthBuckets(groups);
  if(timelineState.active&&!groups.some(g=>g.key===timelineState.active)){timelineState.category="all";timelineSetActive(null);}
  const box=tl("timeline-measurements");
  const previouslyFocused=preserveFocus&&box.contains?.(document.activeElement);
  box.replaceChildren();
  let selectedButton=null,activeTopicButton=null;
  for(const bucket of buckets) {
    const expanded=bucket.key===timelineState.category||!!timelineState.search.trim();
    const section=timelineNode("section",null,"timeline-topic");
    const trigger=timelineNode("button",null,"timeline-topic-button");
    trigger.type="button";trigger.dataset.topic=bucket.key;
    trigger.setAttribute("aria-expanded",String(expanded));
    trigger.setAttribute("aria-controls","timeline-topic-"+bucket.key);
    trigger.append(timelineNode("span",bucket.label),timelineNode("span",bucket.groups.length+" "+(expanded?"−":"+"),"timeline-topic-count"));
    trigger.addEventListener("click",()=>{
      if(bucket.key===timelineState.category&&!timelineState.search.trim()){
        timelineState.category="all";timelineSetActive(null);timelineRenderPicker();timelineRenderDetail();tl("timeline-all-categories").focus();
      }else timelineOpenTopic(bucket.key,true);
    });
    section.appendChild(trigger);
    if(bucket.key===timelineState.category)activeTopicButton=trigger;
    const children=timelineNode("div",null,"timeline-topic-children");
    children.id="timeline-topic-"+bucket.key;children.hidden=!expanded;
    for(const g of bucket.groups){
      const button=timelineNode("button",null,"measurement-option");
      button.type="button";button.dataset.groupKey=g.key;
      button.setAttribute("aria-current", String(g.key===timelineState.active));
      const labels=timelineNode("span");
      labels.appendChild(timelineNode("span",g.displayName,"measurement-option-name"));
      const meta=g.isBloodPressure?"Systolic and diastolic":g.parentName||timelineCategoryLabel([...g.categories][0]);
      if(meta)labels.appendChild(timelineNode("span",meta,"measurement-option-meta"));
      button.append(labels,timelineNode("span",g.rows.length.toString(),"measurement-option-count"));
      button.addEventListener("click",()=>{if(timelineState.active!==g.key)timelineOpenMeasurement(g,true);});
      children.appendChild(button);if(g.key===timelineState.active)selectedButton=button;
    }
    section.appendChild(children);box.appendChild(section);
  }
  if(previouslyFocused)(selectedButton||activeTopicButton||tl("timeline-all-categories")).focus();
  tl("timeline-all-categories").setAttribute("aria-current",String(!timelineState.active));
  tl("timeline-group-count").textContent=buckets.length+" "+(buckets.length===1?"category":"categories")+" · "+groups.length+" "+(groups.length===1?"measurement":"measurements");
  tl("timeline-no-measurements").hidden=!!groups.length;
  timelineRenderTopicOverview(buckets);
}
function timelinePreset(years) {
  const group=timelineState.groups.find(g=>g.key===timelineState.active);
  const latest=group?.rows.filter(r=>r.day).map(r=>r.day).sort().pop();
  if(years==="all"){
    timelineState.range="all";timelineState.from="";timelineState.to="";
  } else if(latest) {
    const date=new Date(latest+"T00:00:00Z"),month=date.getUTCMonth(),day=date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCFullYear(date.getUTCFullYear()-Number(years));
    const lastDay=new Date(Date.UTC(date.getUTCFullYear(),month+1,0)).getUTCDate();
    date.setUTCDate(Math.min(day,lastDay));
    timelineState.range=years;timelineState.from=date.toISOString().slice(0,10);timelineState.to=latest;
  } else {
    timelineSetDateError("There are no complete measurement dates for this selection.");
    return;
  }
  tl("timeline-start").value=timelineState.from;tl("timeline-end").value=timelineState.to;
  timelineSetDateError("");timelineRenderDetail();
}
function timelineApplyDates() {
  const from=tl("timeline-start").value,to=tl("timeline-end").value;
  if((from&&!timelineDateKey(from))||(to&&!timelineDateKey(to))||(from&&to&&from>to)){
    timelineSetDateError("Enter valid dates with From on or before To.");return;
  }
  timelineState.from=from;timelineState.to=to;timelineState.range=from||to?"custom":"all";
  timelineSetDateError("");timelineRenderDetail();
}

function initializeTimeline() {
  tl("timeline-all-categories").addEventListener("click",timelineOpenAll);
  tl("timeline-search").addEventListener("input",()=>{
    timelineState.search=tl("timeline-search").value;timelineState.category="all";timelineSetActive(null);timelineRenderPicker(false);timelineRenderDetail();
  });
  document.querySelectorAll("[data-timeline-range]").forEach(b=>b.addEventListener("click",()=>timelinePreset(b.dataset.timelineRange)));
  tl("timeline-date-apply").addEventListener("click",timelineApplyDates);
  tl("timeline-series").addEventListener("change",()=>{
    timelineState.series=tl("timeline-series").value;timelineRenderDetail();
  });
  tl("timeline-point-prev").addEventListener("click",()=>timelineFocusPoint(timelineState.pointIndex-1));
  tl("timeline-point-next").addEventListener("click",()=>timelineFocusPoint(timelineState.pointIndex+1));
  tl("timeline-chart").addEventListener("click",e=>{
    const rect=tl("timeline-chart").getBoundingClientRect();
    if(!timelineState.geometry.length)return;
    const x=e.clientX-rect.left,y=e.clientY-rect.top;
    let closest=0,best=Infinity;
    timelineState.geometry.forEach((p,i)=>{const d=(p.x-x)**2+(p.y-y)**2;if(d<best){best=d;closest=i;}});
    timelineFocusPoint(closest);
  });
  tl("timeline-add-latest").addEventListener("click",()=>{
    for(const row of timelineState.latestRows)if(!timelineState.selected.has(row.key))timelineToggleSelection(row,true);
  });
  tl("visit-clear-results").addEventListener("click",()=>{
    timelineState.selected.clear();timelineRenderSelections();timelineRenderDetail();
    tl("visit-selection-status").textContent="Selection cleared.";
  });
  tl("visit-copy-results").addEventListener("click",async()=>{
    if(!timelineState.selected.size)return;
    try {
      await navigator.clipboard.writeText([...timelineState.selected.values()].map(timelineSelectionText).join("\n"));
      tl("visit-selection-status").textContent="Selected measurements copied.";
    } catch {
      tl("visit-selection-status").textContent="Copy unavailable. You can select and copy the visible list.";
    }
  });
  if(typeof ResizeObserver==="function"){
    const observer=new ResizeObserver(()=>timelineDrawChart());
    observer.observe(tl("timeline-chart"));
  }
  window.addEventListener("resize",timelineDrawChart);
}
function loadTimeline(data) {
  const patientId=data.patient?.id || null;
  // A reconnect or a different patient must never inherit selections.
  timelineState.selected.clear();
  timelineState.patientId=patientId;
  timelineState.category="all";timelineState.search="";
  tl("timeline-search").value="";
  timelineState.retrieval=data.retrieval?.results?.status||"unavailable";
  const built=buildTimelineGroups(timelineState.retrieval==="unavailable"?[]:data.results||[]);
  timelineState.groups=built.groups;timelineState.rows=built.rows;
  tl("timeline-source-status").textContent=timelineState.retrieval==="unavailable"?"Observation retrieval failed. Timeline data is unavailable.":
    (data.results||[]).length+" observation records returned · "+timelineHealthBuckets(built.groups).length+" health categories";
  timelineSetActive(null);
  timelineRenderPicker(false);timelineRenderDetail();timelineRenderSelections();
}

function timelineRenderDetail() {
  const group=timelineState.groups.find(g=>g.key===timelineState.active);
  tl("timeline-category-overview").hidden=!!group;
  tl("timeline-detail").hidden=!group;
  if(!group){
    timelineState.points=[];timelineState.plotLines=[];timelineState.geometry=[];timelineState.band=null;timelineState.latestRow=null;timelineState.latestRows=[];
    tl("timeline-chart-container").hidden=true;
    tl("timeline-history").replaceChildren();
    tl("timeline-add-latest").disabled=true;return;
  }
  const rows=timelineRowsInRange(group);
  const allSeries=timelineSeries(group.rows);
  // Units are chosen from the entire measurement history so changing dates
  // never silently switches the unit. The entire filtered table stays visible.
  if(!allSeries.some(s=>s.key===timelineState.series)){
    const shared=group.isBloodPressure&&allSeries.find(s=>new Set(s.rows.map(r=>r.bpSide)).size===2);
    timelineState.series=(shared||allSeries[0])?.key||"";
  }
  const selectedSeries=allSeries.find(s=>s.key===timelineState.series);
  const unitSelect=tl("timeline-series");unitSelect.replaceChildren();
  if(!allSeries.length)timelineOption(unitSelect,"No chartable values","");
  allSeries.forEach(s=>timelineOption(unitSelect,s.label+" · "+s.rows.length+" total",s.key));
  unitSelect.value=timelineState.series;unitSelect.disabled=allSeries.length<2;
  tl("timeline-measurement-name").textContent=group?.displayName||"Choose a measurement";
  tl("timeline-measurement-context").textContent=group?
    [timelineTopicLabel(group.topic),group.name!==group.displayName?"Source: "+group.name:"",group.isBloodPressure?"Systolic and diastolic · "+group.bpContext+" · same coded unit per chart":group.parentName,group.isBloodPressure?"":group.coding?.code?"Code "+group.coding.code:"No coded identifier"].filter(Boolean).join(" · "):"";
  timelineSetPressed();
  document.querySelectorAll("[data-timeline-range]").forEach(b=>{b.disabled=!group;});
  tl("timeline-start").disabled=!group;tl("timeline-end").disabled=!group;tl("timeline-date-apply").disabled=!group;
  const points=rows.filter(r=>timelineEligible(r)&&timelineUnitKey(r.value.valueQuantity)===timelineState.series)
    .sort((a,b)=>a.time-b.time||a.key.localeCompare(b.key));
  timelineState.points=points;timelineState.pointIndex=Math.max(0,points.length-1);
  timelineState.plotLines=group.isBloodPressure?BP_SERIES.map(line=>({...line,rows:points.filter(row=>row.bpSide===line.key)})).filter(line=>line.rows.length):
    [{key:"measurement",label:group.name,color:"#2D625A",dash:[],rows:points}];
  // Never share one reference band between medically distinct BP components.
  timelineState.band=group.isBloodPressure?null:timelineSharedBand(points);timelineState.geometry=[];
  tl("timeline-single-metrics").hidden=!!group.isBloodPressure;
  tl("timeline-bp-metrics").hidden=!group.isBloodPressure;
  tl("timeline-bp-legend").hidden=!group.isBloodPressure;
  if(group.isBloodPressure)timelineRenderBPMetrics(points,selectedSeries?.label||"");
  const latest=group.isBloodPressure?null:points[points.length-1], comparison=group.isBloodPressure?null:timelineCompare(points);
  const unit=selectedSeries?.label||"";
  const tiedLatest=!!latest&&points.length>1&&points[points.length-2].time===latest.time;
  tl("timeline-latest").textContent=latest?(tiedLatest?"Multiple results":timelineDisplayNumber(latest.value.valueQuantity.value)+" "+unit):"—";
  tl("timeline-latest-date").textContent=latest?(timelineFormatDate(latest.rawDate)+(tiedLatest?" · same recorded time":"")):"No charted result in the selected dates.";
  tl("timeline-change").textContent=comparison?(comparison.delta>0?"+":"")+timelineDisplayNumber(comparison.delta)+" "+unit:"—";
  tl("timeline-change-note").textContent=comparison?
    timelineFormatDate(comparison.first.rawDate)+" to "+timelineFormatDate(comparison.last.rawDate):
    "Requires two unambiguous, comparable dated measurements.";
  tl("timeline-chart-container").hidden=!points.length;
  tl("timeline-chart-empty").hidden=!!points.length;
  tl("timeline-chart-empty").textContent=!group?"Choose a test from Measurements.":
    !allSeries.length?"No finalized, exactly dated numeric values with matching coded units. See the recorded entries below.":"No chartable values for the selected dates and unit.";
  const anyRanges=rows.some(r=>r.value.referenceRange?.length);
  tl("timeline-reference-note").textContent=timelineState.band?"Shaded band: identical reference bounds returned for every charted measurement ("+
    timelineDisplayNumber(timelineState.band.low)+"–"+timelineDisplayNumber(timelineState.band.high)+" "+timelineState.band.unit+").":
    anyRanges?(group.isBloodPressure?"Reference ranges for systolic and diastolic readings, when returned, are shown separately in the history table.":"Recorded references are shown individually in the table. A shared chart band is not supported by these records."):"No reference ranges returned for the displayed entries.";
  const excluded=rows.length-points.length;
  const datesFiltered=!!(timelineState.from||timelineState.to);
  const incomplete=datesFiltered?(group?.rows.filter(r=>!r.day).length||0):0;
  tl("timeline-exclusions").textContent=(excluded?excluded+" of "+rows.length+" entries are table-only for this chart (different units, incomplete dates, status or non-numeric/bounded values). ":"")+
    (incomplete?incomplete+" entries with incomplete dates are excluded by the date filter.":"");
  tl("timeline-history-caption").textContent=rows.length+" recorded "+(rows.length===1?"entry":"entries")+
    (datesFiltered?" in the selected dates":" across all dates")+". Exact source values, grouped by this measurement.";
  timelineState.latestRows=group.isBloodPressure?
    BP_SERIES.map(line=>timelineUniqueLatest(rows.filter(row=>row.bpSide===line.key))).filter(Boolean):
    [timelineUniqueLatest(rows)].filter(Boolean);
  timelineState.latestRow=timelineState.latestRows[0]||null;
  timelineUpdateLatestButton();
  timelineRenderHistory(rows);
  tl("timeline-insight-text").textContent=group.isBloodPressure?
    "The chart displays systolic and diastolic readings separately on the same time axis. "+
    "Each line uses measurements with the selected coded unit. If only one line appears, the other has no chartable values for this date range and unit. Differences are not a clinical interpretation. Review the source values and dates with your clinician.":
    comparison ? group.name+" has "+points.length+" charted measurements in "+unit+". The first recorded value was "+
    timelineDisplayNumber(comparison.first.value.valueQuantity.value)+" and the latest was "+
    timelineDisplayNumber(comparison.last.value.valueQuantity.value)+". Ask your clinician what the recorded change means in context.":
    group.name+" has "+rows.length+" recorded entries in this view. Ask your clinician about their timing, interpretation and whether additional context is available.";
  timelinePointReadout();timelineOnView();
}
function timelineRenderBPMetrics(points,unit) {
  const box=tl("timeline-bp-metrics");box.replaceChildren();
  for(const line of BP_SERIES){
    const data=points.filter(row=>row.bpSide===line.key);
    const latest=data[data.length-1],tied=!!latest&&data.length>1&&data[data.length-2].time===latest.time;
    const comparison=timelineCompare(data),metric=timelineNode("div",null,"timeline-bp-metric bp-"+line.key);
    metric.append(timelineNode("p",line.label+" · latest charted","small muted"),
      timelineNode("p",latest?(tied?"Multiple results":timelineDisplayNumber(latest.value.valueQuantity.value)+" "+unit):"—","timeline-big-value"),
      timelineNode("p",latest?timelineFormatDate(latest.rawDate)+(tied?" · same recorded time":""):"No charted reading in these dates.","small muted"));
    metric.appendChild(timelineNode("p",comparison?"Recorded change: "+(comparison.delta>0?"+":"")+timelineDisplayNumber(comparison.delta)+" "+unit:"No unambiguous comparison.","small muted"));
    box.appendChild(metric);
  }
}
function timelineUpdateLatestButton() {
  const group=timelineState.groups.find(g=>g.key===timelineState.active);
  const rows=timelineState.latestRows;
  const pending=rows.filter(row=>!timelineState.selected.has(row.key));
  tl("timeline-add-latest").disabled=!pending.length;
  tl("timeline-add-latest").textContent=rows.length&&!pending.length?"Latest added":group?.isBloodPressure?"Add latest BP readings":"Add latest to visit";
  tl("timeline-add-latest").title=rows.length?(group?.isBloodPressure?"Add the most recent uniquely dated entry for each available component. Dates may differ.":"Add the latest uniquely dated result."):
    "No unique latest dated result; select individual rows instead.";
}
function timelineRenderHistory(rows) {
  const tbody=tl("timeline-history");tbody.replaceChildren();
  for(const row of rows) {
    const tr=timelineNode("tr");
    const dateCell=timelineNode("td",timelineFormatDate(row.rawDate),"timeline-row-date");
    if(row.rawDate)dateCell.title=row.rawDate;
    const resultCell=timelineNode("td");
    const group=timelineState.groups.find(g=>g.key===timelineState.active);
    if(group?.isBloodPressure)resultCell.appendChild(timelineNode("span",row.bpSide==="systolic"?"Systolic":"Diastolic","timeline-bp-label"));
    resultCell.appendChild(timelineNode("span",timelineValue(row)));
    tr.append(dateCell,resultCell,timelineNode("td",timelineReferenceText(row)),timelineNode("td",row.status));
    const td=timelineNode("td");const label=timelineNode("label",null,"timeline-visit-check");
    const input=timelineNode("input");input.type="checkbox";input.checked=timelineState.selected.has(row.key);
    input.disabled=TIMELINE_EXCLUDED_STATUSES.has(row.status);
    input.dataset.rowKey = row.key;
    input.setAttribute("aria-label","Select "+row.name+", "+timelineFormatDate(row.rawDate)+", "+timelineValue(row)+" for visit");
    input.addEventListener("change",()=>timelineToggleSelection(row,input.checked));
    label.appendChild(input);td.appendChild(label);tr.appendChild(td);tbody.appendChild(tr);
  }
  tl("timeline-history-table").hidden=!rows.length;tl("timeline-history-empty").hidden=!!rows.length;
  tl("timeline-history-empty").textContent=timelineState.retrieval==="unavailable"?"Measurement history unavailable.":
    timelineState.active?"No entries match the selected date range.":"Choose an available measurement.";
}
function timelineSelectionText(row) {
  return [row.name+(row.parentName?" ("+row.parentName+")":""),timelineValue(row),row.rawDate||"Date not recorded","Status: "+row.status,"Reference: "+timelineReferenceText(row)].join(" · ");
}
function timelineToggleSelection(row,selected) {
  if(TIMELINE_EXCLUDED_STATUSES.has(row.status))return;
  if(selected)timelineState.selected.set(row.key,row);else timelineState.selected.delete(row.key);
  timelineRenderSelections();
  // Update the existing controls without removing the focused checkbox.
  document.querySelectorAll("#timeline-history input[data-row-key]").forEach(input=>{
    input.checked=timelineState.selected.has(input.dataset.rowKey);
  });
  timelineUpdateLatestButton();
  tl("timeline-selection-status").textContent=selected?"Measurement added to visit preparation.":"Measurement removed from visit preparation.";
}
function timelineRenderSelections() {
  const count=timelineState.selected.size;tl("timeline-selected-count").textContent=String(count);
  tl("visit-selected-empty").hidden=!!count;tl("visit-copy-results").disabled=!count;tl("visit-clear-results").disabled=!count;
  const list=tl("visit-selected-results");list.replaceChildren();
  for(const row of timelineState.selected.values()){
    const li=timelineNode("li"),copy=timelineNode("div");
    copy.append(timelineNode("strong",row.name),timelineNode("p",timelineValue(row)+" · "+timelineFormatDate(row.rawDate)+" · "+row.status));
    const remove=timelineNode("button","Remove","button secondary");remove.type="button";
    remove.setAttribute("aria-label","Remove "+row.name+" "+timelineFormatDate(row.rawDate));
    remove.addEventListener("click",()=>{timelineToggleSelection(row,false);tl("visit-selection-status").textContent="Measurement removed.";});
    li.append(copy,remove);list.appendChild(li);
  }
  if(typeof visitRefreshBrief==="function")visitRefreshBrief();
}
function timelineFocusPoint(index) {
  if(!timelineState.points.length)return;
  timelineState.pointIndex=Math.min(timelineState.points.length-1,Math.max(0,index));
  timelinePointReadout();timelineDrawChart();
}
function timelinePointReadout() {
  const points=timelineState.points,i=timelineState.pointIndex,row=points[i];
  tl("timeline-point-readout").textContent=row?((timelineState.plotLines.some(line=>line.key==="systolic"||line.key==="diastolic")?(row.bpSide==="systolic"?"Systolic · ":"Diastolic · "):"")+timelineFormatDate(row.rawDate)+" · "+timelineValue(row)+" ("+(i+1)+" of "+points.length+")"):"";
  tl("timeline-point-prev").disabled=i<=0;
  tl("timeline-point-next").disabled=!row||i>=points.length-1;
  const chart=tl("timeline-chart");
  chart.setAttribute("aria-label",row?tl("timeline-measurement-name").textContent+", "+points.length+" charted readings. "+(timelineState.plotLines.some(line=>line.key==="systolic"||line.key==="diastolic")?"Systolic uses a solid green line; diastolic uses a dashed brown line. ":"")+"Use previous and next buttons or read the history table for exact values.":"No chartable measurement.");
}
function timelineOnView() {
  if(tl("view-timeline").hidden)return;
  if(typeof requestAnimationFrame==="function")requestAnimationFrame(timelineDrawChart);
  else timelineDrawChart();
}
function timelineDrawChart() {
  const canvas=tl("timeline-chart"),points=timelineState.points;
  if(!canvas||!points.length||tl("view-timeline").hidden||!canvas.getContext)return;
  const rect=canvas.getBoundingClientRect(),width=rect.width,height=rect.height;
  if(width<120||height<100)return;
  const pixelRatio=Math.min(window.devicePixelRatio||1,2);
  canvas.width=Math.round(width*pixelRatio);canvas.height=Math.round(height*pixelRatio);
  const ctx=canvas.getContext("2d");if(!ctx)return;
  ctx.setTransform(pixelRatio,0,0,pixelRatio,0,0);
  const colors={accent:"#2D625A",muted:"#52635D",border:"#D4DED7",band:"#EDF1EC",surface:"#FFFFFF"};
  const values=points.map(r=>r.value.valueQuantity.value);
  const band=timelineState.band;
  let low=Math.min(...values,band?band.low:Infinity),high=Math.max(...values,band?band.high:-Infinity);
  let pad=(high-low)*.12;
  if(!Number.isFinite(pad)||pad===0)pad=Math.max(Math.abs(high)*.08,0.1);
  low-=pad;high+=pad;
  if(!Number.isFinite(low)||!Number.isFinite(high)||high===low)return;
  let xMin=points[0].time,xMax=points[points.length-1].time;
  if(xMin===xMax){xMin-=86400000;xMax+=86400000;}
  ctx.font="12px system-ui, sans-serif";
  const left=Math.max(48,Math.min(100,Math.max(...[0,1,2,3,4].map(i=>ctx.measureText(timelineDisplayNumber(low+(high-low)*i/4)).width))+12));
  const right=12, top=16,bottom=height-38;
  const x=t=>left+(t-xMin)/(xMax-xMin)*(width-left-right);
  const y=v=>top+(high-v)/(high-low)*(bottom-top);
  ctx.clearRect(0,0,width,height);
  if(band){ctx.fillStyle=colors.band;ctx.fillRect(left,y(band.high),width-left-right,y(band.low)-y(band.high));}
  ctx.textAlign="right";ctx.textBaseline="middle";ctx.lineWidth=1;
  for(let i=0;i<=4;i++){
    const val=low+(high-low)*i/4,yy=y(val);
    ctx.strokeStyle=colors.border;ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(width-right,yy);ctx.stroke();
    ctx.fillStyle=colors.muted;ctx.fillText(timelineDisplayNumber(val),left-8,yy);
  }
  const geom=points.map(row=>({x:x(row.time),y:y(row.value.valueQuantity.value)}));
  timelineState.geometry=geom;
  // Draw each coded BP component independently. Never connect systolic to
  // diastolic or mix units. A dashed line and circle/square markers distinguish
  // the two series even when color is hard to perceive.
  const position=new Map(points.map((row,i)=>[row.key,i]));
  for(const line of timelineState.plotLines){
    ctx.strokeStyle=line.color;ctx.lineWidth=2;ctx.setLineDash(line.dash);ctx.beginPath();
    line.rows.forEach((row,i)=>{
      const p=geom[position.get(row.key)];
      if(!i||row.time===line.rows[i-1].time)ctx.moveTo(p.x,p.y);
      else ctx.lineTo(p.x,p.y);
    });
    ctx.stroke();ctx.setLineDash([]);
    for(const row of line.rows){
      const i=position.get(row.key),p=geom[i],radius=i===timelineState.pointIndex?5:3.5;
      ctx.beginPath();
      if(line.key==="diastolic")ctx.rect(p.x-radius,p.y-radius,radius*2,radius*2);
      else ctx.arc(p.x,p.y,radius,0,Math.PI*2);
      ctx.fillStyle=i===timelineState.pointIndex?line.color:colors.surface;ctx.fill();
      ctx.strokeStyle=line.color;ctx.lineWidth=i===timelineState.pointIndex?2.5:1.5;ctx.stroke();
    }
  }
  ctx.fillStyle=colors.muted;ctx.textAlign="center";ctx.textBaseline="top";ctx.font="11px system-ui, sans-serif";
  const labelCount=width>500?4:2;
  if(points[0].time===points[points.length-1].time){
    ctx.fillText(timelineFormatDate(points[0].rawDate),x(points[0].time),bottom+12);
  }else{
    // Use real time intervals, not equally spaced observation indices.
    for(let i=0;i<=labelCount;i++){
      const t=xMin+(xMax-xMin)*i/labelCount;
      if(i===0)ctx.textAlign="left";else if(i===labelCount)ctx.textAlign="right";else ctx.textAlign="center";
      const shortSpan=xMax-xMin<365*86400000;
      const label=new Intl.DateTimeFormat("en-CA",{month:"short",...(shortSpan?{day:"numeric"}:{year:"numeric"}),timeZone:"UTC"}).format(new Date(t));
      ctx.fillText(label,x(t),bottom+12);
    }
  }
}
