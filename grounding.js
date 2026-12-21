// HealthLens Sprint 4.2: clinical-field allowlist and constrained local synthesis.
// The model reads actual fictional clinical facts and produces evidence-linked
// discussion intents. All statements of recorded fact are rendered from the
// original structured fields; the model cannot add an unsupported diagnosis,
// causal claim, treatment recommendation, urgency label, or numerical value.
const GROUNDING_RELEASE="4.2";
const GROUND_MAX_TOPICS=3;
const GROUND_SECTION_LIMIT={problems:4,medications:3,allergies:1,immunizations:1};
const GROUND_CONTEXT_TYPES=new Set(["condition","medication","measurement","allergy","immunization"]);
function groundLabel(value,data,max=100){
  if(typeof value!=="string")return "";
  const s=value.replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim();
  if(!s||s.length>max||/@|https?:\/\/|www\.|\bPatient\//i.test(s))return "";
  // Direct identifiers are never selected as fields. Also reject known identity
  // values if they appear inside a clinical label. This is not de-identification.
  const p=data?.patient||{};
  const identifiers=[p.id,p.birthDate,...(p.name||[]).flatMap(n=>[n.text,n.family,...(n.given||[])]),
    ...(p.identifier||[]).map(n=>n.value),...(p.telecom||[]).map(n=>n.value)]
    .filter(v=>typeof v==="string"&&v.trim().length>=3).map(v=>v.trim().toLowerCase());
  if(identifiers.some(v=>s.toLowerCase().includes(v)))return "";
  return s;
}
function groundConcept(concept,data){
  const coding=Array.isArray(concept?.coding)?concept.coding:[];
  return groundLabel(coding.find(c=>c.display)?.display||concept?.text||"",data);
}
function groundStatus(value,data){
  const clean=groundLabel(typeof value==="string"?value:groundConcept(value,data),data,40).toLowerCase();
  return ["active","inactive","resolved","recurrence","relapse","remission","completed","stopped","on-hold","cancelled","draft","entered-in-error","unknown","not-done","confirmed","unconfirmed","refuted","provisional","differential","final","amended","corrected"].includes(clean)?clean:"not returned";
}
function groundDate(raw){return timelineDateKey(raw)||null;}
function groundNumber(value){
  return typeof value==="number"&&Number.isFinite(value)?Number(value.toPrecision(10)):null;
}
function groundQuantity(q,data){
  const value=groundNumber(q?.value),unit=groundLabel(timelineUnitLabel(q),data,48);
  return value!==null&&unit&&unit!=="Unit not recorded"?{value,unit}:null;
}
function groundReading(row,data){
  const quantity=groundQuantity(row.value.valueQuantity,data);
  if(!quantity||!row.day)return null;
  const ref=timelineSharedBand([row]);
  return {date:row.day,...quantity,flags:visitSourceFlags(row),
    ...(ref&&groundLabel(ref.unit,data,48)?{reference:{low:groundNumber(ref.low),high:groundNumber(ref.high),unit:groundLabel(ref.unit,data,48)}}:{})};
}
function groundReferenceText(comparisons){
  return comparisons.filter(c=>c.latest?.reference).map(c=>{const r=c.latest.reference;return (c.component?c.component+" ":"")+"source reference interval: "+insightNumber(r.low)+"–"+insightNumber(r.high)+" "+r.unit+" (not an individualized target).";}).join(" ");
}
function groundComparison(comp,data){
  const latest=groundReading(comp.latest,data),earlier=comp.previous?groundReading(comp.previous,data):null;
  if(!latest)return null;
  return {component:comp.latest.bpSide||undefined,latest,earlier:earlier||undefined,
    ...(earlier&&comp.delta!==null?{difference:groundNumber(comp.delta)}:{})};
}
function groundMedDirections(item,data){
  // Structured numeric dose, route and frequency, never free-text sig, notes,
  // instructions addressed to a named person, references or narrative HTML.
  const directions=(Array.isArray(item.dosageInstruction)?item.dosageInstruction:[]).slice(0,2).map(d=>{
    const repeat=d.timing?.repeat||{},frequency=groundNumber(repeat.frequency),period=groundNumber(repeat.period);
    const periodUnit=["s","min","h","d","wk","mo","a"].includes(repeat.periodUnit)?repeat.periodUnit:undefined;
    const doses=(Array.isArray(d.doseAndRate)?d.doseAndRate:[]).slice(0,2).map(x=>groundQuantity(x.doseQuantity,data)).filter(Boolean);
    const route=groundConcept(d.route,data)||undefined;
    return {doses,route,...(frequency!==null&&period!==null&&periodUnit?{frequency,period,periodUnit}:{})};
  });
  return {recorded:Array.isArray(item.dosageInstruction)&&item.dosageInstruction.length>0,structured:directions};
}
function groundDirectionsText(directions){
  if(!directions.recorded)return "No dosageInstruction returned.";
  const parts=directions.structured.map(d=>[
    d.doses.map(q=>insightNumber(q.value)+" "+q.unit).join(" / "),d.route,
    d.frequency!==undefined?d.frequency+" time(s) per "+d.period+" "+d.periodUnit:null
  ].filter(Boolean).join(", ")).filter(Boolean);
  return parts.length?"Recorded structured directions: "+parts.join("; ")+".":"Directions are present; no supported structured dose, timing or route was included.";
}
function groundAdd(catalog,item){
  if(!item.label)return;
  catalog.push({id:"e"+(catalog.length+1),...item});
}
function groundRecordCatalog(data,candidates,focus="general"){
  if(!data)return [];
  const catalog=[],available=key=>data.retrieval?.[key]?.status==="retrieved";
  // A bounded, diverse clinical digest; not a comprehensive record. No raw
  // FHIR objects or patient demographic/identifier fields enter the model.
  const results=available("results")?selectPromptCandidates(candidates.filter(c=>c.topic==="results"),focus).slice(0,5):[];
  for(const c of results){
    const label=groundLabel(insightFriendlyName(c.source),data),comparisons=c.comparisons.map(comp=>groundComparison(comp,data)).filter(Boolean);
    if(!label||!comparisons.length)continue;
    const change=comparisons.some(x=>x.earlier&&x.difference!==undefined);
    const flag=comparisons.some(x=>x.latest.flags.length);
    const reference=comparisons.some(x=>x.latest.reference);
    const intents=["review",...(change?["change"]:[]),...(flag?["flag"]:[]),...(reference?["reference"]:[])];
    groundAdd(catalog,{label,type:"measurement",intents,clinical:{comparisons},text:c.comparisons.map(insightComparisonText).join(" ")+(reference?" "+groundReferenceText(comparisons):""),
      comparisons:c.comparisons,groupKey:c.groupKey});
  }
  const seen=new Set();
  function unique(type,label,status){
    const k=JSON.stringify([type,label.toLowerCase(),status]);
    if(seen.has(k))return false;
    seen.add(k);return true;
  }
  if(available("problems")){
    const conditions=data.problems.filter(x=>groundStatus(x.verificationStatus,data)!=="entered-in-error").slice().sort((a,b)=>Number(groundStatus(b.clinicalStatus,data)==="active")-Number(groundStatus(a.clinicalStatus,data)==="active"));
    let n=0;
    for(const item of conditions){
      if(n>=GROUND_SECTION_LIMIT.problems)break;
      const label=groundConcept(item.code,data),status=groundStatus(item.clinicalStatus,data);
      if(!label||!unique("condition",label,status))continue;
      const date=groundDate(item.onsetDateTime||item.onsetPeriod?.start||item.recordedDate);
      groundAdd(catalog,{label,type:"condition",intents:["review","accuracy"],clinical:{status,date},
        text:"Condition recorded as "+label+"; status: "+status+(date?"; dated "+date:"")+". A recorded condition does not establish current symptoms."});
      n++;
    }
  }
  if(available("medications")){
    const medications=data.medications.filter(x=>x.status!=="entered-in-error").slice().sort((a,b)=>Number(b.status==="active")-Number(a.status==="active"));
    let n=0;
    for(const item of medications){
      if(n>=GROUND_SECTION_LIMIT.medications)break;
      const label=groundConcept(item.medicationCodeableConcept,data)||groundLabel(item.medicationReference?.display,data);
      const status=groundStatus(item.status,data);
      if(!label||!unique("medication",label,status))continue;
      const date=groundDate(item.authoredOn),directions=groundMedDirections(item,data);
      groundAdd(catalog,{label,type:"medication",intents:["review","medication","accuracy"],clinical:{status,date,directions},
        text:"Prescription request: "+label+"; status: "+status+(date?"; ordered "+date:"")+". "+groundDirectionsText(directions)+" A request is not proof of current use."});
      n++;
    }
  }
  if(available("allergies")){
    let n=0;
    for(const item of data.allergies){
      if(n>=GROUND_SECTION_LIMIT.allergies)break;
      const label=groundConcept(item.code,data),status=groundStatus(item.clinicalStatus,data);
      if(!label||!unique("allergy",label,status))continue;
      groundAdd(catalog,{label,type:"allergy",intents:["review","accuracy"],clinical:{status},text:"Allergy/intolerance entry: "+label+"; recorded status: "+status+"."});n++;
    }
  }
  if(available("immunizations")){
    let n=0;
    const items=data.immunizations.slice().sort((a,b)=>(groundDate(b.occurrenceDateTime)||"").localeCompare(groundDate(a.occurrenceDateTime)||""));
    for(const item of items){
      if(n>=GROUND_SECTION_LIMIT.immunizations)break;
      const label=groundConcept(item.vaccineCode,data),status=groundStatus(item.status,data);
      if(!label||status==="entered-in-error"||!unique("immunization",label,status))continue;
      const date=groundDate(item.occurrenceDateTime);
      groundAdd(catalog,{label,type:"immunization",intents:["review","accuracy"],clinical:{status,date},text:"Immunization entry: "+label+"; recorded status: "+status+(date?"; dated "+date:"")+"."});n++;
    }
  }
  for(const f of analyzeRecord(data).findings.filter(x=>x.question).slice(0,3)){
    groundAdd(catalog,{label:f.title,type:"record_review",intents:["review","accuracy"],clinical:{review_type:f.kind},text:f.description});
  }
  return catalog;
}
function groundSample(rows,max=8){
  if(rows.length<=max)return rows.slice();
  return Array.from({length:max},(_,i)=>rows[Math.round(i*(rows.length-1)/(max-1))]);
}
function groundTimelineCatalog(data,state){
  const group=state.groups.find(g=>g.key===state.active),catalog=[];
  if(!group)return catalog;
  for(const line of state.plotLines){
    const label=groundLabel(group.isBloodPressure?"Blood pressure — "+line.label:insightFriendlyName(group.displayName),data);
    const rows=line.rows,latest=rows.at(-1);
    if(!label||!latest)continue;
    const pair=timelineCompare(rows);
    // Do not select a "latest" value when several readings share the last date/time.
    const tied=rows.length>1&&rows.at(-2).time===latest.time;
    const latestReading=tied?null:groundReading(latest,data);
    const sample=groundSample(rows).map(row=>groundReading(row,data)).filter(Boolean);
    const shared=timelineSharedBand(rows);
    const clinical={readings:sample,charted_count:rows.length,shown_count:sample.length,
      endpoints:pair?groundComparison({latest:pair.last,previous:pair.first,delta:pair.delta},data):null,
      ...(latestReading?{latest:latestReading}:{}),...(shared?{shared_reference:{low:groundNumber(shared.low),high:groundNumber(shared.high),unit:groundLabel(shared.unit,data,48)}}:{})};
    const intents=["review",...(pair?["change"]:[]),...(latestReading?.flags.length?["flag"]:[]),...(shared?["reference"]:[])];
    let text=tied?"The latest timestamp is shared by multiple readings. Review the individual entries in the history.":
      insightComparisonText({latest,previous:pair?.first||null,delta:pair?.delta??null,flags:visitSourceFlags(latest)})+
      (pair?" This compares the first and last charted readings, not a continuous trend.":" No unambiguous earlier-to-later comparison is available.");
    if(shared)text+=" Source reference interval: "+insightNumber(shared.low)+"–"+insightNumber(shared.high)+" "+shared.unit+"; not an individualized target.";
    groundAdd(catalog,{label,type:"measurement",intents,clinical,text,comparisons:pair?[{latest:pair.last,previous:pair.first,delta:pair.delta,flags:visitSourceFlags(pair.last)}]:[],
      groupKey:group.key});
  }
  return catalog;
}
function groundMessages(scope,catalog,data,focus="general"){
  const facts=catalog.map(item=>({id:item.id,type:item.type,label:item.label,allowed:item.intents,...item.clinical}));
  const statuses=scope==="timeline"?undefined:Object.fromEntries(RECORD_SECTIONS.map(s=>[s.key,data.retrieval?.[s.key]?.status||"unavailable"]));
  const task=scope==="timeline"?"Explain the selected measurement history, using dates and values.":scope==="visit"?
    "Choose personalized questions for the patient's chosen visit focus.": "Summarize the recorded health history and choose discussion topics across different clinical entries.";
  const one=catalog.find(x=>x.intents.includes("change"))||catalog[0];
  const example=one?one.id+":"+(one.intents.includes("change")?"change":"review"):"e1:review";
  return [
    {role:"system",content:task+" The record is fictional. Use only the supplied evidence; dates are historical, flags are from the source, not clinical urgency. Do not diagnose, prescribe, predict risk or assert causation. Return 1 to 3 short directives separated by semicolons: ID:intent or ID+ID:connect. Example: "+example+". Each single-ID intent must be in its allowed list. Use connect only to suggest discussing two distinct clinical entries together, not assert a relationship. No prose. Use the actual clinical facts to choose useful questions, not simply the listed order."},
    {role:"user",content:JSON.stringify({page:scope,focus,coverage:statuses,evidence:facts})}
  ];
}
function groundReadDirectives(raw,catalog,max=GROUND_MAX_TOPICS){
  if(typeof raw!=="string"||raw.length>500)throw Error("Invalid grounded output");
  const byId=new Map(catalog.map(item=>[item.id,item]));
  const lines=raw.trim().split(/\s*[;\n]\s*/).filter(Boolean);
  if(!lines.length||lines.length>max)throw Error("Invalid directive count");
  const seen=new Set(),topics=[];
  for(const line of lines){
    const m=line.match(/^(e[1-9]\d*)\s*(?:\+\s*(e[1-9]\d*))?\s*:\s*(review|change|flag|reference|accuracy|medication|connect)$/i);
    if(!m)throw Error("Invalid directive syntax");
    const a=byId.get(m[1].toLowerCase()),b=m[2]?byId.get(m[2].toLowerCase()):null,intent=m[3].toLowerCase();
    if(!a||(m[2]&&!b)||a===b)throw Error("Unsupported source ID");
    if(intent==="connect"){
      if(!b||!GROUND_CONTEXT_TYPES.has(a.type)||!GROUND_CONTEXT_TYPES.has(b.type))throw Error("Unsupported source pairing");
    }else if(b||!a.intents.includes(intent))throw Error("Unsupported intent for source");
    const key=[a.id,...(b?[b.id]:[])].sort().join("+")+":"+intent;
    if(seen.has(key))throw Error("Repeated directive");seen.add(key);
    topics.push(groundTopic(intent,a,b));
  }
  return topics;
}
function groundTopic(intent,a,b){
  const sources=b?[a,b]:[a],label=b?a.label+" + "+b.label:a.label;
  // These are compositional templates, not unvalidated model-authored clinical
  // prose. The model chooses intents and novel pairings using actual data.
  let question,explanation;
  switch(intent){
    case "connect":
      explanation="Two entries in your record may be useful to review together. Their presence does not establish a relationship.";
      question="Could we review "+a.label+" alongside "+b.label+" and discuss whether they are related, if at all?";break;
    case "change":{
      const comp=a.clinical.comparisons?.find(x=>x.earlier)||a.clinical.endpoints;
      const first=comp?.earlier,last=comp?.latest;
      explanation="The dated readings allow a recorded comparison, but do not establish the meaning of the change.";
      question=first&&last?"Can we discuss the change in "+a.label+(comp.component?" ("+comp.component+")":"")+" from "+insightNumber(first.value)+" "+first.unit+" on "+first.date+" to "+insightNumber(last.value)+" "+last.unit+" on "+last.date+"?":
        "Can we review how my "+a.label+" readings changed over the recorded dates?";break;}
    case "flag":
      explanation="A flag was supplied by the source record, not assigned by HealthLens.";
      question="What does the recorded flag for "+a.label+" mean in the context of my history?";break;
    case "reference":
      explanation="The source returned reference information for this measurement. It is not an individualized target.";
      question="How should I understand the recorded reference interval for "+a.label+" in my circumstances?";break;
    case "medication":
      explanation="The connected record contains a prescription request, which may differ from actual medication use.";
      question="Can we confirm the recorded directions for "+a.label+" and review whether this request reflects what I actually take?";break;
    case "accuracy":
      explanation="This is an entry or record completeness issue to clarify, not a confirmed error.";
      question="Could we check whether the record information about "+a.label+" is complete and up to date?";break;
    default:
      explanation="This is information returned by the connected record.";
      question="Can we review the recorded information about "+a.label+" and discuss what it means for my visit?";break;
  }
  return {intent,label,sources,explanation,question};
}
function groundSetPreview(scope,messages){
  const box=document.getElementById("ai-prompt-preview"),note=document.getElementById("ai-prompt-scope"),detail=document.getElementById("ai-prompt-details");
  // Keep only the most recent context in memory/DOM; no storage or network.
  box.textContent=JSON.stringify(JSON.parse(messages[1].content),null,2);
  note.textContent="Last prepared local context: "+({overview:"Overview",timeline:"Health Timeline",visit:"Visit Preparation"}[scope])+". If model initialization failed, this context was not processed.";
  detail.hidden=false;
}
function groundClearPreview(){
  document.getElementById("ai-prompt-preview").textContent="";
  document.getElementById("ai-prompt-scope").textContent="No local AI request in this consent session.";
  const detail=document.getElementById("ai-prompt-details");detail.hidden=true;detail.open=false;
}
