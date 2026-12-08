'use client';
import { useEffect, useMemo, useState } from 'react';

type Feature = {id:number;name:string;description:string};
type Profile = {problem:string;target_users:string;core_workflow:string;features:Feature[];synonyms:string[];github_queries:string[]};
type Card = {id:string;source:string;label:string;confidence:string;reason:string;shared:string[];lacking:string[];addons:string[];covered_feature_ids:number[];project:Record<string,any>};
type Matrix = {cards:Card[];counts:Record<string,number>;uncovered_features:string[]};
type Verdict = {addon_clusters:{theme:string;features:string[];seen_in_projects:string[]}[];verdict_direction:string;crowdedness_summary:string;differentiation_strategy:string[]};
type HistoryItem = {id:string;idea:string;mode:string;verdict_direction:string;crowdedness_summary:string;feature_counts:Record<string,number>;top_projects:{title:string;url:string|null;source:string;label:string}[];created_at:string};
type ActivityItem = {id:number;title:string;detail:string;kind:'active'|'done'|'warning'};
type ScreenedItem = {title:string|null;url:string|null;source:'winner'|'github'};
const phases = ['Profile','Search','Review','Verdict'];
const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '';

async function readSse(response:Response,onEvent:(name:string,data:any)=>void){
  if(!response.ok){let detail='Request failed';try{detail=(await response.json()).detail||detail}catch{}throw new Error(detail)}
  const reader=response.body?.getReader();if(!reader)throw new Error('Streaming unavailable');
  const decoder=new TextDecoder();let buffer='';
  while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let boundary;
    while((boundary=buffer.indexOf('\n\n'))>=0){const block=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);const name=block.match(/^event: (.+)$/m)?.[1];const raw=block.match(/^data: (.+)$/m)?.[1];if(name&&raw)onEvent(name,JSON.parse(raw))}}
}

export default function Home(){
  const [mode,setMode]=useState<'hackathon'|'normal'>('hackathon');
  const [idea,setIdea]=useState(''); const [statement,setStatement]=useState(''); const [track,setTrack]=useState('');
  const [token,setToken]=useState(''); const [profile,setProfile]=useState<Profile|null>(null);
  const [phase,setPhase]=useState(0); const [busy,setBusy]=useState(false); const [status,setStatus]=useState('');
  const [matrix,setMatrix]=useState<Matrix|null>(null); const [verdict,setVerdict]=useState<Verdict|null>(null);
  const [coverage,setCoverage]=useState<any>(null); const [partial,setPartial]=useState<string[]>([]);
  const [drawer,setDrawer]=useState<{card:Card;data:any}|null>(null); const [error,setError]=useState('');
  const [authOpen,setAuthOpen]=useState(false); const [googleReady,setGoogleReady]=useState(false);
  const [guestId,setGuestId]=useState(''); const [history,setHistory]=useState<HistoryItem[]>([]);
  const [historyOpen,setHistoryOpen]=useState(false); const [historyRefresh,setHistoryRefresh]=useState(0); const [historyError,setHistoryError]=useState('');
  const [activity,setActivity]=useState<ActivityItem[]>([]); const [processState,setProcessState]=useState<'ready'|'running'|'complete'|'attention'>('ready');
  const [screened,setScreened]=useState<ScreenedItem[]>([]); const [reviewIncomplete,setReviewIncomplete]=useState(false); const [showNoMatchCandidates,setShowNoMatchCandidates]=useState(false);
  const [reviewedCount,setReviewedCount]=useState<number|null>(null);
  function clearAnalysis(){setMatrix(null);setVerdict(null);setCoverage(null);setPartial([]);setDrawer(null);setPhase(0);setStatus('');setError('');}
  function note(title:string,detail='',kind:ActivityItem['kind']='done'){setActivity(items=>[...items.slice(-119),{id:Date.now()+Math.random(),title,detail,kind}])}
  function recordEvent(name:string,data:any){
    if(name==='provider_call_started')note(`${data.role} · ${data.provider}`,`Calling ${data.model} (attempt ${data.attempt})`,'active');
    if(name==='provider_call_succeeded')note(`${data.role} response validated`,`${data.provider} · ${data.model}`);
    if(name==='provider_call_failed')note(`${data.role} call failed`,`${data.provider} · ${data.reason}`,'warning');
    if(name==='provider_retry_wait')note(`${data.role} retry waiting`,`${data.provider} quota window · about ${data.seconds}s`,'warning');
    if(name==='provider_skipped')note(`${data.provider} quota exhausted`,'Skipping unavailable provider for this request','warning');
    if(name==='provider_format_fallback')note(`${data.role} format fallback`,`${data.model} · validated JSON mode`,'active');
    if(name==='profile_started')note('Analyzer started','Understanding problem, users, workflow, features, and search queries','active');
    if(name==='profile_complete')note('Analyzer finished',`${data.features?.length||0} features · ${data.github_queries?.length||0} GitHub queries`);
    if(name==='embedding_started')note('Embedding started',`Encoding idea with ${data.model}`,'active');
    if(name==='embedding_ready')note('Embedding ready',`${data.dimensions} dimensions`);
    if(name==='corpus_search_started')note('Winner search started',data.method,'active');
    if(name==='corpus_search_finished')note('Winner search finished',`${data.count} awarded submissions retrieved${data.partial?' · partial':''}`);
    if(name==='github_search_started')note('GitHub search started',`${data.queries} structured queries · star tiers`,'active');
    if(name==='github_search_finished')note('GitHub search finished',`${data.count} repositories · final star tier ${data.star_tier??'unknown'}${data.partial?' · partial':''}`);
    if(name==='github_retry_started')note('GitHub search broadening',data.reason,'active');
    if(name==='github_retry_finished')note('GitHub retry finished',`${data.count} repositories retained`);
    if(name==='evidence_fetch_started')note('Evidence collection started',`Fetching README or submission text for ${data.count} candidates`,'active');
    if(name==='evidence_fetch_finished')note('Evidence collection finished',`${data.usable} usable documents out of ${data.requested}`);
    if(name==='review_batch_started')note('Reviewer started',`Batch ${data.batch}/${data.total_batches} · ${data.candidates} candidates`,'active');
    if(name==='review_batch_split')note('Reviewer batch resized',`${data.candidates} candidates split for provider capacity`,'warning');
    if(name==='review_batch_finished')note('Reviewer batch finished',`${data.reviewed} candidates reviewed so far`);
    if(name==='review_unavailable')note('Reviewer unavailable',`${data.reviewed_candidates}/${data.screened_candidates} candidates reviewed`,'warning');
    if(name==='review_ready')note('Coverage matrix ready',`${data.cards?.length||0} reviewed matches`);
    if(name==='synthesis_started')note('Synthesizer started',`Comparing ${data.reviewed_cards} evidence cards`,'active');
    if(name==='synthesis_finished')note('Synthesizer finished',data.direction);
    if(name==='synthesis_unavailable')note('Synthesizer unavailable','Evidence cards remain available','warning');
    if(name==='explain_started')note('Explainer started','Reading the README and complete available repository structure','active');
    if(name==='explain_cache_hit')note('Explainer cache hit','Reusing an existing project walkthrough');
    if(name==='explain_complete')note('Explanation ready','Repository walkthrough returned');
    if(name==='complete')note('Analysis complete',data.verdict?.verdict_direction||'Verdict ready');
    if(name==='early_exit')note('Search finished',data.message,'warning');
    if(name==='error')note('Request stopped',data.message,'warning');
  }
  useEffect(()=>{let id=localStorage.getItem('ignis_guest_id');if(!id){id=crypto.randomUUID();localStorage.setItem('ignis_guest_id',id)}setGuestId(id);},[]);
  useEffect(()=>{ if(!clientId)return; const w=window as any; const script=document.createElement('script'); script.src='https://accounts.google.com/gsi/client';script.async=true;script.onload=()=>{w.google?.accounts.id.initialize({client_id:clientId,callback:(r:any)=>{setToken(r.credential);setAuthOpen(false);setHistoryOpen(true)}});setGoogleReady(true)};document.body.appendChild(script);return()=>script.remove();},[]);
  useEffect(()=>{if(authOpen&&googleReady&&!token){const element=document.getElementById('google-signin');if(element){element.innerHTML='';(window as any).google?.accounts.id.renderButton(element,{theme:'outline',size:'large',shape:'pill',text:'continue_with'})}}},[authOpen,googleReady,token]);
  useEffect(()=>{if(!token){setHistory([]);return}const controller=new AbortController();fetch('/api/history',{headers:{Authorization:`Bearer ${token}`},signal:controller.signal}).then(async r=>{if(!r.ok)throw new Error((await r.json()).detail||'Could not load history');return r.json()}).then(data=>{setHistory(data);setHistoryError('')}).catch(e=>{if(e.name!=='AbortError')setHistoryError(e.message)});return()=>controller.abort()},[token,historyRefresh]);
  const headers=useMemo(()=>({'Content-Type':'application/json',...(token?{'Authorization':`Bearer ${token}`}:{'X-Ignis-Guest-ID':guestId})}),[token,guestId]);
  async function requestProfile(){
    clearAnalysis();setScreened([]);setReviewedCount(null);setReviewIncomplete(false);setShowNoMatchCandidates(false);setActivity([]);setProcessState('running');setBusy(true);setStatus('Reading the idea');note('Profile request sent','Waiting for the Analyzer to start','active');
    try{
      const response=await fetch('/api/profile/stream',{method:'POST',headers,body:JSON.stringify({idea,mode,problem_statement:statement,track})});
      let finished=false;
      await readSse(response,(name,data)=>{recordEvent(name,data);if(name==='profile_complete'){setProfile(data);setPhase(0);setStatus('Review the profile, then start search');setProcessState('complete');finished=true}if(name==='error')throw new Error(data.message)});
      if(!finished)throw new Error('Analyzer stream ended before a profile was returned');
    }catch(e:any){setError(e.message);setProcessState('attention');note('Analyzer stopped',e.message,'warning')}finally{setBusy(false)}
  }
  function updateFeature(index:number,key:keyof Feature,value:string){if(!profile)return;setProfile({...profile,features:profile.features.map((f,i)=>i===index?{...f,[key]:value}:f)})}
  async function analyze(){
    if(!profile)return;clearAnalysis();setScreened([]);setReviewedCount(null);setReviewIncomplete(false);setShowNoMatchCandidates(false);setProcessState('running');setBusy(true);setStatus('Connecting to sources');setPhase(1);note('Analysis request sent','Connecting to retrieval sources','active');
    try{
      const response=await fetch('/api/analyze',{method:'POST',headers,body:JSON.stringify({idea,mode,problem_statement:statement,track,profile})});
      await readSse(response,(name,data)=>{
        recordEvent(name,data);
        if(name==='waking_db')setStatus(data.status);
        if(name==='candidates_screened'){setStatus(`Screened ${data.winners} winners and ${data.github} repositories`);setScreened(data.screened||[]);setPartial(data.partial||[]);setPhase(2)}
        if(name==='review_ready'){setMatrix({cards:data.cards,counts:data.counts,uncovered_features:data.uncovered_features});setReviewedCount(data.reviewed_candidates);setStatus('Comparing features');setPhase(3)}
        if(name==='complete'){setVerdict(data.verdict);setMatrix(data.matrix);setCoverage(data.coverage);setPartial(data.partial||[]);setStatus('Analysis complete');setProcessState('complete');if(token)setHistoryRefresh(v=>v+1)}
        if(name==='review_unavailable'){if(data.matrix?.cards?.length)setMatrix(data.matrix);setReviewedCount(data.reviewed_candidates);setReviewIncomplete(true);setError(data.message);setStatus('Review could not finish');setProcessState('attention')}
        if(name==='synthesis_unavailable'){setMatrix(data.matrix);setError(data.message);setStatus('Verdict could not finish');setProcessState('attention')}
        if(name==='early_exit'){setStatus(data.message);setCoverage(data.coverage);setPartial(data.partial||[]);setShowNoMatchCandidates(true);setProcessState('complete')}
        if(name==='error')throw new Error(data.message);
      });
    }catch(e:any){setError(e.message);setReviewIncomplete(true);setProcessState('attention');note('Analysis stopped',e.message,'warning')}finally{setBusy(false)}
  }
  async function openExplain(card:Card){
    setDrawer({card,data:null});const url=card.project.repo_url;
    if(!url){setDrawer({card,data:{error:'This project has no linked GitHub repository.',repository_structure:[],structure_complete:false}});return}
    setProcessState('running');note('Explanation requested',card.project.title||url,'active');
    let context:{repository_structure:string[];structure_complete:boolean}={repository_structure:[],structure_complete:false};
    try{
      const response=await fetch('/api/explain/stream',{method:'POST',headers,body:JSON.stringify({repo_url:url})});
      let finished=false;
      await readSse(response,(name,data)=>{recordEvent(name,data);if(name==='explain_context_ready'){context=data;setDrawer({card,data:{loading:true,...context}})}if(name==='explain_complete'){setDrawer({card,data});setProcessState('complete');finished=true}if(name==='error')throw new Error(data.message)});
      if(!finished)throw new Error('Explainer stream ended before a walkthrough was returned');
    }catch(e:any){setDrawer({card,data:{error:e.message,...context}});setProcessState('attention');note('Explanation stopped',e.message,'warning')}
  }
  function signOut(){(window as any).google?.accounts.id.disableAutoSelect();setToken('');setHistoryOpen(false);setAuthOpen(false)}
  async function deleteAccount(){if(!window.confirm('Delete your Ignis account and saved analysis overviews?'))return;try{const r=await fetch('/api/account',{method:'DELETE',headers});if(!r.ok)throw new Error('Could not delete account');signOut();setProfile(null);clearAnalysis();setStatus('Account deleted');}catch(e:any){setError(e.message)}}
  const winners=matrix?.cards.filter(c=>c.source==='winner')||[];const repos=matrix?.cards.filter(c=>c.source==='github')||[];
  return <main><header className="top"><a className="brand" href="/">✳ <span>IGNIS</span></a><span className="topTag">PRIOR ART INTELLIGENCE</span>{token?<div className="accountActions"><span className="signed">Signed in · Overviews saved</span><button onClick={()=>setHistoryOpen(v=>!v)}>History</button><button onClick={signOut}>Sign out</button><button className="accountDelete" disabled={busy} onClick={deleteAccount}>Delete account</button></div>:<div className="accountActions"><span className="guestBadge">Using Ignis as a guest</span><button className="signinButton" onClick={()=>setAuthOpen(true)}>Sign in / Sign up</button></div>}</header>
    {authOpen&&!token&&<div className="authBackdrop" onClick={()=>setAuthOpen(false)}><section className="authPanel" role="dialog" aria-modal="true" aria-label="Sign in or sign up" onClick={e=>e.stopPropagation()}><button className="authClose" aria-label="Close" onClick={()=>setAuthOpen(false)}>×</button><span className="sectionKicker">OPTIONAL ACCOUNT</span><h2>Sign in or create an account</h2><p>Continue with Google to save an overview of your completed analyses. New users get an account automatically.</p>{clientId?<div id="google-signin" className="googleButton">{!googleReady&&'Loading Google sign-in…'}</div>:<p className="error">Google sign-in is not configured for this local frontend.</p>}<button className="guestContinue" onClick={()=>setAuthOpen(false)}>Continue without an account</button></section></div>}
    <section className="hero"><div className="heroCopy"><div className="eyebrow"><span className="signalDot"/> IGNIS / INTELLIGENCE CONSOLE <span>—</span> SYSTEM ONLINE</div><h1>Build the next.<br/><em>Know the rest.</em></h1><p>Run your idea against awarded hackathon work and live GitHub projects. Trace the evidence, see the overlap, and find your edge.</p><div className="heroMeta"><span><b>01</b> Profile the idea</span><span><b>02</b> Search prior art</span><span><b>03</b> Review evidence</span></div></div><div className="heroOrbit" aria-hidden="true"><span className="orbitCore">✳</span><span className="orbitLabel orbitLabelOne">SIGNAL / 01</span><span className="orbitLabel orbitLabelTwo">EVIDENCE / LIVE</span></div></section>
    <div className="contentLayout"><aside className="processPanel" aria-live="polite"><div className="processHead"><span className="sectionKicker"><span className="signalDot"/> LIVE TRACE</span><span className={`processBadge ${processState}`}>{processState==='ready'?'Ready':processState==='running'?'Running':processState==='complete'?'Complete':'Needs attention'}</span></div><h2>Inside the analysis<span className="panelCursor">_</span></h2><p>Every retrieval step and model call appears here as it happens. Scroll this rail separately.</p><div className="traceDivider"><span>EVENT STREAM</span><span>{String(activity.length).padStart(2,'0')}</span></div>{activity.length===0?<div className="processEmpty">Awaiting input. Describe your idea to start the trace.</div>:<ol className="activityList">{[...activity].reverse().map(item=><li className={item.kind} key={item.id}><strong>{item.title}</strong>{item.detail&&<span>{item.detail}</span>}</li>)}</ol>}<div className="traceFooter"><span className="signalDot"/> {processState==='running'?'Processing request':processState==='attention'?'Provider attention needed':processState==='complete'?'Run complete':'Waiting for request'}</div></aside><div className="contentMain">
    <section className="workspace"><div className="workspaceHead"><div><span className="sectionKicker">01 / START HERE</span><h2>Describe your idea</h2></div><div className="modeToggle"><button className={mode==='hackathon'?'selected':''} disabled={busy} onClick={()=>{setMode('hackathon');setProfile(null);clearAnalysis()}}>Hackathon</button><button className={mode==='normal'?'selected':''} disabled={busy} onClick={()=>{setMode('normal');setProfile(null);clearAnalysis()}}>Normal</button></div></div>
      <label className="fieldLabel">YOUR FINALIZED PROJECT IDEA</label><textarea value={idea} disabled={busy} onChange={e=>{setIdea(e.target.value);setProfile(null);clearAnalysis()}} placeholder="For example: An app that converts lecture videos into flashcards using speech recognition and spaced repetition…" rows={5}/>
      {mode==='hackathon'&&<div className="twoFields"><div><label className="fieldLabel">PROBLEM STATEMENT <span>OPTIONAL</span></label><textarea value={statement} disabled={busy} onChange={e=>{setStatement(e.target.value);setProfile(null);clearAnalysis()}} placeholder="Paste the hackathon problem statement" rows={2}/></div><div><label className="fieldLabel">TRACK <span>OPTIONAL</span></label><input value={track} disabled={busy} onChange={e=>{setTrack(e.target.value);setProfile(null);clearAnalysis()}} placeholder="e.g. Education"/></div></div>}
      {!token&&<div className="notice">You can use every analysis feature as a guest. Your analysis overview will not be saved. <button className="inlineButton" onClick={()=>setAuthOpen(true)}>Sign in or sign up to keep a history.</button></div>}
      <div className="actions"><button className="primary" disabled={busy||idea.trim().length<10} onClick={requestProfile}>{busy&&!profile?'Reading idea…':'Read my idea'} <span>↗</span></button><span>Four bounded AI roles. Sources linked. {token?'Completed analysis overviews are saved to your account.':'Guest analyses are not saved.'}</span></div>
    </section>
    {token&&historyOpen&&<section className="history panel"><div className="historyHeading"><div><span className="sectionKicker">YOUR ACCOUNT</span><h2>Previous analyses</h2></div><button onClick={()=>setHistoryOpen(false)}>Hide history</button></div>{historyError&&<p className="error">{historyError}</p>}{history.length===0&&!historyError?<p className="empty">No completed analyses saved yet. Your next signed-in analysis will appear here.</p>:<div className="historyGrid">{history.map(item=><article className="historyCard" key={item.id}><div className="historyMeta"><span>{item.mode==='hackathon'?'Hackathon':'Normal'}</span><time>{new Date(item.created_at).toLocaleString()}</time></div><h3>{item.idea}</h3><strong>{item.verdict_direction}</strong><p>{item.crowdedness_summary}</p>{item.top_projects.length>0&&<div className="historyLinks">Reviewed: {item.top_projects.map((project,i)=><span key={i}>{project.url?<a href={project.url} target="_blank" rel="noreferrer">{project.title||'Project'}</a>:(project.title||'Project')}{i<item.top_projects.length-1?' · ':''}</span>)}</div>}</article>)}</div>}</section>}
    {profile&&<section className="profile panel"><div className="panelHeading"><span className="sectionKicker">02 / REVIEW PROFILE</span><h2>What Ignis understood</h2><p>Edit any detail before search. This does not use another model call.</p></div><div className="profileGrid"><label>PROBLEM<input disabled={busy} value={profile.problem} onChange={e=>setProfile({...profile,problem:e.target.value})}/></label><label>TARGET USERS<input disabled={busy} value={profile.target_users} onChange={e=>setProfile({...profile,target_users:e.target.value})}/></label></div><label className="editLabel">CORE WORKFLOW<input disabled={busy} value={profile.core_workflow} onChange={e=>setProfile({...profile,core_workflow:e.target.value})}/></label><div className="features"><div className="fieldLabel">NUMBERED FEATURES</div>{profile.features.map((f,i)=><div className="featureEdit" key={i}><b>F{f.id}</b><input disabled={busy} aria-label={`Feature ${f.id} name`} value={f.name} onChange={e=>updateFeature(i,'name',e.target.value)}/><input disabled={busy} aria-label={`Feature ${f.id} description`} value={f.description} onChange={e=>updateFeature(i,'description',e.target.value)}/></div>)}</div><label className="editLabel">KEYWORDS & SYNONYMS<input disabled={busy} value={profile.synonyms.join(', ')} onChange={e=>setProfile({...profile,synonyms:e.target.value.split(',').map(s=>s.trim()).filter(Boolean)})}/></label><label className="editLabel">GITHUB QUERIES <small>4–6, one per line</small><textarea disabled={busy} rows={5} value={profile.github_queries.join('\n')} onChange={e=>setProfile({...profile,github_queries:e.target.value.split('\n').map(s=>s.trim()).filter(Boolean)})}/></label><button className="primary" disabled={busy} onClick={analyze}>{busy?'Analyzing…':'Search prior art'} <span>↗</span></button></section>}
    {((busy&&!!profile)||matrix||coverage||error)&&<section className="results"><div className="resultsTop"><div><span className="sectionKicker">03 / EVIDENCE</span><h2>Analysis</h2></div><div className="progress">{phases.map((p,i)=><div key={p} className={i<=phase?'active':''}><span>{String(i+1).padStart(2,'0')}</span>{p}</div>)}</div></div>{status&&<div className="status">✳ {status}</div>}{error&&<div className="error">{error}</div>}{partial.length>0&&<div className="notice">Partial coverage: {partial.join('; ')}</div>}
      {screened.length>0&&<section className="screenedSection"><h3>Retrieval and review</h3><p>{screened.length} candidates retrieved · {reviewedCount===null?'Reviewer pending':`${reviewedCount} reviewed`} · {matrix?.cards.length??0} evidence-backed matches shown. A retrieved candidate appears as a match only when the Reviewer identifies overlap supported by its README or submission text. {reviewIncomplete?'Review did not finish, so some candidates have no verdict yet.':''}</p><details open={reviewIncomplete||showNoMatchCandidates}><summary>Browse all {screened.length} retrieved candidates</summary><div className="screenedGrid">{screened.map((item,i)=><div className="screenedCard" key={`${item.source}-${i}`}><span>{item.source==='winner'?'Corpus submission':'GitHub repository'}</span>{item.url?<a href={item.url} target="_blank" rel="noreferrer">{item.title||'Untitled project'} ↗</a>:<b>{item.title||'Untitled project'}</b>}</div>)}</div></details></section>}
      {matrix&&matrix.cards.length>0&&<>{mode==='hackathon'&&<ResultSection title="Recognized winners" sub="Past awarded submissions, including honorable mentions" cards={winners} onExplain={openExplain}/>}<ResultSection title="GitHub repositories" sub="Maintained projects from live GitHub search" cards={repos} onExplain={openExplain}/></>}
      {matrix&&<section className="matrix panel"><span className="sectionKicker">COVERAGE MATRIX</span><h2>Where the overlap is</h2><div className="tableWrap"><table><thead><tr><th>FEATURE</th>{matrix.cards.map(c=><th key={c.id}>{c.project.title}<small className="matrixSource">{c.project.evidence_basis} · {c.confidence} confidence</small></th>)}<th>COUNT</th></tr></thead><tbody>{profile?.features.map(f=><tr key={f.id}><td><b>F{f.id}</b> {f.name}</td>{matrix.cards.map(c=><td key={c.id} title={`${c.project.evidence_basis || 'Public source'} · ${c.confidence} confidence · ${c.covered_feature_ids.includes(f.id)?'Mentioned in reviewed evidence':'Not mentioned in reviewed evidence'}`} className={c.covered_feature_ids.includes(f.id)?'yes':'no'}>{c.covered_feature_ids.includes(f.id)?'●':'—'}</td>)}<td>{matrix.counts[f.id]||0}</td></tr>)}</tbody></table></div><p className="matrixFoot">Zero coverage means the feature was not mentioned in the reviewed evidence; it does not prove the feature is absent.</p></section>}
      {verdict&&<section className="verdict panel"><span className="sectionKicker">04 / VERDICT</span><div className="verdictTitle"><h2>{verdict.verdict_direction}</h2><span>{matrix?.cards.filter(c=>c.label==='Strong').length||0} strong matches · {matrix?.uncovered_features.length||0} unaddressed features</span></div><p>{verdict.crowdedness_summary}</p><div className="verdictCols"><div><h3>Suggestions to differentiate</h3><ul>{verdict.differentiation_strategy.map((s,i)=><li key={i}>{s}</li>)}</ul></div><div><h3>Add-ons found</h3>{verdict.addon_clusters.map((c,i)=><div className="cluster" key={i}><b>{c.theme}</b><p>{c.features.join(' · ')}</p><small>Seen in: {c.seen_in_projects.join(', ')}</small></div>)}</div></div></section>}
      {coverage?.corpus&&<p className="sourceFoot">Corpus coverage: {coverage.corpus.winners||0} recognized projects across {coverage.corpus.hackathons||0} hackathons, {coverage.corpus.oldest||'unknown'}–{coverage.corpus.newest||'unknown'}. Dataset attribution and original links appear on each winner card.</p>}
    </section>}
    </div></div>
    {drawer&&<div className="overlay" onClick={()=>setDrawer(null)}><aside className="drawer" onClick={e=>e.stopPropagation()}><button className="close" onClick={()=>setDrawer(null)}>×</button><span className="sectionKicker">REPOSITORY WALKTHROUGH</span><h2>{drawer.card.project.title}</h2>{!drawer.data?<p>Reading the README and repository structure…</p>:<>{drawer.data.loading&&<p>Preparing the README-based walkthrough…</p>}{drawer.data.error&&<div className="error">{drawer.data.error} {drawer.card.project.repo_url&&<button className="inlineButton" onClick={()=>openExplain(drawer.card)}>Retry explanation</button>}</div>}{!drawer.data.loading&&!drawer.data.error&&<><div className="notice">{drawer.data.scope_disclaimer}</div><h3>How the project works</h3><p>{drawer.data.workflow_explanation}</p><h3>Core concepts</h3><ul>{drawer.data.core_concepts.map((x:string,i:number)=><li key={i}>{x}</li>)}</ul><h3>Folder and key file roles</h3><ul>{drawer.data.folder_roles.map((x:string,i:number)=><li key={i}>{x}</li>)}</ul></>}<RepositoryStructure paths={drawer.data.repository_structure||[]} complete={!!drawer.data.structure_complete} repoUrl={drawer.card.project.repo_url||''}/></>}</aside></div>}
    <footer><span>✳ IGNIS</span><p>Evidence from public submissions and GitHub. Your idea and public candidate excerpts are sent to Groq or Google Gemini for analysis. Completed overview history is saved only when you are signed in. Verify licensing and hackathon rules before reusing code.</p></footer>
  </main>;
}
function ResultSection({title,sub,cards,onExplain}:{title:string;sub:string;cards:Card[];onExplain:(c:Card)=>void}){return <section className="cardsSection"><div className="listHeading"><div><h3>{title}</h3><p>{sub}</p></div><span>{cards.length} MATCHES</span></div>{cards.length===0?<p className="empty">No reviewed matches in this source.</p>:<div className="cardGrid">{cards.map(c=><article className="resultCard" key={c.id}><div className="cardMeta"><span className={c.label==='Strong'?'pill strong':'pill'}>{c.label}</span><span>{c.confidence} confidence</span></div><h4>{c.project.title||'Untitled project'}</h4><p className="cardDesc">{c.project.overview||c.project.tagline||'No overview provided.'}</p><p className="reason">{c.reason}</p>{c.project.evidence_excerpt&&<p className="evidence"><b>Evidence from {c.project.evidence_basis||'public source'}:</b> {c.project.evidence_excerpt}</p>}<div className="diff"><div><b>SHARED</b><p>{c.shared.join(' · ')||'None evidenced'}</p></div><div><b>THEIR ADD-ONS</b><p>{c.addons.join(' · ')||'None evidenced'}</p></div><div><b>NOT MENTIONED IN EVIDENCE</b><p>{c.lacking.join(' · ')||'All listed features mentioned'}</p></div></div>{c.project.gap_highlights&&<p className="gap">Stated gaps: {c.project.gap_highlights}</p>}<div className="cardBottom"><div><small>{c.project.award_scope?.startsWith('project-level')?'Listed submission: ':''}{c.project.hackathon_name||c.project.platform||'GitHub'} {c.project.hackathon_date||''}</small>{c.project.award_scope?.startsWith('project-level')&&<small>Award is reported for this project; the awarding event is unverified. Check the Devpost page.</small>}{c.project.stargazers_count&&<small>★ {c.project.stargazers_count.toLocaleString()} · {c.project.license_spdx||'License unknown'}</small>}{c.project.is_copyleft&&<small>Copyleft license: check reuse terms</small>}{c.project.pushed_at&&<small>Last activity: {new Date(c.project.pushed_at).toLocaleDateString()}</small>}{c.project.source&&<small>{c.project.source}</small>}</div><div>{c.project.submission_url&&<a href={c.project.submission_url} target="_blank" rel="noreferrer">Submission ↗</a>}{c.project.repo_url&&<a href={c.project.repo_url} target="_blank" rel="noreferrer">Repository ↗</a>}<button onClick={()=>onExplain(c)}>Explain →</button></div></div></article>)}</div>}</section>}
function structureHint(path:string,isFolder:boolean){
  if(isFolder)return 'Folder';
  const name=path.split('/').pop()!.toLowerCase();
  if(name.startsWith('readme'))return 'Project documentation';
  if(name.startsWith('license')||name.startsWith('licence'))return 'License terms';
  if(name==='dockerfile')return 'Container build instructions';
  if(name==='pyproject.toml'||name==='package.json'||name==='setup.cfg')return 'Project configuration';
  if(name.startsWith('requirements')&&name.endsWith('.txt'))return 'Python dependencies';
  if(name.endsWith('.py'))return 'Python source file';
  if(name.endsWith('.ipynb'))return 'Jupyter notebook';
  if(name.endsWith('.md')||name.endsWith('.rst'))return 'Documentation file';
  if(name.endsWith('.csv'))return 'CSV data file';
  if(name.endsWith('.yml')||name.endsWith('.yaml')||name.endsWith('.toml'))return 'Configuration file';
  return 'Tracked file; purpose not verified';
}
function RepositoryStructure({paths,complete,repoUrl}:{paths:string[];complete:boolean;repoUrl:string}){
  if(!paths.length)return <section className="structureBlock"><h3>Project structure</h3><p>The repository tree is unavailable from GitHub right now.</p></section>;
  const folders=new Set<string>();
  for(const path of paths){const parts=path.split('/');for(let i=1;i<parts.length;i++)folders.add(parts.slice(0,i).join('/'))}
  const groups=new Map<string,string[]>();
  for(const path of paths){const key=path.includes('/')?path.split('/')[0]:'Repository root';if(!groups.has(key))groups.set(key,[]);groups.get(key)!.push(path)}
  return <section className="structureBlock"><h3>Every tracked folder and file</h3><p>{paths.length.toLocaleString()} paths from the GitHub repository tree. {complete?'Complete tree returned by GitHub.':'GitHub returned a partial tree; some paths may be missing.'} Labels below identify file types or conventional names; file contents were not read.</p><div className="structureGroups">{[...groups].map(([group,items])=><details key={group} open={group==='Repository root'}><summary>{group}<span>{items.length}</span></summary><ul>{items.map(path=>{const isFolder=folders.has(path);const href=repoUrl?`${repoUrl}/${isFolder?'tree':'blob'}/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`:'';return <li key={path} style={{paddingLeft:`${Math.min(path.split('/').length-1,8)*12}px`}}><span aria-hidden="true">{isFolder?'▦':'◇'}</span><div>{href?<a href={href} target="_blank" rel="noreferrer"><code>{path}</code></a>:<code>{path}</code>}<small>{structureHint(path,isFolder)}</small></div></li>})}</ul></details>)}</div></section>
}
