// Sprint 4.2: source-grounded explanations and clinical discussion synthesis.
// The model reads selected clinical fields; the UI renders validated evidence.
// No clinical threshold, diagnosis, predicted risk, or medication advice.
const INSIGHT_RELEASE="5.0";
const insightState={
  consentRevision:0,
  overview:{revision:0,key:null,items:[],defaults:[],available:false,mode:"record",order:[]},
  timeline:{revision:0,key:null,items:[],defaults:[],available:false,mode:"record",order:[]}
};
const INSIGHT_UI={
  overview:{consent:"overview-ai-consent",button:"overview-ai-generate",list:"overview-insight-list",status:"overview-ai-status",mode:"overview-insight-mode",details:"overview-insights"},
  timeline:{consent:"timeline-ai-consent",button:"timeline-ai-generate",list:"timeline-insight-list",status:"timeline-ai-status",mode:"timeline-insight-mode",details:"timeline-ai-options"}
};
const ix=id=>document.getElementById(id);
const inode=(tag,text,className)=>timelineNode(tag,text,className);
const insightConsented=()=>ix("ai-synthetic").checked;
const INSIGHT_REASONS=new Set(["allergy_records_missing","medication_records_missing","condition_records_missing","immunization_records_missing","condition_reconciliation","condition_status_missing","medication_reconciliation","medication_directions_missing","measurement_dates_missing","observation_values_missing","medication_review","record_review"]);
const INSIGHT_EVIDENCE_TYPES=new Set(["source_flag","recorded_change","latest_recorded","record_gap","medication_review","reference_context","coverage"]);
function insightCategory(value){
  return HEALTH_TOPICS.some(([key])=>key===value)?value:
    ["accuracy","medications","results","record"].includes(value)?value:"record";
}
function insightReviewReason(source){
  // Fixed labels from analyzeRecord only. Unknown text never enters a prompt.
  const allowed={
    "No allergy records returned":"allergy_records_missing",
    "No medication requests returned":"medication_records_missing",
    "No condition records returned":"condition_records_missing",
    "No immunization records returned":"immunization_records_missing",
    "Repeated condition entries":"condition_reconciliation",
    "Condition status not recorded":"condition_status_missing",
    "Multiple active requests for the same medication":"medication_reconciliation",
    "Directions not returned for active prescriptions":"medication_directions_missing",
    "Measurement dates not returned":"measurement_dates_missing",
    "Observation values not returned":"observation_values_missing",
    "Medication requests":"medication_review"
  };
  return Object.prototype.hasOwnProperty.call(allowed,source)?allowed[source]:"record_review";
}
function insightOverviewFacts(candidates){
  const shortlist=selectPromptCandidates(candidates,"general");
  const items=shortlist.map((c,i)=>{
    const type=c.topic==="results"?
      (c.kind==="Recorded result flag"?"source_flag":c.kind==="Recorded change"?"recorded_change":"latest_recorded"):
      c.kind==="Medication review"?"medication_review":"record_gap";
    // Both sides of BP remain separate in a single measurement fact.
    const text=c.comparisons?.length?
      c.comparisons.map(comp=>insightComparisonText(comp)).join(" "):
      c.evidence;
    return {id:"o"+(i+1),candidateId:c.id,title:insightFriendlyName(c.source),text,category:insightCategory(c.category||c.topic),
      type,reason:c.topic==="results"?"":insightReviewReason(c.source),rank:i};
  });
  const initial=new Set(visitDefaultIds(candidates));
  const defaults=items.filter(item=>initial.has(item.candidateId)).slice(0,3);
  for(const item of items){if(defaults.length>=Math.min(3,items.length))break;if(!defaults.includes(item))defaults.push(item);}
  return {items,defaults:defaults.map(c=>c.id)};
}
function insightFriendlyName(name){
  return /^Pain severity - 0-10 verbal numeric rating/i.test(name)?"Pain severity (0–10)":name;
}
function insightNumber(value){
  const n=Number(value);
  if(n!==0&&Math.abs(n)<0.01)return n.toPrecision(2);
  return n.toLocaleString("en-CA",{maximumFractionDigits:2,useGrouping:false});
}
function insightUnit(q){
  return q.system==="http://unitsofmeasure.org"&&q.code==="{score}"?"score":timelineUnitLabel(q);
}
function insightQuantity(row){
  const q=row.value.valueQuantity;
  return insightNumber(q.value)+" "+insightUnit(q);
}
function insightDeltaText(delta,row){
  const q=row.value.valueQuantity;
  const unit=q.system==="http://unitsofmeasure.org"&&q.code==="%"?"percentage points":
    q.system==="http://unitsofmeasure.org"&&q.code==="{score}"?"points":insightUnit(q);
  return (Math.abs(delta)<0.01?"less than 0.01":insightNumber(Math.abs(delta)))+" "+unit;
}
function insightComparisonText(comp){
  const {latest,previous,delta,flags}=comp;
  const side=latest.bpSide?(latest.bpSide==="systolic"?"Systolic: ":"Diastolic: "):"";
  let text=side+insightQuantity(latest)+" ("+timelineFormatDate(latest.rawDate)+").";
  if(previous&&delta!==null){
    text=side+insightQuantity(latest)+" ("+timelineFormatDate(latest.rawDate)+"), previously "+
      insightQuantity(previous)+" ("+timelineFormatDate(previous.rawDate)+").";
    text+=delta===0?" The two readings have the same value.":" "+insightDeltaText(delta,latest)+(delta>0?" higher.":" lower.");
  }
  if(flags?.length)text+=" The source recorded a flag: "+flags.join(", ")+".";
  return text;
}
function insightTimelineFacts(group,rows,points,lines,band){
  if(!group)return {items:[],defaults:[],available:false};
  const items=[],category=insightCategory(group.topic);
  const add=(title,text,type,metadata={})=>items.push({id:"t"+(items.length+1),title,text,type,category,rank:items.length,...metadata});
  // Use only the exact currently charted series. Separate BP sides and units.
  for(const line of lines){
    if(!line.rows.length)continue;
    const data=line.rows,latest=data[data.length-1];
    const tied=data.length>1&&data[data.length-2].time===latest.time;
    const name=group.isBloodPressure?line.label:insightFriendlyName(group.displayName);
    if(tied){
      add(name,"More than one charted reading shares the latest time. Review the individual entries in the history; an unambiguous latest value cannot be selected.","coverage");
      continue;
    }
    const pair=timelineCompare(data),flags=visitSourceFlags(latest);
    const comp={latest,previous:pair?.first||null,delta:pair?.delta??null,flags};
    let statement=insightComparisonText(comp);
    if(pair)statement+=" This compares the first and last charted readings in the selected dates, not a continuous trend.";
    else if(data.length===1)statement+=" Only one comparable charted reading is available in this selection.";
    else statement+=" There is no unambiguous first-to-last comparison in these dates.";
    add(name,statement,flags.length?"source_flag":pair?"recorded_change":"latest_recorded",
      {direction:pair?(pair.delta===0?"same":pair.delta>0?"higher":"lower"):"not_comparable"});
  }
  if(group.isBloodPressure&&lines.length<2){
    add("Separate readings","One or both blood pressure components have no chartable readings in the selected dates and unit. The history retains the source entries.","coverage");
  }
  if(!points.length){
    add("No chartable values","No finalized, fully dated numeric readings with compatible coded units can be charted in this selection. The history contains the matching source entries.","coverage");
  }else if(band){
    add("Reference information","The source returned the same reference interval for all charted readings: "+insightNumber(band.low)+"–"+insightNumber(band.high)+" "+band.unit+". It is shown on the chart. The interval is not an individualized target.","reference_context");
  }else if(rows.some(r=>r.value.referenceRange?.length)){
    add("Reference information","Reference information is available for some entries, but a shared chart interval is not supported. Read the source references for each result in the history.","reference_context");
  }else{
    add("Reference information","No reference interval was returned for these entries. HealthLens does not infer one.","reference_context");
  }
  if(points.length&&rows.length>points.length){
    add("Other recorded entries",(rows.length-points.length)+" matching entries are shown only in the history because of their date, status, value or unit. They do not contribute to this comparison.","coverage");
  }
  return {items,defaults:items.map(c=>c.id),available:points.length>0};
}
function insightSetContext(scope,key,items,defaults,available){
  const state=insightState[scope];
  if(state.key===key)return;
  state.revision++;state.key=key;state.items=items;state.defaults=defaults;
  state.available=available;state.mode="record";state.order=defaults.slice();state.synthesis=[];
  insightRender(scope);
  insightResetStatus(scope);
  insightSyncControls();
}
function insightLoadRecord(data){
  insightState.consentRevision++;
  groundClearPreview();
  const result=insightOverviewFacts(visitState.candidates);
  insightSetContext("overview","record-"+visitState.revision,result.items,result.defaults,!!groundRecordCatalog(data,visitState.candidates).length);
  ix("overview-insights").open=false;
  const partial=hasUnavailableSections(data);
  ix("overview-insight-partial").hidden=!partial;
  ix("overview-insight-partial").textContent=partial?"Some record sections could not be retrieved. Highlights cover only the information returned.":"";
  insightSetContext("timeline","none-"+visitState.revision,[],[],false);
  ix("timeline-understand").open=false;
  insightSyncControls();
}
function insightRefreshTimeline(group,rows=[]){
  if(!group){
    insightSetContext("timeline","none-"+visitState.revision,[],[],false);return;
  }
  const key=JSON.stringify([visitState.revision,group.key,timelineState.series,timelineState.from,timelineState.to,
    timelineState.points.map(r=>r.key),rows.map(r=>r.key)]);
  if(insightState.timeline.key===key)return;
  const result=insightTimelineFacts(group,rows,timelineState.points,timelineState.plotLines,timelineState.band);
  insightSetContext("timeline",key,result.items,result.defaults,result.available);
  // A changed selection receives fresh record-based facts; the disclosure
  // can stay open while the patient adjusts dates.
}
function insightRender(scope){
  const state=insightState[scope],ui=INSIGHT_UI[scope],list=ix(ui.list);
  list.replaceChildren();
  if(scope==="overview")ix("overview-insight-count").textContent=state.order.length?state.order.length+" highlights":"";
  ix(ui.mode).textContent=state.mode==="ai"?"Local AI · evidence-linked discussion":state.mode==="fallback"?"Record-based explanation · AI unavailable":"Record-based explanation";
  const shown=state.order.map(id=>state.items.find(c=>c.id===id)).filter(Boolean);
  const focus=ix(scope==="overview"?"overview-ai-focus-note":"timeline-ai-focus-note");
  focus.hidden=state.mode!=="ai";
  focus.textContent=state.mode==="ai"?"The local model chose these topics from the clinical facts. Review the source entries and questions; no clinical relationship or urgency is established.":"";
  if(state.mode==="ai"&&state.synthesis?.length){
    if(scope==="overview")ix("overview-insight-count").textContent=state.synthesis.length+" discussion topics";
    for(const topic of state.synthesis){
      const li=inode("li",null,"ai-synthesis-item");
      li.append(inode("strong",topic.label,"insight-fact-title"),inode("p",topic.explanation,"insight-fact-text"));
      const facts=inode("ul",null,"ai-source-facts");
      for(const source of topic.sources)facts.append(inode("li",source.text));
      li.append(facts,inode("p",topic.question,"ai-discussion-question"));
      list.append(li);
    }
    if(scope==="overview")return;
    // Timeline keeps every original comparison and reference fact available.
    const container=inode("li");
    const details=inode("details",null,"ai-all-facts");
    details.append(inode("summary","All recorded comparisons and reference details"));
    const all=inode("ul",null,"insight-facts");
    for(const item of shown){
      const li=inode("li");
      li.append(inode("strong",item.title,"insight-fact-title"),inode("p",item.text,"insight-fact-text"));all.append(li);
    }
    details.append(all);container.append(details);list.append(container);return;
  }
  if(!shown.length){
    list.append(inode("li",scope==="overview"?"No supported highlights were generated from the returned record.":"Choose a measurement to see its explanation.","small muted"));return;
  }
  for(const item of shown){
    const li=inode("li");
    li.append(inode("strong",item.title,"insight-fact-title"),inode("p",item.text,"insight-fact-text"));
    list.append(li);
  }
}
function insightResetStatus(scope){
  const state=insightState[scope];
  const status=ix(INSIGHT_UI[scope].status);
  status.textContent=!state.available?
    (scope==="overview"?"No supported clinical facts to explain.":"No chartable readings to explain."):"";
}
function insightSyncControls(){
  ix("privacy-ai-consent").checked=insightConsented();
  for(const scope of Object.keys(INSIGHT_UI)){
    const ui=INSIGHT_UI[scope],state=insightState[scope];
    ix(ui.consent).checked=insightConsented();
    ix(ui.button).disabled=aiBusy||!insightConsented()||!state.available;
    ix(ui.button).textContent=scope==="overview"?"Explain my record":"Explain these results";
    const status=ix(ui.status);
    if(aiBusy&&aiJobScope!==scope&&state.available&&!status.textContent){
      status.textContent="Local AI is working on another page.";state.waiting=true;
    }else if(!aiBusy&&state.waiting){
      if(status.textContent==="Local AI is working on another page.")status.textContent="";
      state.waiting=false;
    }
  }
}
function insightConsentChanged(checked){
  ix("ai-synthetic").checked=!!checked;
  insightState.consentRevision++;
  if(!checked){
    interruptRevokedAI();
    resetAIOutput();groundClearPreview();
    for(const scope of Object.keys(INSIGHT_UI)){
      const state=insightState[scope];state.mode="record";state.order=state.defaults.slice();state.synthesis=[];
      insightRender(scope);insightResetStatus(scope);
    }
  }
  updateAIButton();
}
function insightInitialize(){
  ix("privacy-ai-consent").addEventListener("change",()=>insightConsentChanged(ix("privacy-ai-consent").checked));
  for(const scope of Object.keys(INSIGHT_UI)){
    const ui=INSIGHT_UI[scope];
    ix(ui.consent).addEventListener("change",()=>insightConsentChanged(ix(ui.consent).checked));
    ix(ui.button).addEventListener("click",()=>generateContextInsight(scope));
  }
  // All three pages share one session choice. No model loads on consent alone.
  insightSyncControls();
}
function insightMessages(scope,catalog,data=visitState.data){
  return groundMessages(scope,catalog,data);
}
function insightValidate(raw,catalog){return groundReadDirectives(raw,catalog);}
async function generateContextInsight(scope){
  const state=insightState[scope],ui=INSIGHT_UI[scope];
  if(!ui||aiBusy||!state.available||!insightConsented())return;
  const revision=state.revision,consent=insightState.consentRevision,patient=visitState.revision;
  const catalog=scope==="overview"?groundRecordCatalog(visitState.data,visitState.candidates):groundTimelineCatalog(visitState.data,timelineState);
  const status=ix(ui.status);
  const current=()=>revision===state.revision&&consent===insightState.consentRevision&&patient===visitState.revision&&insightConsented();
  aiBusy=true;aiJobScope=scope;aiProgressStatusId=ui.status;aiJobIsCurrent=current;
  updateAIButton();
  try{
    if(!catalog.length)throw aiFailure("INVALID_OUTPUT");
    const messages=insightMessages(scope,catalog);
    groundSetPreview(scope,messages);
    status.textContent="Preparing the local model…";
    const engine=await getAIEngine();
    if(!current())return;
    status.textContent="Connecting recorded clinical facts…";
    const topics=await aiValidatedCompletion(engine,messages,
      raw=>insightValidate(raw,catalog),current,status,120);
    if(!current()||!topics)return;
    state.synthesis=topics;state.mode="ai";insightRender(scope);
    status.textContent="Local AI selected evidence-linked discussion topics. Values and source details come from your record.";
  }catch(error){
    if(!current())return;
    console.warn("HealthLens local AI:",aiFailureMessage(error));
    state.mode="fallback";state.order=state.defaults.slice();state.synthesis=[];insightRender(scope);
    status.textContent=aiFailureMessage(error)+" The record-based explanation remains available.";
  }finally{
    aiBusy=false;aiJobScope="";aiProgressStatusId="ai-status";aiJobIsCurrent=()=>false;updateAIButton();
  }
}
