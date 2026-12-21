// Sprint 4: contextual, source-grounded explanations. The model can select
// and order approved fact IDs; only the UI joins them to local record values.
// No clinical threshold, diagnosis, predicted risk, or medication advice.
const INSIGHT_RELEASE="4.1";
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
  state.available=available;state.mode="record";state.order=defaults.slice();
  insightRender(scope);
  insightResetStatus(scope);
  insightSyncControls();
}
function insightLoadRecord(data){
  insightState.consentRevision++;
  const result=insightOverviewFacts(visitState.candidates);
  insightSetContext("overview","record-"+visitState.revision,result.items,result.defaults,!!result.items.length);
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
  ix(ui.mode).textContent=state.mode==="ai"?"Organized by local AI · verified record facts":
    state.mode==="fallback"?"Record-based explanation · AI unavailable":"Record-based explanation";
  const shown=state.order.map(id=>state.items.find(c=>c.id===id)).filter(Boolean);
  const focus=ix(scope==="overview"?"overview-ai-focus-note":"timeline-ai-focus-note");
  focus.hidden=state.mode!=="ai"||!shown.length;
  if(!focus.hidden){
    const emphasis={
      source_flag:"Ask what the source's recorded flag means in your individual context.",
      recorded_change:"Start by discussing the difference between the recorded values.",
      latest_recorded:"Start with the latest included result and its recorded date.",
      record_gap:"Start by confirming whether this information is documented elsewhere.",
      medication_review:"Start by checking whether the prescription requests reflect what you currently take.",
      reference_context:"Ask how the source reference information applies to your circumstances.",
      coverage:"Start by clarifying what the connected record does and does not show."
    };
    focus.textContent="Suggested focus: "+(emphasis[shown[0].type]||emphasis.coverage);
  }else focus.textContent="";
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
    (scope==="overview"?"No supported highlights to organize.":"No chartable readings to organize."):"";
}
function insightSyncControls(){
  for(const scope of Object.keys(INSIGHT_UI)){
    const ui=INSIGHT_UI[scope],state=insightState[scope];
    ix(ui.consent).checked=insightConsented();
    ix(ui.button).disabled=aiBusy||!insightConsented()||!state.available;
    ix(ui.button).textContent=scope==="overview"?"Organize highlights":"Organize explanation";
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
    resetAIOutput();
    for(const scope of Object.keys(INSIGHT_UI)){
      const state=insightState[scope];state.mode="record";state.order=state.defaults.slice();
      insightRender(scope);insightResetStatus(scope);
    }
  }
  updateAIButton();
}
function insightInitialize(){
  for(const scope of Object.keys(INSIGHT_UI)){
    const ui=INSIGHT_UI[scope];
    ix(ui.consent).addEventListener("change",()=>insightConsentChanged(ix(ui.consent).checked));
    ix(ui.button).addEventListener("click",()=>generateContextInsight(scope));
  }
  // All three pages share one session choice. No model loads on consent alone.
  insightSyncControls();
}
function insightMessages(scope,items){
  const choices=items.map((item,index)=>({
    id:item.id,category:insightCategory(item.category),evidence_type:INSIGHT_EVIDENCE_TYPES.has(item.type)?item.type:"coverage",
    order_hint:index+1,
    reason:INSIGHT_REASONS.has(item.reason)?item.reason:undefined,
    direction:["higher","lower","same","not_comparable"].includes(item.direction)?item.direction:undefined
  }));
  const purpose=scope==="overview"?"Select up to three useful record-review topics, preferably a mixture of measurement facts and record review.":"Choose up to three facts to explain first; prioritize the recorded measurement comparison over general context. All remaining facts remain visible.";
  return [
    {role:"system",content:purpose+" This is a synthetic patient record-review demonstration, not clinical advice. Do not infer severity, urgency, diagnosis or treatment. Return ONLY 1 to 3 distinct IDs from the supplied list, in preferred order, separated by commas. For example: "+choices.slice(0,2).map(choice=>choice.id).join(",")+". No text, JSON or explanation."},
    {role:"user",content:JSON.stringify({page:scope,available_facts:choices})}
  ];
}
function insightValidate(raw,items){
  if(typeof raw!=="string"||raw.length>2000)throw Error("Invalid insight output");
  const allowed=new Set(items.map(c=>c.id));
  const plain=aiPlainIds(raw,allowed,3);
  if(plain)return plain;
  const parsed=aiUnwrapJSON(raw),ids=parsed?.fact_ids;
  if(!parsed||Array.isArray(parsed)||Object.keys(parsed).length!==1||!Array.isArray(ids)||!ids.length||
    ids.length>3||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=="string"||!allowed.has(id)))throw Error("Unsupported fact IDs");
  return ids.slice();
}
async function generateContextInsight(scope){
  const state=insightState[scope],ui=INSIGHT_UI[scope];
  if(!ui||aiBusy||!state.available||!insightConsented())return;
  const revision=state.revision,consent=insightState.consentRevision,patient=visitState.revision;
  const items=state.items.slice(),status=ix(ui.status);
  const current=()=>revision===state.revision&&consent===insightState.consentRevision&&patient===visitState.revision&&insightConsented();
  aiBusy=true;aiJobScope=scope;aiProgressStatusId=ui.status;aiJobIsCurrent=current;
  updateAIButton();
  try{
    status.textContent="Preparing the local model…";
    const engine=await getAIEngine();
    if(!current())return;
    status.textContent="Organizing verified record facts…";
    const chosen=await aiValidatedCompletion(engine,insightMessages(scope,items),
      raw=>insightValidate(raw,items),current,status);
    if(!current()||!chosen)return;
    // Overview is a short digest. Timeline retains every numeric/coverage
    // fact, even if the model chooses to emphasize only one side or topic.
    state.order=scope==="timeline"?[...chosen,...state.defaults.filter(id=>!chosen.includes(id))]:chosen;
    state.mode="ai";insightRender(scope);
    status.textContent="The local model chose the order; the values and text remain record-based.";
  }catch(error){
    if(!current())return;
    console.warn("HealthLens local AI:",aiFailureMessage(error));
    state.mode="fallback";state.order=state.defaults.slice();insightRender(scope);
    status.textContent=aiFailureMessage(error)+" The record-based explanation remains available.";
  }finally{
    aiBusy=false;aiJobScope="";aiProgressStatusId="ai-status";aiJobIsCurrent=()=>false;updateAIButton();
  }
}
