import React,{useEffect,useState} from 'react';
import {ArrowLeft,ArrowRight,Building2,CheckCircle2,Clock3,LayoutGrid,ListTodo,Plus,RefreshCw,Search,ShieldCheck,Users,Video,AlertCircle} from 'lucide-react';
import {workflowStage,workflowStages,canWork,currentPublication,type WorkflowListing,type WorkflowAction,type Brief,type MaterialKind,type WorkflowStage} from '../../workflow/model';
import {MatchReview,type WorkflowLinkChoices} from './MatchReview';
import {BriefEditor,BriefPanel} from './BriefPanel';
import {AutomationPanel} from './AutomationPanel';
import {productionActive} from '../../workflow/production';
import {MaterialsPanel} from './MaterialsPanel';
import {PlatformsPanel} from './PlatformsPanel';
import {ReportPanel} from './ReportPanel';
import {Badge,roleLabels,timeLabel,type WorkflowSession} from './shared';
import './workflow.css';

const stageTone:Record<WorkflowStage,string>={'Briefing':'slate','Production':'blue','Publishing':'indigo','Owner update':'green','Owner informed':'green','On hold':'red'};
const stageOwners:Record<WorkflowStage,string>={'Briefing':'Eypa','Production':'Automation / Luqman','Publishing':'Muz','Owner update':'Eypa','Owner informed':'Complete','On hold':'Eypa'};
function hasTask(w:WorkflowListing,user:WorkflowSession['effective']){
  const stage=workflowStage(w);if(user.role==='super_admin')return stage!=='Owner informed';
  if(productionActive(w))return false;
  if(canWork(user,w,'coordinator')&&(['Briefing','On hold','Owner update'].includes(stage)||w.brief.tasks.some(t=>!t.done)))return true;
  if(canWork(user,w,'producer')&&w.handedOffAt&&w.brief.permission&&(w.materials.some(m=>!m.replacedBy&&!m.archivedAt&&['draft','changes'].includes(m.review)&&!m.original)||stage==='Production'||w.destinations.some(d=>d.channelId==='tiktok'&&!d.approval)))return true;
  return canWork(user,w,'publisher')&&w.brief.permission&&(w.destinations.some(d=>d.approval&&!currentPublication(d))||w.materials.some(m=>!m.original&&!m.replacedBy&&!m.archivedAt&&['submitted','approved'].includes(m.review)));
}
export default function WorkflowApp(){
  const [session,setSession]=useState<WorkflowSession|null>(null),[listings,setListings]=useState<WorkflowListing[]>([]),[selectedId,setSelectedId]=useState<string|null>(null),[tab,setTab]=useState('Brief'),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[dirtyForms,setDirtyForms]=useState<Record<string,boolean>>({}),[notice,setNotice]=useState<{error:boolean;text:string}|null>(null),[search,setSearch]=useState(''),[mine,setMine]=useState(false);
  const [linkChoices,setLinkChoices]=useState<WorkflowLinkChoices>({}),[matchReview,setMatchReview]=useState<any>(null);
  const selected=listings.find(w=>w.id===selectedId);
  const [panelRevision,setPanelRevision]=useState(0);
  const dirty=Object.values(dirtyForms).some(Boolean);
  const setDirty=(value:boolean,key='panel')=>setDirtyForms(forms=>({...forms,[key]:value}));
  const clearDirty=()=>setDirtyForms({});
  async function request(path:string,body?:unknown,options?:RequestInit){
    const r=await fetch('/api/workflow'+path,{...options,method:options?.method||(body===undefined?'GET':'POST'),headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),'X-Workflow-CSRF':session?.csrf||'',...options?.headers},body:options?.body??(body===undefined?undefined:JSON.stringify(body))});
    if(!r.headers.get('content-type')?.includes('application/json'))throw new Error('The workflow service is unavailable. Refresh and try again.');
    const data=await r.json();if(!r.ok)throw Object.assign(new Error(data.error||'Unable to save your change.'),{details:data});return data;
  }
  useEffect(()=>{void(async()=>{try{const s=await request('/session');setSession(s);setListings((await request('/listings')).listings);const id=new URLSearchParams(window.location.search).get('id');if(id)setSelectedId(id);}catch(e){setNotice({error:true,text:(e as Error).message});}finally{setLoading(false);}})();},[]);
  const hasRunningJobs=listings.some(productionActive);
  useEffect(()=>{
    if(!session||busy||dirty||!hasRunningJobs)return;
    let stopped=false,inFlight=false;
    const versions=new Map(listings.map(({id,version})=>[id,version]));
    const timer=setInterval(async()=>{
      if(inFlight||document.hidden)return;
      inFlight=true;
      try{
        const {revisions}=await request('/listing-revisions') as {revisions:Array<Pick<WorkflowListing,'id'|'version'>>};
        if(stopped)return;
        if(revisions.length===versions.size&&revisions.every(({id,version})=>versions.get(id)===version))return;
        const data=await request('/listings');
        if(!stopped)setListings(data.listings);
      }catch{
        if(!stopped)setNotice({error:true,text:'Progress could not refresh. The worker continues independently; use Refresh to reconnect.'});
      }finally{inFlight=false;}
    },3000);
    return ()=>{stopped=true;clearInterval(timer);};
  },[session,busy,dirty,hasRunningJobs,listings]);
  const leaveDraft=()=>!dirty||window.confirm('You have unsaved changes in this view. Discard them and continue?');
  function navigate(id:string|null,nextTab='Brief'){if(!leaveDraft())return;setSelectedId(id);setTab(nextTab);setMatchReview(null);setLinkChoices({});clearDirty();setNotice(null);window.scrollTo({top:0});}
  async function openExisting(id:string){if(!leaveDraft())return;setBusy(true);try{const rows=(await request('/listings')).listings as WorkflowListing[];setListings(rows);if(!rows.some(w=>w.id===id))throw new Error('This workflow is no longer available. Return to the board and refresh.');setSelectedId(id);setTab('Brief');setMatchReview(null);setLinkChoices({});clearDirty();setNotice(null);window.scrollTo({top:0});}catch(e){setNotice({error:true,text:(e as Error).message});}finally{setBusy(false);}}
  async function refresh(){if(!leaveDraft())return;setBusy(true);try{setListings((await request('/listings')).listings);setPanelRevision(value=>value+1);clearDirty();setNotice({error:false,text:'Workflow refreshed.'});}catch(e){setNotice({error:true,text:(e as Error).message});}finally{setBusy(false);}}
  async function switchUser(id:number){if(!leaveDraft())return;const target=session?.users.find(u=>u.id===id);setTab(['publisher','reviewer'].includes(target?.role||'')?'Platforms':'Brief');setBusy(true);try{const s=await request('/switch',{userId:id});setSession(s);clearDirty();setNotice({error:false,text:`Viewing as ${s.effective.name}. Actions use ${roleLabels[s.effective.role]} permissions.`});}catch(e){setNotice({error:true,text:(e as Error).message});}finally{setBusy(false);}}
  function update(w:WorkflowListing){setListings(rows=>rows.some(x=>x.id===w.id)?rows.map(x=>x.id===w.id?w:x):[w,...rows]);}
  async function action(a:WorkflowAction){if(!selected||busy)return false;setBusy(true);setNotice(null);try{const data=await request(`/listings/${selected.id}/actions`,{version:selected.version,action:a});update(data.listing);setNotice({error:false,text:data.listing.events[0].message.split('\n')[0]});return true;}catch(e){setNotice({error:true,text:(e as Error).message});return false;}finally{setBusy(false);}}
  async function upload(file:File,fields:{kind:MaterialKind;title:string;original:boolean;replacesId?:string}){
    if(!selected||busy)return false;setBusy(true);setNotice(null);
    try{if(file.size>30*1024*1024)throw new Error('Use a file under 30 MB.');const query=new URLSearchParams({version:String(selected.version),kind:fields.kind,title:fields.title,original:String(fields.original),...(fields.replacesId?{replacesId:fields.replacesId}:{})});
      const data=await request(`/listings/${selected.id}/files?${query}`,undefined,{method:'POST',headers:{'Content-Type':file.type||'application/octet-stream'},body:file});update(data.listing);setNotice({error:false,text:session?.localPreview?'Material saved in the local bucket.':'Material saved in private storage.'});return true;
    }catch(e){setNotice({error:true,text:(e as Error).message});return false;}finally{setBusy(false);}
  }
  async function uploadMany(files:File[]){
    if(!selected||busy)return 0;setBusy(true);setNotice(null);let count=0,current=selected;
    try{for(const file of files){if(file.size>30*1024*1024)throw new Error(`${file.name} exceeds 30 MB.`);const query=new URLSearchParams({version:String(current.version),kind:'photo',title:file.name.slice(0,200),original:'true'});const data=await request(`/listings/${current.id}/files?${query}`,undefined,{method:'POST',headers:{'Content-Type':file.type||'application/octet-stream'},body:file});current=data.listing;update(current);count++;}setNotice({error:false,text:`Saved ${count} original photos.`});}catch(e){setNotice({error:true,text:(e as Error).message});}finally{setBusy(false);}return count;
  }
  async function generateBrowserPackage(posters:Array<{file:File;title:string}>,copies:string[]){
    if(!selected||busy)return false;setBusy(true);setNotice(null);let current=selected;
    try{
      for(const poster of posters){
        const old=current.materials.find(m=>m.by==='Automation'&&m.kind==='poster'&&m.title===poster.title&&!m.replacedBy&&!m.archivedAt);
        const query=new URLSearchParams({version:String(current.version),kind:'poster',title:poster.title,original:'false',generated:'true',...(old?{replacesId:old.id}:{})});
        const data=await request(`/listings/${current.id}/files?${query}`,undefined,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:poster.file});current=data.listing;update(current);
      }
      const titles=['Portal listing copy','Social media caption','WhatsApp listing copy'];
      for(const [index,text] of copies.entries()){
        const old=current.materials.find(m=>m.by==='Automation'&&m.kind==='copy'&&m.title===titles[index]&&!m.replacedBy&&!m.archivedAt);
        const data=await request(`/listings/${current.id}/actions`,{version:current.version,action:{type:'addGeneratedCopy',title:titles[index],text,replacesId:old?.id}});current=data.listing;update(current);
      }
      setNotice({error:false,text:'Generated portrait and square posters plus 3 copy formats. They are ready for Muz to select platforms.'});return true;
    }catch(e){setNotice({error:true,text:`Some materials may already be saved. ${ (e as Error).message }`});return false;}finally{setBusy(false);}
  }
  async function create(brief:Brief){setBusy(true);try{const data=await request('/listings',{brief,links:linkChoices});update(data.listing);setSelectedId(data.listing.id);setTab('Production');clearDirty();setNotice({error:false,text:'Listing workflow saved. Add original photos under Production; confirm permission and facts in Brief before generating.'});return true;}catch(e){setMatchReview((e as any).details||null);setNotice({error:true,text:(e as Error).message});return false;}finally{setBusy(false);}}
  if(loading)return <div className="wf-app wf-loading"><Building2 size={32}/><p>Opening your workflow…</p></div>;
  if(!session)return <div className="wf-app wf-loading"><AlertCircle size={32}/><h1>Workflow unavailable</h1><p>{notice?.text}</p><a href="/">Return to tracker</a></div>;
  const filtered=listings.filter(w=>(!mine||hasTask(w,session.effective))&&`${w.brief.reference} ${w.brief.property} ${w.brief.location}`.toLowerCase().includes(search.toLowerCase()));
  const productionCount=listings.filter(w=>workflowStage(w)==='Production').length;
  const publishCount=listings.filter(w=>w.brief.permission&&w.destinations.some(d=>d.approval&&!currentPublication(d))).length;
  const ownerCount=listings.filter(w=>workflowStage(w)==='Owner update').length;
  const blockedCount=listings.filter(w=>workflowStage(w)==='On hold'||w.destinations.some(d=>d.blocked)||w.brief.tasks.some(t=>!t.done)).length;
  const taskCount=listings.filter(w=>hasTask(w,session.effective)).length;
  const panelProps=selected?{listing:selected,session,busy,onAction:action,onDirty:setDirty,onUpload:upload,onUploadMany:uploadMany,onGeneratePackage:generateBrowserPackage}:null;
  return <div className="wf-app">
    <header className="wf-topbar"><a href="/" className="wf-brand"><span><Building2 size={22}/></span><div>Property Listing Tracker<small>Marketing workspace</small></div></a><div className="wf-topbar-links"><a href="/">Listing sheets</a><span className="wf-local-pill">{session.localPreview?'Local preview · sample data':'Connected to listing sheets'}</span></div></header>
    <div className="wf-identity"><div className="wf-identity-copy"><ShieldCheck size={19}/><div><strong>{session.actual.name} · {roleLabels[session.actual.role]}</strong><span>{session.effective.id!==session.actual.id?`Acting as ${session.effective.name} · signed in as ${session.actual.name}`:session.actual.role==='super_admin'?'Choose a teammate to view their workflow and permissions.':'Your assigned tasks and listing progress are shown here.'}</span></div></div>
      {session.actual.role==='super_admin'&&<div className="wf-switch"><label htmlFor="workflow-user">View as</label><select id="workflow-user" value={session.effective.id} disabled={busy} onChange={e=>switchUser(Number(e.target.value))}>{session.users.map(u=><option key={u.id} value={u.id}>{u.name} — {roleLabels[u.role]}</option>)}</select>{session.effective.id!==session.actual.id&&<button className="wf-button" disabled={busy} onClick={()=>switchUser(session.actual.id)}>Return to {session.actual.name}</button>}</div>}
    </div>
    <main className="wf-main">
      {!selectedId&&<>
        <div className="wf-page-heading"><div><p className="wf-eyebrow">OWNER → PRODUCTION → PUBLISHING → OWNER UPDATE</p><h1>Listing workflow</h1><p>Every handoff, prepared asset, publication and owner update in one place.</p></div><div className="wf-heading-actions"><button className="wf-button" onClick={refresh} disabled={busy} aria-label="Refresh workflow"><RefreshCw size={16}/></button>{['super_admin','coordinator'].includes(session.effective.role)&&<button className="wf-button wf-primary" onClick={()=>navigate('new')}><Plus size={17}/> New listing workflow</button>}</div></div>
        <div className="wf-metrics">{[{label:'In production',value:productionCount,icon:<CheckCircle2/>,color:'blue'},{label:'Ready to publish',value:publishCount,icon:<ArrowRight/>,color:'indigo'},{label:'Ready for owner',value:ownerCount,icon:<Users/>,color:'green'},{label:'Need attention',value:blockedCount,icon:<Clock3/>,color:'red'}].map(m=><div className="wf-metric" key={m.label}><span className={`wf-metric-icon wf-badge-${m.color}`}>{m.icon}</span><div><strong>{m.value}</strong><span>{m.label}</span></div></div>)}</div>
        <div className="wf-board-toolbar"><div className="wf-segments"><button className={!mine?'active':''} onClick={()=>setMine(false)}><LayoutGrid size={16}/> All listings <span>{listings.length}</span></button><button className={mine?'active':''} onClick={()=>setMine(true)}><ListTodo size={16}/> My tasks <span>{taskCount}</span></button></div><label className="wf-search"><Search size={16}/><input aria-label="Search workflows" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search property or reference…"/></label></div>
        <div className="wf-board" aria-label="Workflow board">{workflowStages.filter(s=>s!=='On hold'||filtered.some(w=>workflowStage(w)===s)).map(stage=>{const rows=filtered.filter(w=>workflowStage(w)===stage);return <section className={`wf-column wf-column-${stageTone[stage]}`} key={stage}><div className="wf-column-heading"><h2><i/>{stage}</h2><span>{rows.length}</span></div><p className="wf-column-owner">{stageOwners[stage]}</p><div className="wf-card-stack">{rows.map(w=>{const ready=w.destinations.filter(d=>d.approval&&!currentPublication(d)).length,published=w.destinations.filter(d=>currentPublication(d)).length;return <button className="wf-listing-card" key={w.id} onClick={()=>navigate(w.id,session.effective.role==='publisher'?'Platforms':'Brief')}><div className="wf-card-top"><Badge tone={w.brief.category==='Rental'?'blue':'slate'}>{w.brief.category}</Badge><span>↗</span></div><h3>{w.brief.property}</h3><p>{w.brief.location||'Location pending'}</p><code>{w.brief.reference}</code><div className="wf-card-badges">{w.materials.some(m=>!m.replacedBy&&!m.archivedAt&&m.review==='approved'&&!m.original)&&<Badge tone="green">Ready for Muz</Badge>}{ready>0&&<Badge tone="indigo">{ready} ready to publish</Badge>}{w.destinations.some(d=>d.channelId==='tiktok'&&!d.approval)&&<Badge tone="slate"><Video size={12}/> Video pending</Badge>}</div>{w.destinations.length>0&&<div className="wf-card-progress"><div><span style={{width:`${published/w.destinations.length*100}%`}}/></div><small>{published}/{w.destinations.length} destinations completed</small></div>}<div className="wf-card-foot"><span>{stageOwners[stage]}</span><small>{timeLabel(w.updatedAt)}</small></div></button>;})}{!rows.length&&<div className="wf-column-empty">No listings here</div>}</div></section>;})}</div>
        {session.localPreview&&<p className="wf-preview-note">Try Sample Jelutong Suites to see partial approval: Facebook is ready to publish while TikTok is waiting for video. Uploaded files and changes are saved on this computer.</p>}
      </>}
      {selectedId==='new'&&<><button className="wf-back" onClick={()=>navigate(null)}><ArrowLeft size={16}/> Workflow board</button><div className="wf-page-heading"><div><h1>New listing workflow</h1><p>Start with Eypa's owner briefing or enter the details.</p></div></div>{matchReview&&<MatchReview review={matchReview} value={linkChoices} busy={busy} onChange={v=>{setLinkChoices(v);setDirty(true);}} onOpen={openExisting}/>}<BriefEditor editable busy={busy} create onSave={create} onDirty={setDirty}/></>}
      {selectedId&&selectedId!=='new'&&!selected&&<div className="wf-panel"><h2>Workflow not found</h2><p>It may have been removed or changed since this view loaded.</p><button className="wf-button" onClick={()=>navigate(null)}>Return to workflow board</button></div>}
      {selected&&panelProps&&<>
        <div className="wf-detail-navigation"><button className="wf-back" onClick={()=>navigate(null)}><ArrowLeft size={16}/> Workflow board</button><button className="wf-button" onClick={refresh} disabled={busy}><RefreshCw size={14}/> Refresh</button></div>
        <div className="wf-page-heading wf-detail-heading"><div><p className="wf-eyebrow">{selected.brief.reference} · {selected.brief.category}</p><h1>{selected.brief.property}</h1><p>{selected.brief.location||'Location pending'}{selected.brief.price&&' · '+selected.brief.price}</p></div><div className="wf-detail-review-actions"><Badge tone={stageTone[workflowStage(selected)]}>{workflowStage(selected)}</Badge>{session.effective.role==='publisher'&&tab!=='Platforms'&&<button className="wf-button wf-primary" disabled={busy} onClick={()=>{if(leaveDraft()){clearDirty();setTab('Platforms');}}}><CheckCircle2 size={16}/> Choose platforms</button>}</div></div>
        <div className="wf-stages-strip">{[{name:'Owner confirmation',person:'Eypa',done:!!selected.handedOffAt},{name:selected.production?'Automatic production':'Prepare materials',person:selected.production?'Automation':'Luqman',done:selected.materials.some(m=>!m.replacedBy&&!m.archivedAt&&!m.original&&m.review==='approved')},{name:'Platform selection & publishing',person:'Muz',done:selected.destinations.length>0&&selected.destinations.every(d=>currentPublication(d))},{name:'Owner informed',person:'Eypa',done:workflowStage(selected)==='Owner informed'}].map((s,i)=><div key={s.name} className={s.done?'done':''}><span>{s.done?<CheckCircle2 size={18}/>:i+1}</span><div><strong>{s.name}</strong><small>{s.person}</small></div></div>)}</div>
        {selected.links&&<div className="wf-callout"><CheckCircle2 size={20}/><div><strong>Connected listing records</strong><p><a className="wf-text-link" href={`/?ownerId=${selected.links.ownerId}`}>Master Owner #{selected.links.ownerId}</a>{selected.links.listingId&&<> · <a className="wf-text-link" href={`/?listingId=${selected.links.listingId}`}>{selected.links.category} #{selected.links.listingId}</a></>}</p><p>Saved workflow details update these records. Missing details stay pending.</p></div></div>}
        {!selected.brief.permission&&<p className="wf-error">Owner permission is pending or withdrawn. Publishing is paused.</p>}
        <nav className="wf-tabs" aria-label="Listing workflow sections">{['Brief','Production','Materials','Platforms','Owner report','Activity'].map(t=><button key={t} disabled={busy} aria-current={tab===t?'page':undefined} onClick={()=>{if(leaveDraft()){clearDirty();setTab(t);setNotice(null);}}}>{t}{t==='Materials'&&selected.materials.some(m=>m.review==='submitted'&&!m.replacedBy&&!m.archivedAt)&&<span className="wf-tab-dot"/>}</button>)}</nav>
        <div className="wf-tab-body" key={`${selected.id}-${session.effective.id}-${tab}-${panelRevision}`}>
          {tab==='Brief'&&<BriefPanel {...panelProps}/>}{tab==='Production'&&<AutomationPanel {...panelProps}/>}{tab==='Materials'&&<MaterialsPanel {...panelProps}/>}{tab==='Platforms'&&<PlatformsPanel {...panelProps}/>}{tab==='Owner report'&&<ReportPanel {...panelProps}/>}
          {tab==='Activity'&&<div className="wf-panel"><h3>Activity timeline</h3><p className="wf-hint">Every action records the person performing the work and the original signed-in session.</p><ol className="wf-timeline">{selected.events.map(e=><li key={e.id}><i/><div><strong>{e.message}</strong><p>{e.effectiveName}{e.actualName!==e.effectiveName?` · ${e.actualName} acting as ${e.effectiveName}`:''}</p><time>{timeLabel(e.at)}</time></div></li>)}</ol></div>}
        </div>
      </>}
    </main>
    {notice&&<div className={`wf-toast ${notice.error?'wf-toast-error':''}`} role={notice.error?'alert':'status'}><span>{notice.error?<AlertCircle size={20}/>:<CheckCircle2 size={20}/>}</span><p>{notice.text}</p><button aria-label="Dismiss message" onClick={()=>setNotice(null)}>×</button></div>}
  </div>;
}
