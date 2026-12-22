const DASHBOARD_RELEASE="6.0";
const VIEW_NAMES={overview:"Overview",timeline:"Health Timeline",visit:"Visit Preparation",privacy:"Privacy & Data"};
function initializeWorkspace(){
  initializeTimeline();
  document.querySelector(".skip-link").addEventListener("click",event=>{
    event.preventDefault();
    const target=document.getElementById(!document.getElementById("auth-gate").hidden?"auth-gate":document.getElementById("record").hidden?"main-content":"workspace-content");
    target.focus();target.scrollIntoView({block:"start"});
  });
  window.addEventListener("hashchange",()=>{if(!document.getElementById("record").hidden)openCurrentView(true);});
  document.querySelectorAll("[data-view-link]").forEach(link=>link.addEventListener("click",event=>{
    if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    event.preventDefault();navigateView(link.dataset.viewLink,true);
  }));
  document.getElementById("privacy-signout").addEventListener("click",()=>document.getElementById("sign-out").click());
}
function navigateView(view,focus=false){
  if(location.hash!=="#"+view)history.pushState(null,"","#"+view);
  openCurrentView(focus);
}
function openCurrentView(focus=false){
  const hash=location.hash.slice(1),view=Object.hasOwn(VIEW_NAMES,hash)?hash:"overview";
  document.querySelectorAll("[data-view]").forEach(section=>{section.hidden=section.dataset.view!==view;});
  document.querySelectorAll(".workspace-nav [data-view-link]").forEach(link=>{
    if(link.dataset.viewLink===view)link.setAttribute("aria-current","page");else link.removeAttribute("aria-current");
  });
  document.getElementById("breadcrumb").textContent=VIEW_NAMES[view];
  document.querySelector(".skip-link").href="#workspace-content";
  document.title=VIEW_NAMES[view]+" | HealthLens";
  if(view==="timeline")timelineOnView();
  if(view==="visit")visitMaybeGenerate();
  if(focus){document.getElementById("workspace-content").focus({preventScroll:true});window.scrollTo({top:0,behavior:"auto"});}
}
function formatMeasurementDate(item){return timelineFormatDate(observationDate(item));}
function recentResultValue(item){
  // Preserve exact component association for a paired BP panel.
  if(Array.isArray(item.component)&&item.component.length){
    const loinc=(c,code)=>(c?.coding||[]).some(x=>x.system==="http://loinc.org"&&x.code===code);
    const a=item.component.find(c=>loinc(c.code,"8480-6"))?.valueQuantity,b=item.component.find(c=>loinc(c.code,"8462-4"))?.valueQuantity;
    if(item.component.length===2&&a&&b&&!a.comparator&&!b.comparator&&Number.isFinite(a.value)&&Number.isFinite(b.value)&&a.system==="http://unitsofmeasure.org"&&a.code==="mm[Hg]"&&b.system===a.system&&b.code===a.code)return timelineDisplayNumber(a.value)+" / "+timelineDisplayNumber(b.value)+" mmHg";
    return item.component.map(c=>(codeText(c.code)||"Component")+": "+observationValue(c)).join(" / ");
  }
  return observationValue(item);
}
function dashboardHistory(group){
  // Draw only a series including its latest uniquely dated, finalized value.
  // Mixed units and ambiguous timestamps must never be silently connected.
  const sides=group.isBloodPressure?["systolic","diastolic"]:[null],lines=[];
  for(const side of sides){
    const all=group.rows.filter(r=>!side||r.bpSide===side);
    const latest=timelineUniqueLatest(all);
    if(!latest||!timelineEligible(latest))continue;
    const unit=timelineUnitKey(latest.value.valueQuantity);
    const rows=all.filter(r=>timelineEligible(r)&&timelineUnitKey(r.value.valueQuantity)===unit).sort((a,b)=>a.time-b.time);
    if(rows.length<2||rows.some((r,i)=>i&&r.time===rows[i-1].time))continue;
    lines.push({side,unit,rows});
  }
  // Do not put different coded units on the same mini chart.
  if(lines.length>1&&lines.some(l=>l.unit!==lines[0].unit))return [];
  return lines;
}
function drawMiniTrend(canvas,lines){
  if(!canvas.getContext)return;
  const ctx=canvas.getContext("2d");if(!ctx)return;
  const w=canvas.width=240,h=canvas.height=84;
  const rows=lines.flatMap(l=>l.rows),values=rows.map(r=>r.value.valueQuantity.value);
  const start=Math.min(...rows.map(r=>r.time)),end=Math.max(...rows.map(r=>r.time)),min=Math.min(...values),max=Math.max(...values);
  if(start===end)return;
  const x=t=>8+(t-start)/(end-start)*(w-16),y=v=>max===min?h/2:9+(max-v)/(max-min)*(h-18);
  ctx.clearRect(0,0,w,h);ctx.strokeStyle="#E5E9E3";ctx.lineWidth=1;
  ctx.beginPath();ctx.moveTo(0,h/2);ctx.lineTo(w,h/2);ctx.stroke();
  for(const line of lines){
    const color=line.side==="diastolic"?"#A34F3C":"#2D625A";
    ctx.strokeStyle=color;ctx.lineWidth=3;ctx.setLineDash(line.side==="diastolic"?[7,5]:[]);ctx.beginPath();
    line.rows.forEach((r,i)=>{const a=x(r.time),b=y(r.value.valueQuantity.value);if(i)ctx.lineTo(a,b);else ctx.moveTo(a,b);});
    ctx.stroke();ctx.setLineDash([]);const last=line.rows.at(-1);
    ctx.fillStyle=color;ctx.beginPath();ctx.arc(x(last.time),y(last.value.valueQuantity.value),4,0,Math.PI*2);ctx.fill();
  }
}
function dashboardRecentGroups(groups){
  const dated=groups.map(group=>({group,time:Math.max(-Infinity,...group.rows.filter(r=>!TIMELINE_EXCLUDED_STATUSES.has(r.status)).map(r=>r.time??-Infinity))})).filter(x=>Number.isFinite(x.time));
  // At equal dates, favor a variety of categories rather than a wall of one panel.
  const sorted=dated.sort((a,b)=>b.time-a.time||a.group.displayName.localeCompare(b.group.displayName));
  const selected=[],seen=new Set();
  for(const item of sorted){
    if(selected.length>=6)break;
    // Never show a much older reading ahead of a newer one merely for variety.
    if(item.time!==sorted[0]?.time||seen.has(item.group.topic))continue;
    selected.push(item);seen.add(item.group.topic);
  }
  for(const item of sorted){if(selected.length>=6)break;if(!selected.includes(item))selected.push(item);}
  return selected.sort((a,b)=>b.time-a.time).map(x=>x.group);
}
function renderDashboard(data){
  const name=formatName(data.patient);
  document.getElementById("sidebar-name").textContent=name;
  document.getElementById("patient-initials").textContent=name.split(/\s+/).filter(Boolean).slice(0,2).map(s=>s[0]).join("").toUpperCase();
  document.getElementById("connection-status").textContent=hasUnavailableSections(data)?"Some records unavailable":"Demo record connected";
  loadTimeline(data);renderRecentResults(timelineState.groups,data);
}
function renderRecentResults(groups,data){
  const container=document.getElementById("recent-results");container.replaceChildren();
  const recent=dashboardRecentGroups(groups);
  for(const group of recent){
    const preview=timelinePreview(group),lines=dashboardHistory(group),row=timelineNode("button",null,"recent-result-row");row.type="button";
    const label=timelineNode("div",null,"recent-result-name");
    label.append(timelineNode("strong",group.displayName),timelineNode("span",timelineTopicLabel(group.topic),"small muted"));
    const value=timelineNode("div",null,"recent-result-value");
    value.append(timelineNode("strong",preview.value),timelineNode("span",preview.date||"Open for recorded readings","small muted"));
    const latestRows=group.isBloodPressure?["systolic","diastolic"].map(side=>timelineUniqueLatest(group.rows.filter(r=>r.bpSide===side))).filter(Boolean):[timelineUniqueLatest(group.rows)].filter(Boolean);
    const flags=[...new Set(latestRows.flatMap(visitSourceFlags))];
    if(flags.length)value.append(timelineNode("span","Recorded flag: "+flags.join(" / "),"small record-flag"));
    const trend=timelineNode("div",null,"recent-result-trend");
    if(lines.length){
      const canvas=timelineNode("canvas");canvas.setAttribute("aria-hidden","true");
      const counts=lines.map(l=>l.rows.length),count=Math.max(...counts);
      trend.append(canvas,timelineNode("span",group.isBloodPressure&&lines.length===2?"Both readings over time":count+" readings over time","small muted"));
      drawMiniTrend(canvas,lines);
    }else trend.append(timelineNode("span","View details","small muted"));
    row.append(label,value,trend,timelineNode("span","›","recent-arrow"));
    row.setAttribute("aria-label",group.displayName+", "+preview.value+", "+preview.date+". Open history");
    row.addEventListener("click",()=>{navigateView("timeline",true);timelineOpenMeasurement(group,false);document.getElementById("timeline-measurement-name").focus();});
    container.append(row);
  }
  const empty=document.getElementById("recent-empty");empty.hidden=!!recent.length;
  empty.textContent=data.retrieval.results.status==="unavailable"?"Results couldn't be retrieved.":"No dated results in the connected record.";
}
function updateConsentDisplay(){
  const checked=insightConsented();
  document.getElementById("privacy-ai-state").textContent=checked?"Enabled for this session.":"Off. You can still use HealthLens without AI.";
}
