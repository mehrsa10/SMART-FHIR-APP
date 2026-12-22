const VISIT_RELEASE="5.0";
// Sprint 3 — evidence-first visit preparation. All state is in this page session.
// No data requests, medical thresholds, diagnosis, risk scores or treatment advice.
const VISIT_DEFAULT_OPENING="I would like to review my record and clarify my questions during my visit.";
const visitState={data:null,candidates:[],aiTopics:[],nextAI:1,entries:[],nextPersonal:1,opening:VISIT_DEFAULT_OPENING,showMore:false,editing:false,revision:0};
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
function visitInitialize(){
  vv("visit-edit-toggle").addEventListener("click",()=>visitSetEditing(!visitState.editing));
  vv("visit-edit-done").addEventListener("click",()=>{visitSetEditing(false);vv("visit-edit-toggle").focus();});
  vv("visit-copy-agenda").addEventListener("click",visitCopyAgenda);

  vv("visit-add-personal").addEventListener("click",visitAddPersonal);
  vv("visit-opening").addEventListener("input",()=>{visitState.opening=vv("visit-opening").value;visitRefreshBrief();});
  vv("visit-show-more").addEventListener("click",()=>{visitState.showMore=!visitState.showMore;visitRenderSuggestions();});
  vv("visit-reset").addEventListener("click",()=>{if(!visitState.data)return;visitApplyDefaults(true);});
  vv("visit-copy-brief").addEventListener("click",visitCopyBrief);
  vv("visit-print-brief").addEventListener("click",()=>{
    visitRefreshBrief();
    if(typeof window.print==="function"){
      document.body.classList.add("visit-printing");
      window.print();
    }
  });
  window.addEventListener("afterprint",()=>document.body.classList.remove("visit-printing"));
  vv("visit-apply-ai").addEventListener("click",visitApplyAI);
}
function visitLoad(data){
  visitState.revision++;
  document.body?.classList?.remove("visit-printing");
  visitState.data=data;visitState.candidates=visitBuildCandidates(data,timelineState.groups);
  visitState.aiTopics=[];visitState.nextAI=1;visitState.nextPersonal=1;visitState.opening=VISIT_DEFAULT_OPENING;visitState.showMore=false;visitState.editing=false;
  vv("visit-extras").open=false;vv("ai-visit").open=false;
  vv("visit-opening").value=visitState.opening;vv("visit-personal").value="";vv("visit-copy-feedback").textContent="";
  vv("visit-agenda-status").textContent="";
  // Local model sees selected clinical evidence, never personal questions.
  aiCandidates=visitState.candidates;
  vv("ai-synthetic").checked=false;
  vv("ai-focus").value="general";
  resetAIOutput();updateAIButton();
  visitApplyDefaults(false);
}
function visitApplyDefaults(preservePersonal){
  const ids=visitDefaultIds(visitState.candidates);
  const personal=preservePersonal?visitState.entries.filter(e=>e.personal):[];
  const edits=preservePersonal?new Map(visitState.entries.map(e=>[e.id,e.question])):new Map();
  visitState.entries=[...ids.map(id=>({id,question:edits.get(id)||visitState.candidates.find(c=>c.id===id).question,personal:false})),...personal];
  if(preservePersonal)vv("visit-agenda-status").textContent="Suggested topics restored. Personal questions and edits to included topics are kept.";
  visitRender();
}
function visitAdd(id){
  const c=visitState.candidates.find(x=>x.id===id);
  if(!c||visitState.entries.some(e=>e.id===id))return;
  visitState.entries.push({id,question:c.question,personal:false});visitRender();
  vv("visit-agenda-status").textContent="Topic added to your agenda.";
}
function visitAddPersonal(){
  const value=vv("visit-personal").value.trim();
  if(!value){vv("visit-agenda-status").textContent="Write a question to add first.";vv("visit-personal").focus();return;}
  visitState.entries.push({id:"p"+visitState.nextPersonal++,question:value.slice(0,500),personal:true});
  vv("visit-personal").value="";visitRender();vv("visit-agenda-status").textContent="Your question was added.";
  vv("visit-personal").focus();
}
function visitRemove(id){
  visitState.entries=visitState.entries.filter(e=>e.id!==id);visitRender();
  vv("visit-agenda-status").textContent="Topic removed from your agenda.";
}
function visitMove(id,direction){
  const index=visitState.entries.findIndex(e=>e.id===id),next=index+direction;
  if(index<0||next<0||next>=visitState.entries.length)return;
  const entries=visitState.entries;[entries[index],entries[next]]=[entries[next],entries[index]];visitRender();
  vv("visit-agenda-status").textContent="Agenda order updated.";
  vv("visit-topic-"+id)?.focus();
}
function visitOpenHistory(key){
  const group=timelineState.groups.find(g=>g.key===key);
  if(!group)return;
  timelineOpenAll();
  history.pushState(null,"","#timeline");openCurrentView();
  timelineOpenMeasurement(group,true);
}
function visitButton(label,fn,className="button secondary"){
  const b=vn("button",label,className);b.type="button";b.addEventListener("click",fn);return b;
}
function visitComparisonChart(comp){
  if(!comp.previous)return null;
  const figure=vn("figure",null,"visit-mini-chart"),label=comp.latest.bpSide?
    (comp.latest.bpSide==="systolic"?"Systolic":"Diastolic"):comp.latest.name;
  const first=comp.previous.value.valueQuantity.value,last=comp.latest.value.valueQuantity.value;
  const canvas=vn("canvas");canvas.width=360;canvas.height=116;
  canvas.setAttribute("role","img");
  canvas.setAttribute("aria-label",label+": "+visitComparisonEvidence(comp));
  canvas.textContent=visitComparisonEvidence(comp);
  figure.append(vn("figcaption",label+" · two recorded readings","small muted"),canvas);
  const ctx=canvas.getContext?.("2d");
  if(ctx){
    const pad=Math.max(Math.abs(last-first)*0.18,Math.max(Math.abs(first),Math.abs(last))*0.025,0.000001);
    const lo=Math.min(first,last)-pad,hi=Math.max(first,last)+pad;
    if(!Number.isFinite(lo)||!Number.isFinite(hi)||!Number.isFinite(hi-lo)||hi<=lo)return null;
    const y=v=>12+(hi-v)/(hi-lo)*76;
    const x1=100,x2=282;
    ctx.font="11px system-ui";ctx.fillStyle="#52635D";ctx.strokeStyle="#D4DED7";
    for(const val of [hi,lo]){ctx.beginPath();ctx.moveTo(85,y(val));ctx.lineTo(335,y(val));ctx.stroke();ctx.fillText(timelineDisplayNumber(val),4,y(val)+4);}
    ctx.strokeStyle=comp.latest.bpSide==="diastolic"?"#805C39":"#2D625A";ctx.lineWidth=2;
    ctx.beginPath();ctx.moveTo(x1,y(first));ctx.lineTo(x2,y(last));ctx.stroke();
    ctx.fillStyle=ctx.strokeStyle;
    for(const [x,v] of [[x1,first],[x2,last]]){ctx.beginPath();ctx.arc(x,y(v),4,0,Math.PI*2);ctx.fill();}
    ctx.fillStyle="#52635D";ctx.font="10px system-ui";ctx.textAlign="center";
    ctx.fillText(comp.previous.day,x1,106);ctx.fillText(comp.latest.day,x2,106);
  }
  return figure;
}
function visitEvidence(c,withLink=true){
  const section=vn("div",null,"visit-evidence");
  section.append(vn("p",c.evidence,"small muted"));
  if(withLink&&c.comparisons.some(x=>x.previous)){
    const details=vn("details",null,"visit-chart-details");details.append(vn("summary","Compare recorded readings"));
    for(const comp of c.comparisons){const chart=visitComparisonChart(comp);if(chart)details.append(chart);}
    details.append(vn("p","Only the two comparable readings shown. The line does not establish a trend or clinical significance.","small muted"));
    section.append(details);
  }
  if(c.groupKey&&withLink)section.append(visitButton("View measurement history →",()=>visitOpenHistory(c.groupKey),"visit-link"));
  return section;
}
function visitSetEditing(editing){
  visitState.editing=!!editing;visitRender();
}
function visitRender(){
  const box=vv("visit-agenda");box.replaceChildren();
  const editing=visitState.editing;
  vv("visit-edit-tools").hidden=!editing;
  vv("visit-edit-toggle").setAttribute("aria-expanded",String(editing));
  vv("visit-edit-toggle").textContent=editing?"Finish customizing":"Customize questions";
  for(const [index,entry] of visitState.entries.entries()){
    const c=visitFindTopic(entry.id);
    const li=vn("li",null,"visit-agenda-item"),number=vn("span",String(index+1),"visit-question-number");
    number.setAttribute("aria-hidden","true");
    const content=vn("div",null,"visit-question-content");
    if(editing){
      const tools=vn("div",null,"visit-item-tools");
      const up=visitButton("↑",()=>visitMove(entry.id,-1),"visit-icon-button");
      const down=visitButton("↓",()=>visitMove(entry.id,1),"visit-icon-button");
      up.disabled=index===0;down.disabled=index===visitState.entries.length-1;
      up.setAttribute("aria-label","Move question "+(index+1)+" up");down.setAttribute("aria-label","Move question "+(index+1)+" down");
      const remove=visitButton("Remove",()=>visitRemove(entry.id),"visit-icon-button");
      remove.setAttribute("aria-label","Remove question "+(index+1));
      tools.append(up,down,remove);content.append(tools);
      const edit=vn("textarea",null,"visit-question-edit");edit.id="visit-topic-"+entry.id;edit.rows=2;edit.maxLength=500;
      edit.value=entry.question;edit.setAttribute("aria-label","Edit question "+(index+1));
      edit.addEventListener("input",()=>{entry.question=edit.value;visitRefreshBrief();});
      content.append(edit);
    }else{
      content.append(vn("p",entry.question.trim()||"Empty question — customize to edit or remove.","visit-question-text"));
    }
    if(c){
      const evidence=vn("details",null,"visit-why");
      const disclosure=vn("summary","Why this question?");disclosure.setAttribute("aria-label","Why question "+(index+1)+"?");
      evidence.append(disclosure,visitEvidence(c));
      content.append(evidence);
    }else content.append(vn("p","Your own question","small muted"));
    li.append(number,content);box.append(li);
  }
  vv("visit-agenda-empty").hidden=!!visitState.entries.length;
  visitRenderSuggestions();visitRefreshBrief();
}
async function visitCopyAgenda(){
  const questions=visitState.entries.filter(e=>e.question.trim()).map(e=>e.question.trim());
  if(!questions.length)return;
  const text=questions.map((q,i)=>(i+1)+". "+q).join("\n");
  try{await navigator.clipboard.writeText(text);vv("visit-agenda-status").textContent="Your questions are copied. Bring them to your appointment.";}
  catch(_){vv("visit-agenda-status").textContent="Could not copy automatically. Select the questions to copy them, or use the visit brief under More visit options.";}
}
function visitRenderSuggestions(){
  const others=visitState.candidates.filter(c=>!visitState.entries.some(e=>e.id===c.id));
  const box=vv("visit-suggestions");box.replaceChildren();
  const shown=visitState.showMore?others:others.slice(0,4);
  for(const c of shown){
    const item=vn("li",null,"visit-suggestion"),content=vn("div");
    content.append(vn("span",c.kind+" · "+c.source,"visit-topic-type"),vn("p",c.question,"visit-suggestion-question"),visitEvidence(c,false));
    const add=visitButton("Add",()=>visitAdd(c.id));add.setAttribute("aria-label","Add "+c.question);
    item.append(content,add);box.append(item);
  }
  vv("visit-more-empty").hidden=!!others.length;
  vv("visit-show-more").hidden=others.length<=4;
  vv("visit-show-more").textContent=visitState.showMore?"Show fewer topics":"Show all "+others.length+" other topics";
}
function visitFindTopic(id){return visitState.candidates.find(x=>x.id===id)||visitState.aiTopics.find(x=>x.id===id);}
function visitApplyAI(){
  const plan=displayedAIPlan;
  if(!plan||plan.mode!=="ai")return;
  // Add explicitly accepted generated topics; never overwrite edited questions
  // or delete previously selected topics. Avoid duplicating a repeated AI run.
  const entries=visitState.entries.slice(),chosen=[];
  for(const proposal of plan.questions){
    let verified=visitState.aiTopics.find(x=>x.question===proposal.question&&x.evidence===proposal.evidence);
    if(!verified){
      verified={...proposal,id:"g"+visitState.nextAI++};visitState.aiTopics.push(verified);
    }
    const existing=entries.find(e=>e.id===verified.id||e.question===verified.question);
    const entry=existing||{id:verified.id,question:verified.question,personal:false};
    if(!chosen.some(e=>e.id===entry.id))chosen.push(entry);
  }
  visitState.entries=[...chosen,...entries.filter(e=>!chosen.some(c=>c.id===e.id))];
  if(visitState.opening===VISIT_DEFAULT_OPENING){visitState.opening=plan.opening;vv("visit-opening").value=plan.opening;}
  visitRender();vv("visit-agenda-status").textContent="AI discussion questions added first. Existing questions and edits are kept.";
  vv("visit-extras").open=false;
  vv("visit-edit-toggle").focus();
  vv("agenda-title").scrollIntoView({block:"start"});
}
function visitBriefText(){
  if(!visitState.data)return "";
  const data=visitState.data,parts=["HEALTHLENS · VISIT BRIEF","Fictional SMART sandbox record","Patient: "+formatName(data.patient),
    "Prepared: "+new Intl.DateTimeFormat("en-CA",{dateStyle:"medium"}).format(new Date()),""];
  if(hasUnavailableSections(data))parts.push("Partial retrieval: some record sections were unavailable.","");
  parts.push("OPENING",visitState.opening.trim()||"No opening statement added.","","QUESTIONS");
  const entries=visitState.entries.filter(e=>e.question.trim());
  entries.forEach((e,i)=>{
    parts.push((i+1)+". "+e.question.trim());
    const c=visitFindTopic(e.id);
    if(c){parts.push("   "+(e.question.trim()===c.question?(c.kind==="AI discussion topic"?"AI discussion topic · record basis: ":"Record basis: "):"Original suggested topic (question edited): ")+c.source+" — "+c.evidence);
      for(const comp of c.comparisons){
        for(const row of [comp.previous,comp.latest].filter(Boolean)){
          parts.push("   Source reading: "+timelineSelectionText(row)+(row.sourceId?" · Observation/"+row.sourceId:""));
        }
      }
    }else parts.push("   Patient-entered question");
  });
  if(!entries.length)parts.push("No questions selected.");
  parts.push("","SELECTED MEASUREMENTS");
  if(!timelineState.selected.size)parts.push("None selected.");
  for(const row of timelineState.selected.values())parts.push("• "+timelineSelectionText(row));
  parts.push("","Record-based discussion aid, not medical advice, a diagnosis, a risk assessment or a complete health record.");
  return parts.join("\n");
}
function visitRefreshBrief(){
  if(!visitState.data)return;
  const count=visitState.entries.filter(e=>e.question.trim()).length;
  vv("visit-agenda-count").textContent=count+" "+(count===1?"question":"questions")+(timelineState.selected.size?" · "+timelineState.selected.size+" selected "+(timelineState.selected.size===1?"reading":"readings"):"");
  vv("question-count").textContent=count+" "+(count===1?"question":"questions")+" in your suggested visit agenda.";
  const text=visitBriefText();
  vv("visit-brief-preview").textContent=text;
  vv("visit-print-document").textContent=text;
  vv("visit-copy-agenda").disabled=!count;
  vv("visit-copy-brief").disabled=!count&&!timelineState.selected.size;
  vv("visit-print-brief").disabled=!count&&!timelineState.selected.size;
}
async function visitCopyBrief(){
  const text=visitBriefText();
  try{await navigator.clipboard.writeText(text);vv("visit-copy-feedback").textContent="Visit brief copied.";}
  catch(error){vv("visit-copy-feedback").textContent="Copy unavailable. Open the preview and select the text, or use Print / Save PDF.";}
}
