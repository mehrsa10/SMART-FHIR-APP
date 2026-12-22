// HealthLens Sprint 4.2: clinical-field allowlist and constrained local synthesis.
// The model reads actual fictional clinical facts and produces evidence-linked
// discussion intents. All statements of recorded fact are rendered from the
// original structured fields; the model cannot add an unsupported diagnosis,
// causal claim, treatment recommendation, urgency label, or numerical value.
const GROUNDING_RELEASE="6.0";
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
    const group=timelineState.groups.find(g=>g.key===c.groupKey);
    const history=group?dashboardHistory(group):[];
    const pattern=history.map(l=>insightSeriesNarrative(l.rows,l.side?l.side==="systolic"?"Systolic blood pressure":"Diastolic blood pressure":label)).join(" ");
    const historyFacts=history.map(l=>({component:l.side||undefined,readings:groundSample(l.rows).map(row=>groundReading(row,data)).filter(Boolean),charted_count:l.rows.length}));
    groundAdd(catalog,{label,type:"measurement",intents,clinical:{comparisons,...(pattern?{pattern,history:historyFacts}:{})},text:c.comparisons.map(insightComparisonText).join(" ")+(reference?" "+groundReferenceText(comparisons):""),
      comparisons:c.comparisons,groupKey:c.groupKey});
  }
  const seen=new Set();
  function unique(type,label,status){
    const k=JSON.stringify([type,label.toLowerCase(),status]);
    if(seen.has(k))return false;
    seen.add(k);return true;
  }
  if(available("problems")){
    const conditions=data.problems.filter(x=>!["entered-in-error","refuted"].includes(groundStatus(x.verificationStatus,data))).slice().sort((a,b)=>Number(groundStatus(b.clinicalStatus,data)==="active")-Number(groundStatus(a.clinicalStatus,data)==="active"));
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
    const clinical={readings:sample,charted_count:rows.length,shown_count:sample.length,pattern:insightSeriesNarrative(rows,group.isBloodPressure?line.label:label),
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

// The model chooses short, numbered evidence-backed interpretations rather than
// emitting fragile syntax or unrestricted clinical conclusions. Every displayed
// sentence is composed from validated source facts, not arbitrary model prose.
function groundMeasurementReason(item){
  if(item.clinical?.pattern)return item.clinical.pattern;
  if(item.comparisons?.length)return item.label+": "+item.comparisons.map(insightCompactComparison).join(" ");
  if(item.clinical?.latest)return "Only the recorded reading in this selection can be described.";
  return "This measurement appears in your connected record.";
}
function groundGeneralReason(item){
  const c=item.clinical||{};
  switch(item.type){
    case "condition":return "Your record lists "+item.label+(c.status&&c.status!=="not returned"?" as "+c.status:"")+". The entry may not reflect your current symptoms.";
    case "medication":return "Your record includes a prescription request for "+item.label+". It may not reflect what you use now.";
    case "allergy":return "An allergy or intolerance entry is recorded for "+item.label+".";
    case "immunization":return "Your record includes a vaccination entry for "+item.label+".";
    case "record_review":return visitPlainReason({source:item.label,evidence:item.text});
    default:return groundMeasurementReason(item);
  }
}
function groundQuestion(item,intent){
  const label=item.label;
  if(item.type==="measurement"){
    if(intent==="flag")return "Can we discuss the recorded flag on my "+label+" result?";
    if(intent==="change")return "Can we review how my "+label.toLowerCase()+" readings have changed?";
    if(intent==="reference")return "How should I understand the recorded reference interval for "+label+"?";
    return "Can we review my latest recorded "+label+" result?";
  }
  if(item.type==="medication")return "Can we confirm whether "+label+" and its directions are still up to date?";
  if(item.type==="condition")return "Can we review whether "+label+" is still relevant to my care?";
  if(item.type==="record_review")return visitPlainQuestion({source:label,question:"Can we clarify "+label.toLowerCase()+" in my record?"});
  return "Can we check whether the information about "+label+" is up to date?";
}
function groundOptions(scope,catalog){
  const options=[];
  const add=(item,intent,reason,second=null)=>{
    options.push({number:options.length+1,ids:[item.id,...(second?[second.id]:[])],intent,label:second?item.label+" and "+second.label:item.label,
      reason,question:second?"Could we discuss whether "+item.label+" and "+second.label+" are related, if at all?":groundQuestion(item,intent)});
  };
  // First offer one core narrative per source. The model can pick a different
  // emphasis using the same actual evidence, not just put IDs into order.
  for(const item of catalog){
    const reason=groundGeneralReason(item);
    const intent=item.intents.includes("flag")?"flag":item.intents.includes("change")?"change":item.intents.includes("medication")?"medication":item.intents.includes("accuracy")?"accuracy":"review";
    add(item,intent,reason);
  }
  if(scope!=="visit"){
    for(const item of catalog){
      const comparisons=item.clinical.comparisons||[item.clinical.endpoints].filter(Boolean);
      const c=comparisons.find(c=>c?.earlier&&c.latest&&Number.isFinite(c.difference));
      if(c){
        const early=c.earlier,late=c.latest;
        const unit=late.unit,side=c.component?" ("+c.component+")":"";
        const direction=c.difference===0?"matched":c.difference>0?"was higher than":"was lower than";
        add(item,"endpoint",item.label+side+": the latest recorded value, "+insightNumber(late.value)+" "+unit+", "+direction+" the earlier value of "+insightNumber(early.value)+" "+unit+". This describes the recorded comparison only.");
      }
      // A distinct emphasis is available when the source itself recorded flags.
      const flagged=comparisons.find(c=>c?.latest?.flags?.length)?.latest||item.clinical.latest;
      if(flagged?.flags?.length)add(item,"source_flag","The source flagged "+item.label+" as "+flagged.flags.join(" / ").toLowerCase()+". This is a flag in the recorded result, not an assessment made by HealthLens.");
    }
  }else{
    // A paired discussion can add value; never infer a relationship or
    // prescribe care from the existence of two entries in a historical record.
    const measurements=catalog.filter(x=>x.type==="measurement").slice(0,3);
    const conditions=catalog.filter(x=>x.type==="condition"||x.type==="medication").slice(0,3);
    for(const a of measurements)for(const b of conditions){
      if(options.length>=20)break;
      add(a,"connect",groundGeneralReason(a)+" "+groundGeneralReason(b),b);
    }
  }
  return options.slice(0,24);
}
function groundChoiceMessages(scope,catalog,options,data,focus="general"){
  const facts=catalog.map(item=>({id:item.id,label:item.label,type:item.type,...item.clinical}));
  const task=scope==="visit"?"Choose useful questions for this visit type. Prioritize related record facts when present.":scope==="timeline"?
    "Choose the most useful emphasis: overall pattern, endpoint comparison, or source flag. If there are two blood pressure components, choose one option per component.":"Choose the most useful summaries of these recent results and recorded changes.";
  return [{role:"system",content:task+" Use only the fictional record evidence. This is not clinical triage. Return only 1 to 3 distinct option numbers separated by commas, for example: 1,2. Do not write any prose."},
    {role:"user",content:JSON.stringify({focus,evidence:facts,options:options.map(x=>({number:x.number,evidence:x.ids,intent:x.intent}))})}];
}
function groundReadChoices(raw,options,max=3){
  if(typeof raw!=="string"||raw.length>100)throw Error("Invalid choice output");
  // Accept a short list or a fenced/JSON array, never parse arbitrary prose.
  let normalized=raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,"$1").trim();
  if(/^\[.*\]$/s.test(normalized))normalized=normalized.slice(1,-1).trim();
  if(!/^\d{1,2}(?:\s*,\s*\d{1,2}){0,2}$/.test(normalized))throw Error("Unsupported choice format");
  const ids=normalized.split(",").map(Number);
  if(!ids.length||ids.length>max||new Set(ids).size!==ids.length)throw Error("Unsupported choice count");
  const chosen=ids.map(id=>options.find(x=>x.number===id));
  if(chosen.some(x=>!x))throw Error("Unsupported evidence choice");
  const seen=new Set(),distinct=[];
  for(const option of chosen){
    if(option.ids.some(id=>seen.has(id)))continue;
    option.ids.forEach(id=>seen.add(id));distinct.push(option);
  }
  if(!distinct.length)throw Error("No distinct evidence");
  return distinct;
}
