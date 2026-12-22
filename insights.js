// Compact patient-facing descriptions. Model chooses evidence-backed topics;
// arithmetic and statements about the record are derived, not hallucinated.
const INSIGHT_RELEASE="6.0";
const insightState={consentRevision:0,overview:{revision:0,key:null,available:false,mode:"record",opened:false,catalog:[]},timeline:{revision:0,key:null,available:false,mode:"record",opened:false,catalog:[]}};
const ix=id=>document.getElementById(id);
const insightConsented=()=>!!ix("privacy-ai-consent").checked;
function insightFriendlyName(name){
  return timelineDisplayName({name:name||"Result"});
}
function insightNumber(n){return timelineDisplayNumber(n);}
function insightUnit(q){return q.system==="http://unitsofmeasure.org"&&q.code==="{score}"?"score":timelineUnitLabel(q);}
function insightQuantity(row){const q=row.value.valueQuantity;return insightNumber(q.value)+" "+insightUnit(q);}
function insightCompactComparison(comp){
  const {latest,previous,delta,flags}=comp;
  const side=latest.bpSide?latest.bpSide==="systolic"?"The upper blood pressure reading":"The lower blood pressure reading":"The latest result";
  let text;
  if(previous&&delta!==null){
    text=side+(delta===0?" was unchanged from the preceding comparable reading.":delta>0?" was higher than the preceding comparable reading.":" was lower than the preceding comparable reading.");
  }else text=side+" has no unambiguous preceding comparable reading.";
  if(flags?.length)text+=" The source flagged the latest reading as "+flags.join(" / ").toLowerCase()+".";
  return text;
}
function insightComparisonText(comp){
  // Structured prompt provenance may reference exact dates/values; rendered UI
  // uses the separate compact narrative.
  const {latest,previous,delta,flags}=comp;
  return (latest.bpSide?latest.bpSide+": ":"")+insightQuantity(latest)+" ("+timelineFormatDate(latest.rawDate)+")"+
    (previous&&delta!==null?", previously "+insightQuantity(previous)+" ("+timelineFormatDate(previous.rawDate)+").":".")+
    (flags?.length?" Source flag: "+flags.join(", ")+".":"");
}
function insightSeriesNarrative(rows,label){
  if(!rows.length)return "";
  const name=label.replace(/^Systolic$/,"Systolic (upper)").replace(/^Diastolic$/,"Diastolic (lower)");
  const pair=timelineCompare(rows),latest=rows.at(-1),flags=visitSourceFlags(latest);
  const tied=rows.some((r,i)=>i&&r.time===rows[i-1].time);
  let text;
  if(rows.length===1)text=name+" has one comparable recorded reading, so a change over time cannot be established.";
  else if(tied||!pair)text=name+" has multiple readings sharing a recorded time. A single unambiguous trend cannot be described.";
  else {
    const changes=rows.slice(1).map((r,i)=>r.value.valueQuantity.value-rows[i].value.valueQuantity.value);
    const up=changes.some(v=>v>0),down=changes.some(v=>v<0);
    if(up&&down)text=name+" varied over the recorded period, with the last reading "+(pair.delta===0?"matching":pair.delta>0?"higher than":"lower than")+" the first.";
    else if(up)text=name+" increased across the recorded readings.";
    else if(down)text=name+" decreased across the recorded readings.";
    else text=name+" stayed at the same recorded value throughout this period.";
  }
  if(flags.length&&!tied)text+=" The latest charted reading was flagged "+flags.join(" / ").toLowerCase()+" by the source.";
  return text;
}
function insightOverviewCatalog(data){
  const recent=dashboardRecentGroups(timelineState.groups);
  const keys=new Set(recent.map(g=>g.key));
  return groundRecordCatalog(data,visitState.candidates.filter(c=>keys.has(c.groupKey))).filter(x=>x.type==="measurement");
}
function insightSetContext(scope,key,catalog){
  const state=insightState[scope];
  if(state.key===key)return;
  state.revision++;state.key=key;state.catalog=catalog;state.available=catalog.length>0;state.mode="record";state.opened=false;state.topics=[];
  ix(scope+"-ai-status").textContent="";insightRender(scope);insightSyncControls();
}
function insightLoadRecord(data){
  insightState.consentRevision++;
  insightSetContext("overview","record-"+visitState.revision,insightOverviewCatalog(data));
  const partial=data.retrieval?.results?.status==="unavailable";
  ix("overview-insight-partial").hidden=!partial;
  ix("overview-insight-partial").textContent=partial?"Results are currently unavailable.":"";
  insightSetContext("timeline","none-"+visitState.revision,[]);
  insightSyncControls();
}
function insightRefreshTimeline(group,rows=[]){
  if(!group){insightSetContext("timeline","none-"+visitState.revision,[]);return;}
  const key=JSON.stringify([visitState.revision,group.key,timelineState.series,timelineState.from,timelineState.to,timelineState.points.map(r=>r.key),rows.map(r=>r.key)]);
  insightSetContext("timeline",key,groundTimelineCatalog(visitState.data,timelineState));
}
function insightRender(scope){
  const state=insightState[scope],list=ix(scope+"-insight-list");
  list.replaceChildren();ix(scope+"-insights").hidden=!state.opened;
  ix(scope+"-insight-mode").textContent=state.mode==="ai"?"Local AI · record-grounded":state.mode==="fallback"?"Record-based · AI unavailable":"From your record";
  if(!state.opened)return;
  const topics=state.topics.length?state.topics:groundOptions(scope,state.catalog).slice(0,Math.min(3,state.catalog.length));
  for(const topic of topics)list.append(timelineNode("p",topic.reason));
  if(!topics.length)list.append(timelineNode("p","No comparable recorded values are available."));
  const dated=state.catalog.flatMap(x=>[...(x.clinical?.comparisons||[]).map(c=>c.latest?.date),x.clinical?.latest?.date]).filter(Boolean).sort();
  const latest=dated.at(-1);
  // Dates are recorded context, not a clinical freshness threshold.
  if(latest)list.append(timelineNode("p","Latest date among these recorded results: "+timelineFormatDate(latest)+". It may not reflect your health today.","small muted"));
}
function insightSyncControls(){
  for(const scope of ["overview","timeline"]){
    const state=insightState[scope],button=ix(scope+"-ai-generate");
    // Consent lives in one place; no additional checkboxes or prompts.
    button.hidden=!insightConsented()||!state.available;
    button.disabled=aiBusy;
    button.textContent=state.mode==="ai"?"✦ Refresh insights":"✦ AI insights";
  }
}
function insightConsentChanged(checked){
  ix("privacy-ai-consent").checked=!!checked;
  insightState.consentRevision++;
  visitState.attemptKey=null;
  if(!checked){
    interruptRevokedAI();resetAIOutput();
    for(const scope of ["overview","timeline"]){
      const state=insightState[scope];state.mode="record";state.opened=false;state.topics=[];
      ix(scope+"-ai-status").textContent="";insightRender(scope);
    }
  }
  updateAIButton();
}
function insightInitialize(){
  ix("privacy-ai-consent").addEventListener("change",()=>insightConsentChanged(ix("privacy-ai-consent").checked));
  for(const scope of ["overview","timeline"])ix(scope+"-ai-generate").addEventListener("click",()=>generateContextInsight(scope));
  insightSyncControls();
}
async function generateContextInsight(scope){
  const state=insightState[scope];
  if(!state?.available||aiBusy||!insightConsented())return;
  const revision=state.revision,consent=insightState.consentRevision,patient=visitState.revision;
  const options=groundOptions(scope,state.catalog);
  if(!options.length)return;
  const status=ix(scope+"-ai-status"),current=()=>!sessionEnding&&revision===state.revision&&consent===insightState.consentRevision&&patient===visitState.revision&&insightConsented();
  state.opened=true;state.mode="record";state.topics=[];insightRender(scope);
  aiBusy=true;aiJobScope=scope;aiProgressStatusId=scope+"-ai-status";aiJobIsCurrent=current;updateAIButton();
  try{
    const messages=groundChoiceMessages(scope,state.catalog,options,visitState.data);
    status.textContent="Preparing local AI…";
    const engine=await getAIEngine();if(!current())return;
    status.textContent="Reviewing your results…";
    const topics=await aiValidatedCompletion(engine,messages,raw=>groundReadChoices(raw,options,3),current,status,32);
    if(!current()||!topics)return;
    // Both BP components are retained if present; AI may choose emphasis/order,
    // but the selected chart's other series is never silently omitted.
    const selectedIds=new Set(topics.flatMap(t=>t.ids));
    state.topics=scope==="timeline"?[...topics,...state.catalog.filter(item=>!selectedIds.has(item.id)).map(item=>options.find(o=>o.ids.length===1&&o.ids[0]===item.id)).filter(Boolean)]:topics;
    state.mode="ai";insightRender(scope);status.textContent="";
  }catch(error){
    if(!current())return;
    console.warn("HealthLens local AI:",aiFailureMessage(error));state.mode="fallback";insightRender(scope);
    status.textContent="AI couldn't finish. Here's an explanation based on your record instead.";
  }finally{
    aiBusy=false;aiJobScope="";aiProgressStatusId="ai-status";aiJobIsCurrent=()=>false;updateAIButton();visitMaybeGenerate();
  }
}
