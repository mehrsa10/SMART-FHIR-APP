// Run: node tests/smoke-test.cjs
// Uses synthetic FHIR data and a minimal DOM double. No external network,
// real patient data, model inference, or health-link server calls.
const assert=require("node:assert/strict"), fs=require("node:fs"), vm=require("node:vm"), path=require("node:path");
const root=path.join(__dirname,"..");
const html=fs.readFileSync(path.join(root,"index.html"),"utf8");
class Element{
  constructor(tag="div"){this.tag=tag;this.children=[];this.hidden=false;this.checked=false;this.disabled=false;this.value="";this.style={};this.dataset={};this.attrs={};this.listeners={};this._text="";}
  set textContent(t){this._text=String(t);this.children=[];}
  get textContent(){return this._text+this.children.map(c=>c.textContent).join(" ");}
  appendChild(c){this.children.push(c);return c;}
  append(...c){c.forEach(x=>this.appendChild(x));}
  replaceChildren(...c){this._text="";this.children=c;}
  setAttribute(k,v){this.attrs[k]=v;}
  removeAttribute(k){delete this.attrs[k];}
  addEventListener(k,fn){this.listeners[k]=fn;}
  querySelector(tag){return this.children.find(c=>c.tag===tag)||this.children.map(c=>c.querySelector(tag)).find(Boolean)||null;}
  focus(){} scrollIntoView(){} click(){return this.listeners.click?.call(this,{preventDefault(){}});}
}
const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);
assert.equal(new Set(ids).size,ids.length,"DOM ids are unique");
const els=Object.fromEntries(ids.map(id=>[id,new Element()]));
for(const id of ["record","ai-output","view-timeline","view-visit","view-privacy","error","record-error","auth-loading"])els[id].hidden=true;
els["ai-focus"].value="general";
const views=["overview","timeline","visit","privacy"].map(name=>{const el=els["view-"+name];el.dataset.view=name;return el;});
const links=views.map(v=>{const el=new Element("a");el.dataset.viewLink=v.dataset.view;return el;});
const skip=new Element("a");
const doc={
 getElementById(id){return els[id]||null;},
 createElement(tag){return new Element(tag);},
 querySelector(){return skip;},
 querySelectorAll(q){return q==="[data-view]"?views:q==="#results > li"?els.results.children:links;}
};
const fhir={
 Patient:{id:"fictional-test",name:[{given:["Alex"],family:"Morgan"}],gender:"female",birthDate:"1962-05-15"},
 Condition:[{code:{text:"Viral sinusitis"},clinicalStatus:{text:"resolved"}},{code:{text:"Viral sinusitis"},clinicalStatus:{text:"resolved"}}],
 AllergyIntolerance:[],
 MedicationRequest:[{status:"active",medicationCodeableConcept:{text:"Example medicine"}}],
 Immunization:[{vaccineCode:{text:"Example vaccine"},occurrenceDateTime:"2024-10-10"}],
 Observation:[],
};
function obs(time,val,code="4548-4",unit="%",status="final"){
 return {code:{text:"Hemoglobin A1c",coding:[{system:"http://loinc.org",code}]},status,effectiveDateTime:time,valueQuantity:{value:val,unit,system:"http://unitsofmeasure.org",code:unit}};
}
fhir.Observation.push(obs("2024-10-10",6.4),obs("2023-10-10",6.2));
fhir.Observation.push({code:{text:"Blood pressure",coding:[{system:"http://loinc.org",code:"85354-9"}]},status:"final",effectiveDateTime:"2024-11-10",component:[{code:{text:"Systolic"},valueQuantity:{value:125,unit:"mmHg"}},{code:{text:"Diastolic"},valueQuantity:{value:78,unit:"mmHg"}}]});
let partial=false;
const client={patient:{id:fhir.Patient.id,read:async()=>fhir.Patient},request:async(query,opts)=>{
 assert.equal(opts.pageLimit,0); assert.equal(opts.flat,true);
 const name=query.split("?")[0]; if(partial&&name==="AllergyIntolerance")throw Error("Test failure");
 return fhir[name];}};
const location={hash:"",search:""};
const context={console:{log(){},warn(){}},document:doc,URLSearchParams,location,navigator:{clipboard:{writeText:async()=>{}}},history:{pushState(a,b,h){location.hash=h;}},sessionStorage:{clear(){}},FHIR:{oauth2:{ready:async()=>client}},addEventListener(){},scrollTo(){},TextEncoder,Date,Intl,setTimeout,crypto:globalThis.crypto};
context.window=context;
vm.createContext(context);
for(const f of ["dashboard.js","app.js"])vm.runInContext(fs.readFileSync(path.join(root,"js",f),"utf8"),context,{filename:f});
const run=(s)=>vm.runInContext(s,context);
(async()=>{
 await new Promise(r=>setTimeout(r,20));
 assert.equal(els.record.hidden,false);
 assert.equal(els["record-error"].textContent,"","Rendering error: "+els["record-error"].textContent);
 assert.match(els.identity.textContent,/Alex Morgan/);
 assert.equal(els["recent-results"].children.length,2);
 assert.match(els["recent-results"].textContent,/Systolic: 125 mmHg/);
 assert.match(els["findings-heading"].textContent,/\(3\)/);
 assert.match(els["source-status"].textContent,/0 records returned/);
 assert.match(els["change-list"].textContent,/6.2 % → 6.4 %/);
 assert.ok(els["generate-ai-plan"].disabled);
 location.hash="#timeline";run("openCurrentView()");
 assert.ok(els["view-overview"].hidden);assert.ok(!els["view-timeline"].hidden);
 els["result-search"].value="hemoglobin";run("filterResultGroups()");
 assert.equal(els.results.children.filter(x=>!x.hidden).length,1);
 els["ai-synthetic"].checked=true;run("updateAIButton()");
 assert.ok(!els["generate-ai-plan"].disabled);
 await run("generateAIVisitPlan()");
 assert.match(els["ai-plan-title"].textContent,/rule-based/);
 assert.match(els["dashboard-ai-state"].textContent,/fallback/);
 els["ai-synthetic"].checked=false;els["ai-synthetic"].listeners.change.call(els["ai-synthetic"]);
 assert.ok(els["ai-output"].hidden);assert.match(els["privacy-ai-state"].textContent,/Not opted in/);
 partial=true;context.client=client;await run("loadSummary(client).then(showSummary)");
 assert.ok(els.share.disabled);assert.match(els["source-status"].textContent,/Unavailable/);
 assert.doesNotMatch(els["review-findings"].textContent,/No allergy records returned/);
 assert.equal(run("comparableQuantities({status:'final',effectiveDateTime:'2024-01-01',valueQuantity:{value:3,code:'mg',system:'x'}},{status:'final',effectiveDateTime:'2023-01-01',valueQuantity:{value:4,code:'g',system:'x'}})"),false);
 const references=[...fs.readFileSync(path.join(root,"js","app.js"),"utf8").matchAll(/getElementById\("([^"]+)"\)/g),...fs.readFileSync(path.join(root,"js","dashboard.js"),"utf8").matchAll(/getElementById\("([^"]+)"\)/g)];
 references.forEach(m=>assert.ok(ids.includes(m[1]),"Missing "+m[1]));
 console.log("PASS: FHIR read options, dashboard, measurement components, comparable units, review, navigation, filter, AI opt-in/fallback, partial retrieval sharing guard, DOM IDs");
})().catch(e=>{console.error(e);process.exitCode=1;});
