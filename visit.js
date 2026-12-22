const VISIT_RELEASE="6.0";
// Sprint 3 — evidence-first visit preparation. All state is in this page session.
// No data requests, medical thresholds, diagnosis, risk scores or treatment advice.
const VISIT_DEFAULT_OPENING="I would like to review my record and clarify my questions during my visit.";
const visitState={data:null,candidates:[],entries:[],revision:0,focus:"general",focusRevision:0,attemptKey:null,mode:"record"};
const vv=id=>document.getElementById(id);
const vn=(tag,text,className)=>timelineNode(tag,text,className);
const VISIT_FLAGS={H:"High",L:"Low",HH:"Critical high",LL:"Critical low",A:"Abnormal",AA:"Critical abnormal"};
function visitSourceFlags(row){
  // Trust only the source's coded interpretation, never calculate a clinical flag.
  const flags=new Set();
  for(const concept of Array.isArray(row.value.interpretation)?row.value.interpretation:[]){
    for(const code of Array.isArray(concept.coding)?concept.coding:[]){
      if(code.system==="http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation"&&Object.prototype.hasOwnProperty.call(VISIT_FLAGS,code.code))flags.add(VISIT_FLAGS[code.code]);
    }
  }
  return [...flags];
}
function visitComparison(rows){
  const eligible=rows.filter(timelineEligible).sort((a,b)=>b.time-a.time||a.key.localeCompare(b.key));
  if(!eligible.length||eligible[1]?.time===eligible[0].time)return null;
  const latest=eligible[0],unit=timelineUnitKey(latest.value.valueQuantity);
  const previous=eligible[1];
  // Never compare across units or duplicate timestamps, or skip a newer
  // differently coded unit to manufacture a change.
  const comparable=previous&&previous.time<latest.time&&eligible[2]?.time!==previous.time&&
    timelineUnitKey(previous.value.valueQuantity)===unit;
  const delta=comparable?latest.value.valueQuantity.value-previous.value.valueQuantity.value:null;
  return {latest,previous:comparable?previous:null,delta:Number.isFinite(delta)?delta:null,flags:visitSourceFlags(latest)};
}
function visitReadable(row){
  const q=row.value.valueQuantity;
  return timelineDisplayNumber(q.value)+" "+timelineUnitLabel(q);
}
function visitComparisonEvidence(item){
  const {latest,previous,flags,delta}=item;
  const prefix=latest.bpSide?(latest.bpSide==="systolic"?"Systolic: ":"Diastolic: "):"";
  const base=prefix+(previous?visitReadable(previous)+" ("+timelineFormatDate(previous.rawDate)+") → ":"")+visitReadable(latest)+" ("+timelineFormatDate(latest.rawDate)+")";
  return base+(previous&&delta!==null?" · change "+(delta>0?"+":"")+timelineDisplayNumber(delta)+" "+timelineUnitLabel(latest.value.valueQuantity):"")+
    (flags.length?" · source flag: "+flags.join(", "):"");
}
function visitBuildCandidates(data,groups){
  const review=analyzeRecord(data), pool=[];
  for(const question of review.questions){
    const f=review.findings.find(x=>x.question===question);
    const topic=/medication|prescription|directions/i.test(f?.title||question)?"medications":"accuracy";
    pool.push({kind:f?"Record review":"Medication review",topic,source:f?.title||"Medication requests",question,
      evidence:f?.description||"Medication requests were retrieved; they do not establish which medications you actually take.",
      rank:f&&topic==="medications"?1:4,groupKey:null,comparisons:[]});
  }
  if(data.retrieval?.results?.status==="retrieved"){
    for(const g of groups){
      const sets=g.isBloodPressure?["systolic","diastolic"].map(side=>g.rows.filter(r=>r.bpSide===side)):[g.rows];
      const comparisons=sets.map(visitComparison).filter(Boolean);
      if(!comparisons.length)continue;
      const flagged=comparisons.some(c=>c.flags.length),changed=comparisons.some(c=>c.previous&&c.delta!==null&&c.delta!==0);
      const name=g.displayName;
      const source=flagged?"Recorded result flag":changed?"Recorded change":"Latest recorded result";
      pool.push({kind:source,topic:"results",source:name,category:g.topic,groupKey:g.key,comparisons,
        date:Math.max(...comparisons.map(c=>c.latest.time)),
        evidence:comparisons.map(visitComparisonEvidence).join("; ")+". "+(flagged?"Flag supplied by the source record; not a new assessment of severity. ":"")+"These are finalized dated readings in the returned record, not necessarily current.",
        question:flagged?"Can we discuss the recorded flag on my "+name+" result and what it means in context?":
          changed?"Can we review the recorded change in my "+name+" results?":"Can we review my latest recorded "+name+" result?",
        rank:flagged?0:changed?2:3});
    }
  }
  // Rank by type of record evidence, then recorded date, not magnitude across
  // different tests. No clinical urgency or importance comparison is implied.
  pool.sort((a,b)=>a.rank-b.rank||(b.date??-Infinity)-(a.date??-Infinity)||a.source.localeCompare(b.source));
  return pool.map((x,i)=>({...x,id:"v"+(i+1)}));
}
function visitDefaultIds(candidates){
  const results=candidates.filter(c=>c.topic==="results"),review=candidates.filter(c=>c.topic!=="results");
  // Avoid filling the initial agenda with one lab panel or one kind of gap.
  const resultsChosen=[];
  for(const c of results){if(resultsChosen.length>=2)break;if(!resultsChosen.some(x=>x.category===c.category))resultsChosen.push(c);}
  for(const c of results){if(resultsChosen.length>=2)break;if(!resultsChosen.includes(c))resultsChosen.push(c);}
  const chosen=[...resultsChosen,...review.slice(0,2)];
  for(const c of candidates){if(chosen.length>=4)break;if(!chosen.includes(c))chosen.push(c);}
  return candidates.filter(c=>chosen.includes(c)).map(c=>c.id);
}

// A visit specialty is optional context, never inferred from a diagnosis.
// No patient-local question editing, selection, print or duplicate share plan.
function visitInitialize(){
  vv("visit-copy-agenda").addEventListener("click",visitCopyAgenda);
  vv("generate-ai-plan").addEventListener("click",generateAIVisitPlan);
  vv("ai-focus").addEventListener("change",()=>{
    visitState.focus=vv("ai-focus").value;visitState.focusRevision++;visitState.attemptKey=null;
    interruptRevokedAI();visitRenderDefaults();visitMaybeGenerate();
  });
}
function visitLoad(data){
  visitState.revision++;visitState.focusRevision++;
  visitState.data=data;visitState.candidates=visitBuildCandidates(data,timelineState.groups);
  visitState.focus="general";visitState.attemptKey=null;vv("ai-focus").value="general";
  // Consent is per fictional patient; never carry over on reconnect.
  vv("privacy-ai-consent").checked=false;
  aiCandidates=visitState.candidates;displayedAIPlan=null;
  visitRenderDefaults();updateAIButton();
}
const VISIT_FOCUS_NAMES={general:"general checkup",cardiovascular:"cardiology", "blood-sugar":"endocrinology",kidney:"kidney specialist",other:"unspecified specialty"};
function visitFocusCandidates(candidates,focus){
  const chosen=[],seen=new Set(),offer=c=>{if(c&&!seen.has(c.id)&&chosen.length<4){chosen.push(c);seen.add(c.id);}};
  if(["cardiovascular","blood-sugar","kidney"].includes(focus))candidates.filter(c=>c.category===focus).slice(0,2).forEach(offer);
  const defaults=new Set(visitDefaultIds(candidates));
  candidates.filter(c=>defaults.has(c.id)).forEach(offer);
  return chosen;
}
function visitPlainQuestion(c){
  if(c.topic==="results"){
    const name=insightFriendlyName(c.source);
    const changed=c.comparisons.some(x=>x.previous&&x.delta!==null&&x.delta!==0),flagged=c.comparisons.some(x=>x.flags.length);
    return flagged?"Can we review the flagged "+name+" result in the context of my health history?":changed?"Can we discuss how my "+name.toLowerCase()+" readings have changed?":"Can we review my most recent "+name.toLowerCase()+" result?";
  }
  const replacements={
    "No allergy records returned":"Can we check that my allergy information is up to date?",
    "Repeated condition entries":"Can we confirm which conditions are still current in my record?",
    "Directions not returned for active prescriptions":"Can we confirm the directions for my recorded prescriptions?",
    "Medication requests":"Can we review whether my medication list is up to date?",
    "No medication requests returned":"Can we confirm which medications I currently use?",
    "Condition status not recorded":"Can we confirm which recorded conditions are still active?"
  };
  return replacements[c.source]||c.question;
}
function visitPlainReason(c){
  if(c.comparisons?.length){
    return c.comparisons.map(comp=>insightCompactComparison(comp)).join(" ");
  }
  const replacements={
    "No allergy records returned":"No allergy information was returned. That does not mean you have no allergies.",
    "Repeated condition entries":"Some conditions appear more than once; they may be separate episodes.",
    "Directions not returned for active prescriptions":"Some prescription directions were not returned in your record.",
    "Medication requests":"A prescription request may not reflect what you use today.",
    "No medication requests returned":"No prescription requests were returned in this record.",
    "Condition status not recorded":"Some conditions have no recorded status."
  };
  return replacements[c.source]||c.evidence;
}
function visitRenderDefaults(){
  displayedAIPlan=null;
  visitState.mode="record";
  visitState.entries=visitFocusCandidates(visitState.candidates,visitState.focus).map(c=>({question:visitPlainQuestion(c),reason:visitPlainReason(c)}));
  visitRender();vv("ai-status").textContent="";
}
function visitRender(){
  const list=vv("visit-agenda");list.replaceChildren();
  for(const entry of visitState.entries){
    const li=vn("li",null,"visit-agenda-item"),body=vn("div",null,"visit-question-body");
    body.append(vn("p",entry.question,"visit-question-text"),vn("p",entry.reason,"visit-question-reason"));
    li.append(body);list.append(li);
  }
  vv("visit-agenda-empty").hidden=!!visitState.entries.length;
  vv("visit-copy-agenda").disabled=!visitState.entries.length;
  vv("visit-question-mode").textContent=visitState.mode==="ai"?"Local AI · grounded in your record":visitState.mode==="fallback"?"Record-based questions · AI unavailable":"Based on your record";
  vv("visit-agenda-status").textContent="";
}
async function visitCopyAgenda(){
  if(!visitState.entries.length)return;
  const text=visitState.entries.map((x,i)=>(i+1)+". "+x.question).join("\n");
  try{await navigator.clipboard.writeText(text);vv("visit-agenda-status").textContent="Questions copied.";}
  catch(_){vv("visit-agenda-status").textContent="Copy is unavailable. You can select the questions above.";}
}
function visitAttemptKey(){return JSON.stringify([visitState.revision,visitState.focusRevision,insightState.consentRevision]);}
function visitSyncControls(){
  const b=vv("generate-ai-plan");
  b.hidden=!insightConsented()||!visitState.data||!visitState.candidates.length||visitState.mode!=="fallback";
  b.disabled=aiBusy;
  b.textContent="✦ Retry AI";
  vv("ai-focus").disabled=false;
}
function visitMaybeGenerate(){
  if(!visitState.data||!insightConsented()||aiBusy||visitState.attemptKey===visitAttemptKey()||document.getElementById("view-visit").hidden)return;
  // One generation per visit focus + consent epoch, not on every render.
  if(visitState.candidates.length)generateAIVisitPlan();
}
async function generateAIVisitPlan(){
  if(aiBusy||!insightConsented()||!visitState.data)return;
  const key=visitAttemptKey(),focus=visitState.focus;
  const catalog=groundRecordCatalog(visitState.data,visitState.candidates,focus);
  const options=groundOptions("visit",catalog);
  if(!options.length){visitState.mode="fallback";visitRender();return;}
  visitState.attemptKey=key;
  const current=()=>!sessionEnding&&insightConsented()&&visitAttemptKey()===key;
  const status=vv("ai-status");
  aiBusy=true;aiJobScope="visit";aiProgressStatusId="ai-status";aiJobIsCurrent=current;updateAIButton();
  try{
    const messages=groundChoiceMessages("visit",catalog,options,visitState.data,VISIT_FOCUS_NAMES[focus]||"general checkup");
    status.textContent="Preparing AI questions…";
    const engine=await getAIEngine();if(!current())return;
    status.textContent="Reviewing your record…";
    const topics=await aiValidatedCompletion(engine,messages,raw=>groundReadChoices(raw,options,3),current,status,32);
    if(!current()||!topics)return;
    visitState.entries=topics.map(t=>({question:t.question,reason:t.reason}));
    visitState.mode="ai";displayedAIPlan={mode:"ai",questions:visitState.entries};visitRender();status.textContent="";
  }catch(error){
    if(!current())return;
    console.warn("HealthLens local AI:",aiFailureMessage(error));
    visitRenderDefaults();visitState.mode="fallback";visitRender();status.textContent="AI couldn't prepare questions. Your record-based questions are ready.";
  }finally{
    aiBusy=false;aiJobScope="";aiProgressStatusId="ai-status";aiJobIsCurrent=()=>false;updateAIButton();
    // If focus changed while the previous job was in flight, run the new
    // context once, but only while the visit page is open and consent remains.
    if(!current())visitMaybeGenerate();
  }
}
