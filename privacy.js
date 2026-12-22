// Sprint 5: display authorization metadata and local data controls.
// No token, identifier, complete issuer URL, or FHIR resource enters this panel.
const PRIVACY_RELEASE="5.0";
const PRIVACY_REQUESTED="launch/patient openid fhirUser patient/Patient.read patient/AllergyIntolerance.read patient/Condition.read patient/MedicationRequest.read patient/Immunization.read patient/Observation.read";
const PRIVACY_SIGNED_OUT="healthlens-signed-out";
const privacyState={origin:"",requested:null,granted:null,retrievedAt:null,smartKey:null,
  shareCount:0,shareAttempted:false,lastSharedAt:null,forgotten:false,shareFailed:false};
const pv=id=>document.getElementById(id);
function privacyScopeSummary(raw){
  if(typeof raw!=="string"||!raw.trim())return null;
  const scopes=[],knownContext=new Set(["launch","launch/patient","launch/encounter","openid","fhirUser","profile","online_access","offline_access"]);
  let omitted=0;
  for(const token of raw.trim().split(/\s+/)){
    const [base,...filter]=token.split("?");
    // Display scope syntax only, never a query-filter value or arbitrary string.
    const safe=/^(patient|user|system)\/(\*|[A-Z][a-zA-Z]{0,49})\.(read|write|\*|[cruds]{1,5})$/.test(base);
    if(safe||knownContext.has(base)&&!filter.length){
      const display=base+(filter.length?" (filtered)":"");
      if(!scopes.includes(display))scopes.push(display);
    }else omitted++;
  }
  return {scopes,omitted};
}
function privacyFormatScopes(summary){
  if(!summary)return "Not provided by the SMART client.";
  const text=summary.scopes.join(" · ");
  return (text||"No recognized standard scopes returned.")+(summary.omitted?" · "+summary.omitted+" unrecognized scope(s) omitted.":"");
}
function privacyOrigin(value){
  try{const url=new URL(value);return ["https:","http:"].includes(url.protocol)?url.origin:"";}
  catch(_){return "";}
}
function privacyCaptureConnection(client){
  const s=client?.state||{};
  privacyState.origin=privacyOrigin(s.serverUrl);
  privacyState.requested=privacyScopeSummary(s.scope);
  privacyState.granted=privacyScopeSummary(s.tokenResponse?.scope);
  // The persisted state key is used only for targeted local sign-out.
  privacyState.smartKey=typeof s.key==="string"&&s.key.length<=256?s.key:null;
  privacyState.retrievedAt=new Date().toISOString();
}
function privacyReadStatus(data,section){
  const status=data.retrieval?.[section.key]?.status;
  return {status:status==="retrieved"?"Retrieved":status==="empty"?"No records returned":"Unavailable",
    count:status==="unavailable"||!status?"—":String(Array.isArray(data[section.key])?data[section.key].length:0),
    className:status==="retrieved"?"source-retrieved":status==="empty"?"source-empty":"source-unavailable"};
}
function privacyRender(data){
  if(!data)return;
  pv("privacy-source-origin").textContent=privacyState.origin||"Server origin not exposed by client.";
  pv("privacy-requested-scopes").textContent=privacyState.requested?privacyFormatScopes(privacyState.requested):
    "Client did not expose requested scopes. Configured launch requests: "+privacyFormatScopes(privacyScopeSummary(PRIVACY_REQUESTED));
  pv("privacy-granted-scopes").textContent=privacyState.granted?privacyFormatScopes(privacyState.granted):
    "Not returned in the token response. The actual granted scope is unknown.";
  pv("privacy-last-retrieved").textContent=privacyState.retrievedAt?
    new Intl.DateTimeFormat("en-CA",{dateStyle:"medium",timeStyle:"short"}).format(new Date(privacyState.retrievedAt)):"Not available";
  const list=pv("privacy-resource-list");list.replaceChildren();
  const resources=[{resource:"Patient",label:"Patient profile",status:"Retrieved",count:"1",className:"source-retrieved"},
    ...RECORD_SECTIONS.map(s=>({resource:s.resource,label:s.label,...privacyReadStatus(data,s)}))];
  for(const row of resources){
    const tr=timelineNode("tr");
    const th=timelineNode("th",row.label);th.setAttribute("scope","row");
    th.append(timelineNode("small",row.resource,"privacy-resource-name"));
    tr.append(th,timelineNode("td",row.status,row.className),timelineNode("td",row.count,"privacy-count"));
    list.append(tr);
  }
  const totals=RECORD_SECTIONS.map(s=>({label:s.label,...privacyReadStatus(data,s)}));
  const total=1+RECORD_SECTIONS.reduce((n,s)=>n+(Array.isArray(data[s.key])?data[s.key].length:0),0);
  pv("privacy-record-total").textContent=total+" resources returned (including the patient profile)";
  pv("privacy-partial").hidden=!hasUnavailableSections(data);
  pv("share-review-count").textContent="Includes the full returned patient profile and "+(total-1)+" clinical resources:";
  const shareList=pv("share-resource-preview");shareList.replaceChildren();
  for(const row of totals)shareList.append(timelineNode("li",row.label+": "+(row.count==="—"?"Unavailable":row.count)));
  pv("privacy-reset-feedback").textContent="";
  privacyRenderSharing();
}
function privacyRenderSharing(){
  const count=privacyState.shareCount;
  const status=shareBusy?"Health link creation in progress.":activeShareLink?"A link was created and is visible in Visit Preparation.":
    privacyState.shareFailed?"A creation attempt failed. The remote state could not be confirmed.":
    privacyState.forgotten?"The local link was removed. Previously issued links may still work.":
    privacyState.shareAttempted?"A creation attempt was made in this session.":"No health link creation requested in this session.";
  pv("privacy-share-status").textContent=status;
  pv("privacy-share-count").textContent=count?count+" link"+(count===1?"":"s")+" successfully created in this workspace session.":"No successful link creation recorded in this workspace session.";
  pv("privacy-last-shared").textContent=privacyState.lastSharedAt?
    "Last successful creation: "+new Intl.DateTimeFormat("en-CA",{dateStyle:"medium",timeStyle:"short"}).format(new Date(privacyState.lastSharedAt)):"";
  pv("privacy-forget-link").disabled=!activeShareLink||shareBusy;
  pv("share-forget-link").disabled=!activeShareLink||shareBusy;
  pv("privacy-reset-open").disabled=shareBusy||!summary;
  if(shareBusy)pv("privacy-reset-confirm").hidden=true;
}
function privacyNewRecord(){
  privacyState.shareCount=0;privacyState.shareAttempted=false;privacyState.lastSharedAt=null;
  privacyState.forgotten=false;privacyState.shareFailed=false;
  pv("privacy-reset-confirm").hidden=true;
}
function privacyShareStarted(){
  privacyState.shareAttempted=true;privacyState.shareFailed=false;privacyRenderSharing();
}
function privacyShareSucceeded(){
  privacyState.shareAttempted=true;privacyState.shareCount++;privacyState.lastSharedAt=new Date().toISOString();privacyState.forgotten=false;
  privacyState.shareFailed=false;privacyRenderSharing();
}
function privacyShareFailed(){privacyState.shareFailed=true;privacyRenderSharing();}
function privacyForgetLink(){
  if(shareBusy||!activeShareLink)return;
  resetShare(summary); // clear link/QR, preserve sharing history metadata
  privacyState.forgotten=true;
  pv("share-status").textContent="Local link removed. Previously shared copies may still work.";
  privacyRenderSharing();
}
function privacyResetWorkspace(){
  if(!summary||shareBusy)return;
  // This is a deliberate local reset, not deletion of any FHIR record.
  insightConsentChanged(false);
  loadTimeline(summary);visitLoad(summary);insightLoadRecord(summary);
  if(activeShareLink)privacyForgetLink();
  pv("privacy-reset-confirm").hidden=true;
  pv("privacy-reset-feedback").textContent="Workspace reset. AI consent and temporary clinical previews are cleared, selected results and custom questions removed, and standard visit questions restored. Your connected source record is unchanged.";
  privacyRenderSharing();
  pv("privacy-reset-open").focus();
}
function privacyReadStoredString(raw){
  if(typeof raw!=="string")return null;
  try{const v=JSON.parse(raw);return typeof v==="string"?v:null;}catch(_){return raw;}
}
function privacyOwnsStoredState(key){
  // Only use fallback stored keys whose redirect matches this app page.
  if(!key||key.length>256||key==="SMART_KEY"||key===SESSION_MARKER||key===PRIVACY_SIGNED_OUT)return false;
  try{
    const saved=JSON.parse(sessionStorage.getItem(key)||"null");
    const redirect=new URL(saved?.redirectUri);
    const here=new URL(location.href);
    const path=x=>x.replace(/index\.html$/,"");
    return redirect.origin===here.origin&&path(redirect.pathname)===path(here.pathname);
  }catch(_){return false;}
}
function privacyClearSmartStorage(){
  // The SMART client stores an authorization state by key and a pointer.
  // Never clear the whole origin's sessionStorage (other Pages apps may use it).
  try{
    const pointer=privacyReadStoredString(sessionStorage.getItem("SMART_KEY"));
    const candidates=new Set();
    if(privacyState.smartKey&&privacyState.smartKey!=="SMART_KEY"&&privacyState.smartKey!==SESSION_MARKER&&privacyState.smartKey!==PRIVACY_SIGNED_OUT)candidates.add(privacyState.smartKey);
    const callback=params.get("state");
    for(const key of [pointer,callback])if(privacyOwnsStoredState(key))candidates.add(key);
    for(const key of candidates)sessionStorage.removeItem(key);
    if(candidates.has(pointer))sessionStorage.removeItem("SMART_KEY");
    sessionStorage.removeItem(SESSION_MARKER);
    sessionStorage.setItem(PRIVACY_SIGNED_OUT,"1");
  }catch(_){/* blocked storage: still hide record and leave this page */}
  privacyState.smartKey=null;
}
function privacyInitialize(){
  pv("privacy-forget-link").addEventListener("click",privacyForgetLink);
  pv("share-forget-link").addEventListener("click",privacyForgetLink);
  pv("privacy-reset-open").addEventListener("click",()=>{
    pv("privacy-reset-confirm").hidden=false;pv("privacy-reset-cancel").focus();
  });
  pv("privacy-reset-cancel").addEventListener("click",()=>{
    pv("privacy-reset-confirm").hidden=true;pv("privacy-reset-open").focus();
  });
  pv("privacy-reset-accept").addEventListener("click",privacyResetWorkspace);
}
