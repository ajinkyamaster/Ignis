'use client';
import { useEffect, useMemo, useRef, useState } from 'react';

import { type Profile, type Card, type Matrix, type Verdict, evidenceReport } from '../lib/evidence';
import { readSse } from '../lib/stream';
import { EvidenceExplorer } from '../components/evidence-explorer';
import { LiveConsole } from '../components/live-console';
import { initialTelemetry, beginTelemetry, receiveTelemetry } from '../lib/telemetry';
type ActivityItem = {id:number;time:number;title:string;detail:string;kind:'active'|'done'|'warning'};
type ScreenedItem = {title:string|null;url:string|null;source:'winner'|'github'};
const phases = ['Profile','Search','Review','Verdict'];

export default function Home(){
  const [mode,setMode]=useState<'hackathon'|'normal'>('hackathon');
  const [telemetry,setTelemetry]=useState(()=>initialTelemetry('hackathon'));
  const [idea,setIdea]=useState(''); const [statement,setStatement]=useState(''); const [track,setTrack]=useState('');
  const [profile,setProfile]=useState<Profile|null>(null);
  const [phase,setPhase]=useState(0); const [busy,setBusy]=useState(false); const [status,setStatus]=useState('');
  const [matrix,setMatrix]=useState<Matrix|null>(null); const [verdict,setVerdict]=useState<Verdict|null>(null);
  const [coverage,setCoverage]=useState<any>(null); const [partial,setPartial]=useState<string[]>([]);
  const [drawer,setDrawer]=useState<{card:Card;data:any}|null>(null); const [error,setError]=useState('');
  const [guestId,setGuestId]=useState('');
  const [activity,setActivity]=useState<ActivityItem[]>([]); const [processState,setProcessState]=useState<'ready'|'running'|'complete'|'attention'>('ready');
  const [screened,setScreened]=useState<ScreenedItem[]>([]); const [reviewIncomplete,setReviewIncomplete]=useState(false); const [showNoMatchCandidates,setShowNoMatchCandidates]=useState(false);
  const [reviewedCount,setReviewedCount]=useState<number|null>(null);
  const requestRef=useRef<{controller:AbortController;kind:'profile'|'analysis'|'explain'}|null>(null);
  const [startedAt,setStartedAt]=useState<number|null>(null);
  const [elapsed,setElapsed]=useState(0);
  function startRequest(kind:'profile'|'analysis'|'explain'){
    requestRef.current?.controller.abort();
    setTelemetry(previous=>beginTelemetry(previous,kind,mode,Date.now()));
    const controller=new AbortController();requestRef.current={controller,kind};
    setStartedAt(Date.now());setElapsed(0);setBusy(true);setProcessState('running');
    if(kind!=='explain')requestAnimationFrame(()=>{
      if(requestRef.current?.controller===controller)document.getElementById('live-run')?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});
    });
    return controller;
  }
  function finishRequest(controller:AbortController){if(requestRef.current?.controller===controller){requestRef.current=null;setBusy(false)}}
  function stopRequest(){
    const request=requestRef.current;if(!request)return;
    requestRef.current=null;request.controller.abort();setBusy(false);setProcessState('attention');
    const message='Stopped receiving this request. A provider call already sent may still count toward its quota.';
    if(request.kind==='explain')setDrawer(null);
    else {setStatus('Request stopped');setError(message);if(request.kind==='analysis')setReviewIncomplete(true)}
    setTelemetry(previous=>receiveTelemetry(previous,'request_stopped',{message},Date.now()));
    note('Request stopped',message,'warning');
  }
  function closeExplanation(){if(requestRef.current?.kind==='explain')stopRequest();setDrawer(null)}
  function clearAnalysis(){setMatrix(null);setVerdict(null);setCoverage(null);setPartial([]);setDrawer(null);setPhase(0);setStatus('');setError('');setScreened([]);setReviewedCount(null);setReviewIncomplete(false);setShowNoMatchCandidates(false)}
  function editProfile(next:Profile){clearAnalysis();setProfile(next);setProcessState('ready');setTelemetry(previous=>({...initialTelemetry(mode),stages:{...initialTelemetry(mode).stages,analyzer:{...previous.stages.analyzer,detail:'Profile edited · ready to search'}}}))}
  function downloadReport(){
    if(!profile||!matrix)return;
    const blob=new Blob([evidenceReport({idea,mode,statement,track,profile,matrix,verdict,partial,status,screened:screened.length,reviewed:reviewedCount})],{type:'text/markdown;charset=utf-8'});
    const url=URL.createObjectURL(blob);const anchor=document.createElement('a');
    anchor.href=url;anchor.download='ignis-evidence-report.md';anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function note(title:string,detail='',kind:ActivityItem['kind']='done'){setActivity(items=>[...items.slice(-119),{id:Date.now()+Math.random(),time:Date.now(),title,detail,kind}])}
  function recordEvent(name:string,data:any){
    setTelemetry(previous=>receiveTelemetry(previous,name,data,Date.now()));
    if(name==='provider_call_started')note(`${data.role} · ${data.provider}`,`Calling ${data.model} (attempt ${data.attempt})`,'active');
    if(name==='provider_call_succeeded')note(`${data.role} response validated`,`${data.provider} · ${data.model}`);
    if(name==='provider_call_failed')note(`${data.role} call failed`,`${data.provider} · ${data.reason}`,'warning');
    if(name==='provider_cache_hit')note(`${data.role} cache hit`,'Reused a recent validated response · no model call');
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
  useEffect(()=>{let id=crypto.randomUUID();try{const saved=localStorage.getItem('ignis_guest_id');if(saved)id=saved;else localStorage.setItem('ignis_guest_id',id)}catch{}setGuestId(id);},[]);
  useEffect(()=>()=>requestRef.current?.controller.abort(),[]);
  useEffect(()=>{if(!busy||startedAt===null)return;const timer=setInterval(()=>setElapsed(Math.floor((Date.now()-startedAt)/1000)),1000);return()=>clearInterval(timer)},[busy,startedAt]);
  useEffect(()=>{
    if(!drawer)return;
    const dialog=document.querySelector<HTMLElement>('[aria-modal="true"]');if(!dialog)return;
    const previous=document.activeElement as HTMLElement|null;
    const overflow=document.body.style.overflow;document.body.style.overflow='hidden';
    const focusable=()=>Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), summary, [tabindex="0"], iframe')).filter(element=>element.getClientRects().length>0&&element.tabIndex>=0);
    focusable()[0]?.focus();
    function keydown(event:KeyboardEvent){
      if(event.key==='Escape'){event.preventDefault();closeExplanation()}
      if(event.key!=='Tab')return;
      const elements=focusable(),first=elements[0],last=elements[elements.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
    }
    document.addEventListener('keydown',keydown);
    return()=>{document.body.style.overflow=overflow;document.removeEventListener('keydown',keydown);if(previous?.isConnected)previous.focus()};
  },[!!drawer]);
  const headers=useMemo(()=>({'Content-Type':'application/json','X-Ignis-Guest-ID':guestId}),[guestId]);
  async function requestProfile(){
    const controller=startRequest('profile');setProfile(null);
    clearAnalysis();setScreened([]);setReviewedCount(null);setReviewIncomplete(false);setShowNoMatchCandidates(false);setActivity([]);setProcessState('running');setBusy(true);setStatus('Reading the idea');note('Profile request sent','Waiting for the Analyzer to start','active');
    try{
      const response=await fetch('/api/profile/stream',{method:'POST',headers,signal:controller.signal,body:JSON.stringify({idea,mode,problem_statement:statement,track})});
      let finished=false;
      await readSse(response,(name,data)=>{recordEvent(name,data);if(name==='profile_complete'){setProfile(data);setPhase(0);setStatus('Review the profile, then start search');setProcessState('complete');finished=true}if(name==='error')throw new Error(data.message)},controller.signal);
      if(!finished)throw new Error('Analyzer stream ended before a profile was returned');
    }catch(e:any){if(!controller.signal.aborted){setTelemetry(previous=>receiveTelemetry(previous,'error',{message:e.message},Date.now()));setError(e.message);setStatus('Profile could not finish');setProcessState('attention');note('Analyzer stopped',e.message,'warning')}}finally{finishRequest(controller)}
  }
  function updateFeature(index:number,key:'name'|'description',value:string){if(!profile)return;editProfile({...profile,features:profile.features.map((f,i)=>i===index?{...f,[key]:value}:f)})}
  async function analyze(){
    if(!profile)return;clearAnalysis();setScreened([]);setReviewedCount(null);setReviewIncomplete(false);setShowNoMatchCandidates(false);setProcessState('running');setBusy(true);setStatus('Connecting to sources');setPhase(1);note('Analysis request sent','Connecting to retrieval sources','active');
    const controller=startRequest('analysis');
    try{
      const response=await fetch('/api/analyze',{method:'POST',headers,signal:controller.signal,body:JSON.stringify({idea,mode,problem_statement:statement,track,profile})});
      let finished=false;
      await readSse(response,(name,data)=>{
        recordEvent(name,data);
        if(['complete','review_unavailable','synthesis_unavailable','early_exit'].includes(name))finished=true;
        if(name==='waking_db')setStatus(data.status);
        if(name==='candidates_screened'){setStatus(`Screened ${data.winners} winners and ${data.github} repositories`);setScreened(data.screened||[]);setPartial(data.partial||[]);setPhase(2)}
        if(name==='review_ready'){setMatrix({cards:data.cards,counts:data.counts,uncovered_features:data.uncovered_features});setReviewedCount(data.reviewed_candidates);setStatus('Comparing features');setPhase(3)}
        if(name==='complete'){setVerdict(data.verdict);setMatrix(data.matrix);setCoverage(data.coverage);setPartial(data.partial||[]);setStatus('Analysis complete');setProcessState('complete')}
        if(name==='review_unavailable'){if(data.matrix?.cards?.length)setMatrix(data.matrix);setReviewedCount(data.reviewed_candidates);setReviewIncomplete(true);setError(data.message);setStatus('Review could not finish');setProcessState('attention')}
        if(name==='synthesis_unavailable'){setMatrix(data.matrix);setError(data.message);setStatus('Verdict could not finish');setProcessState('attention')}
        if(name==='early_exit'){setStatus(data.message);setCoverage(data.coverage);setPartial(data.partial||[]);setShowNoMatchCandidates(true);setProcessState('complete')}
        if(name==='error')throw new Error(data.message);
      },controller.signal);
      if(!finished)throw new Error('The connection ended before analysis finished. Any evidence received is preserved below.');
    }catch(e:any){if(!controller.signal.aborted){setTelemetry(previous=>receiveTelemetry(previous,'error',{message:e.message},Date.now()));setError(e.message);setStatus('Analysis interrupted');setReviewIncomplete(true);setProcessState('attention');note('Analysis stopped',e.message,'warning')}}finally{finishRequest(controller)}
  }
  async function openExplain(card:Card){
    setDrawer({card,data:null});const url=card.project.repo_url;
    if(!url){setDrawer({card,data:{error:'This project has no linked GitHub repository.',repository_structure:[],structure_complete:false}});return}
    const controller=startRequest('explain');
    setProcessState('running');note('Explanation requested',card.project.title||url,'active');
    let context:{repository_structure:string[];structure_complete:boolean}={repository_structure:[],structure_complete:false};
    try{
      const response=await fetch('/api/explain/stream',{method:'POST',headers,signal:controller.signal,body:JSON.stringify({repo_url:url})});
      let finished=false;
      await readSse(response,(name,data)=>{recordEvent(name,data);if(name==='explain_context_ready'){context=data;setDrawer({card,data:{loading:true,...context}})}if(name==='explain_complete'){setDrawer({card,data});setProcessState('complete');finished=true}if(name==='error')throw new Error(data.message)},controller.signal);
      if(!finished)throw new Error('Explainer stream ended before a walkthrough was returned');
    }catch(e:any){if(!controller.signal.aborted){setTelemetry(previous=>receiveTelemetry(previous,'error',{message:e.message},Date.now()));setDrawer({card,data:{error:e.message,...context}});setProcessState('attention');note('Explanation stopped',e.message,'warning')}}finally{finishRequest(controller)}
  }
  return <main><header className="top"><a className="brand" href="/">✳ <span>IGNIS</span></a><span className="topTag">PRIOR ART INTELLIGENCE</span><span className="guestBadge">Open demo · no account required</span></header>
    <section className="hero"><div className="heroCopy"><div className="eyebrow"><span className="signalDot"/> IGNIS / INTELLIGENCE CONSOLE <span>—</span> EVIDENCE BEFORE EXECUTION</div><h1>Build the next.<br/><em>Know the rest.</em></h1><p>Run your idea against awarded hackathon work and live GitHub projects. Trace the evidence, see the overlap, and find your edge.</p><a className="heroLaunch" href="#idea-workspace">Find your starting point <span>↗</span></a><div className="heroMeta"><span><b>01</b> Profile the idea</span><span><b>02</b> Search prior art</span><span><b>03</b> Review evidence</span></div></div><div className="heroInstrument" aria-hidden="true"><div className="instrumentRing ringOne"/><div className="instrumentRing ringTwo"/><div className="instrumentRing ringThree"/><span className="instrumentCore">✳</span><span className="instrumentLabel">IGNIS / IDEA OBSERVATORY</span><span className="instrumentCoordinate cOne">IDEA</span><span className="instrumentCoordinate cTwo">EVIDENCE</span><span className="instrumentCoordinate cThree">DIRECTION</span></div></section>
    <div className="contentLayout"><aside className="processPanel" aria-label="Live request trace"><div className="processHead"><span className="sectionKicker"><span className="signalDot"/> LIVE TRACE</span><span role="status" className={`processBadge ${processState}`}>{processState==='ready'?'Ready':processState==='running'?'Running':processState==='complete'?'Complete':'Needs attention'}</span></div><h2>Inside the analysis<span className="panelCursor">_</span></h2><p>Every retrieval step and model call appears here as it happens. Scroll this rail separately.</p><div className="runControls"><span>{startedAt===null?'No request yet':`${Math.floor(elapsed/60)}:${String(elapsed%60).padStart(2,'0')} ${busy?'elapsed':'last request'}`}</span>{busy&&<button onClick={stopRequest}>Stop request ■</button>}</div><div className="traceDivider"><span>EVENT STREAM</span><span>{String(activity.length).padStart(2,'0')}</span></div>{activity.length===0?<div className="processEmpty">Awaiting input. Describe your idea to start the trace.</div>:<ol className="activityList" aria-live="polite" aria-relevant="additions" aria-label="Request events">{[...activity].reverse().map(item=><li className={item.kind} key={item.id}><time className="eventTime">{new Date(item.time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time><strong>{item.title}</strong>{item.detail&&<span>{item.detail}</span>}</li>)}</ol>}<div className="traceFooter"><span className="signalDot"/> {processState==='running'?'Processing request':processState==='attention'?'Request needs attention':processState==='complete'?'Run complete':'Waiting for request'}</div></aside><div className="contentMain">
    <section id="idea-workspace" className="workspace"><div className="workspaceHead"><div><span className="sectionKicker">01 / START HERE</span><h2>Describe your idea</h2></div><div className="modeToggle"><button className={mode==='hackathon'?'selected':''} disabled={busy} onClick={()=>{setMode('hackathon');setProfile(null);clearAnalysis();setTelemetry(initialTelemetry('hackathon'))}}>Hackathon</button><button className={mode==='normal'?'selected':''} disabled={busy} onClick={()=>{setMode('normal');setProfile(null);clearAnalysis();setTelemetry(initialTelemetry('normal'))}}>Normal</button></div></div>
      <label className="fieldLabel" htmlFor="idea">YOUR FINALIZED PROJECT IDEA</label><textarea id="idea" value={idea} disabled={busy} onChange={e=>{setIdea(e.target.value);setProfile(null);clearAnalysis();setTelemetry(initialTelemetry(mode))}} placeholder="For example: An app that converts lecture videos into flashcards using speech recognition and spaced repetition…" rows={5}/>
      {!idea&&<div className="ideaStarters"><span>NEED A STARTING POINT?</span>{[
        {name:'Adaptive retrieval',idea:'An inquiry assistant that answers simple questions directly, retrieves external records only when needed, and checks cited evidence before responding.',track:'AI/ML'},
        {name:'Learning companion',idea:'Turn lecture transcripts into editable flashcards with source timestamps and schedule review sessions using spaced repetition.',track:'Education'},
        {name:'Community repair',idea:'A neighborhood repair exchange that matches broken household items with local volunteers by skill, tracks repairs, and records parts reused.',track:'Sustainability'}
      ].map(sample=><button disabled={busy} key={sample.name} onClick={()=>{setIdea(sample.idea);setTrack(sample.track);setStatement('');setProfile(null);clearAnalysis();setTelemetry(initialTelemetry(mode))}}>{sample.name} ↗</button>)}</div>}
      {mode==='hackathon'&&<div className="twoFields"><div><label className="fieldLabel" htmlFor="problem-statement">PROBLEM STATEMENT <span>OPTIONAL</span></label><textarea id="problem-statement" value={statement} disabled={busy} onChange={e=>{setStatement(e.target.value);setProfile(null);clearAnalysis();setTelemetry(initialTelemetry(mode))}} placeholder="Paste the hackathon problem statement" rows={2}/></div><div><label className="fieldLabel" htmlFor="track">TRACK <span>OPTIONAL</span></label><input id="track" value={track} disabled={busy} onChange={e=>{setTrack(e.target.value);setProfile(null);clearAnalysis();setTelemetry(initialTelemetry(mode))}} placeholder="e.g. Education"/></div></div>}
      <div className="actions"><button className="primary" disabled={busy||idea.trim().length<10} onClick={requestProfile}>{busy&&!profile?'Reading idea…':'Read my idea'} <span>↗</span></button><span>Four bounded AI roles. Sources linked. Download a report to keep your result.</span></div>
    </section>
    <LiveConsole state={telemetry} mode={mode}/>
    {profile&&<section id="search-profile" className="profile panel"><div className="panelHeading"><span className="sectionKicker">02 / REVIEW PROFILE</span><h2>What Ignis understood</h2><p>Edit any detail before search. This does not use another model call.</p></div><div className="profileGrid"><label>PROBLEM<input disabled={busy} value={profile.problem} onChange={e=>editProfile({...profile,problem:e.target.value})}/></label><label>TARGET USERS<input disabled={busy} value={profile.target_users} onChange={e=>editProfile({...profile,target_users:e.target.value})}/></label></div><label className="editLabel">CORE WORKFLOW<input disabled={busy} value={profile.core_workflow} onChange={e=>editProfile({...profile,core_workflow:e.target.value})}/></label><div className="features"><div className="fieldLabel">NUMBERED FEATURES</div>{profile.features.map((f,i)=><div className="featureEdit" key={i}><b>F{f.id}</b><input disabled={busy} aria-label={`Feature ${f.id} name`} value={f.name} onChange={e=>updateFeature(i,'name',e.target.value)}/><input disabled={busy} aria-label={`Feature ${f.id} description`} value={f.description} onChange={e=>updateFeature(i,'description',e.target.value)}/></div>)}</div><label className="editLabel">KEYWORDS & SYNONYMS<input disabled={busy} value={profile.synonyms.join(', ')} onChange={e=>editProfile({...profile,synonyms:e.target.value.split(',').map(s=>s.trim()).filter(Boolean)})}/></label><label className="editLabel">GITHUB QUERIES <small>4–6, one per line</small><textarea disabled={busy} rows={5} value={profile.github_queries.join('\n')} onChange={e=>editProfile({...profile,github_queries:e.target.value.split('\n').map(s=>s.trim()).filter(Boolean)})}/></label><button className="primary" disabled={busy} onClick={analyze}>{busy?'Analyzing…':'Search prior art'} <span>↗</span></button></section>}
    {((busy&&!!profile)||matrix||coverage||error)&&<section id="analysis-results" className="results"><div className="resultsTop"><div><span className="sectionKicker">03 / EVIDENCE</span><h2>Analysis</h2></div>{matrix&&<button className="reportButton" disabled={busy} onClick={downloadReport}>↓ Download evidence report</button>}<div className="progress">{phases.map((p,i)=><div key={p} className={i<=phase?'active':''}><span>{String(i+1).padStart(2,'0')}</span>{p}</div>)}</div></div>{status&&<div className="status">✳ {status}</div>}{error&&<div className="error">{error}</div>}{partial.length>0&&<div className="notice">Partial coverage: {partial.join('; ')}</div>}
      {screened.length>0&&<section className="screenedSection"><h3>Retrieval and review</h3><p>{screened.length} candidates retrieved · {reviewedCount===null?'Reviewer pending':`${reviewedCount} reviewed`} · {matrix?.cards.length??0} evidence-backed matches shown. A retrieved candidate appears as a match only when the Reviewer identifies overlap supported by its README or submission text. {reviewIncomplete?'Review did not finish, so some candidates have no verdict yet.':''}</p><details open={reviewIncomplete||showNoMatchCandidates}><summary>Browse all {screened.length} retrieved candidates</summary><div className="screenedGrid">{screened.map((item,i)=><div className="screenedCard" key={`${item.source}-${i}`}><span>{item.source==='winner'?'Corpus submission':'GitHub repository'}</span>{item.url?<a href={item.url} target="_blank" rel="noreferrer">{item.title||'Untitled project'} ↗</a>:<b>{item.title||'Untitled project'}</b>}</div>)}</div></details></section>}
      {matrix&&matrix.cards.length>0&&<EvidenceExplorer cards={matrix.cards} features={profile?.features||[]} mode={mode} disabled={busy} onExplain={openExplain}/>}
      {matrix&&<section className="matrix panel"><span className="sectionKicker">COVERAGE MATRIX</span><h2>Where the overlap is</h2><div className="tableWrap"><table><thead><tr><th>FEATURE</th>{matrix.cards.map(c=><th key={c.id}>{c.project.title}<small className="matrixSource">{c.project.evidence_basis} · {c.confidence} confidence</small></th>)}<th>COUNT</th></tr></thead><tbody>{profile?.features.map(f=><tr key={f.id}><td><b>F{f.id}</b> {f.name}</td>{matrix.cards.map(c=><td key={c.id} title={`${c.project.evidence_basis || 'Public source'} · ${c.confidence} confidence · ${c.covered_feature_ids.includes(f.id)?'Mentioned in reviewed evidence':'Not mentioned in reviewed evidence'}`} className={c.covered_feature_ids.includes(f.id)?'yes':'no'}>{c.covered_feature_ids.includes(f.id)?'●':'—'}</td>)}<td>{matrix.counts[f.id]||0}</td></tr>)}</tbody></table></div><p className="matrixFoot">Zero coverage means the feature was not mentioned in the reviewed evidence; it does not prove the feature is absent.</p></section>}
      {verdict&&<section className="verdict panel"><span className="sectionKicker">04 / VERDICT</span><div className="verdictTitle"><h2>{verdict.verdict_direction}</h2><span>{matrix?.cards.filter(c=>c.label==='Strong').length||0} strong matches · {matrix?.uncovered_features.length||0} features without evidence</span></div><p>{verdict.crowdedness_summary}</p><div className="verdictCols"><div><h3>Suggestions to differentiate</h3><ul>{verdict.differentiation_strategy.map((s,i)=><li key={i}>{s}</li>)}</ul></div><div><h3>Add-ons found</h3>{verdict.addon_clusters.map((c,i)=><div className="cluster" key={i}><b>{c.theme}</b><p>{c.features.join(' · ')}</p><small>Seen in: {c.seen_in_projects.join(', ')}</small></div>)}</div></div></section>}
      {coverage?.corpus&&<p className="sourceFoot">Corpus coverage: {coverage.corpus.winners||0} recognized projects across {coverage.corpus.hackathons||0} hackathons, {coverage.corpus.oldest||'unknown'}–{coverage.corpus.newest||'unknown'}. Dataset attribution and original links appear on each winner card.</p>}
    </section>}
    </div></div>
    {drawer&&<div className="overlay" onClick={closeExplanation}><aside className="drawer" role="dialog" aria-modal="true" aria-label="Repository walkthrough" onClick={e=>e.stopPropagation()}><button className="close" aria-label="Close walkthrough" onClick={closeExplanation}>×</button><span className="sectionKicker">REPOSITORY WALKTHROUGH</span><h2>{drawer.card.project.title}</h2>{!drawer.data?<p>Reading the README and repository structure…</p>:<>{drawer.data.loading&&<p>Preparing the README and repository structure walkthrough…</p>}{drawer.data.error&&<div className="error">{drawer.data.error} {drawer.card.project.repo_url&&<button disabled={busy} className="inlineButton" onClick={()=>openExplain(drawer.card)}>Retry explanation</button>}</div>}{!drawer.data.loading&&!drawer.data.error&&<><div className="notice">{drawer.data.scope_disclaimer}</div><h3>How the project works</h3><p>{drawer.data.workflow_explanation}</p><h3>Core concepts</h3><ul>{drawer.data.core_concepts.map((x:string,i:number)=><li key={i}>{x}</li>)}</ul><h3>Folder and key file roles</h3><ul>{drawer.data.folder_roles.map((x:string,i:number)=><li key={i}>{x}</li>)}</ul></>}<RepositoryStructure paths={drawer.data.repository_structure||[]} complete={!!drawer.data.structure_complete} repoUrl={drawer.card.project.repo_url||''}/></>}</aside></div>}
    <footer><span>✳ IGNIS</span><p>Evidence from public submissions and GitHub. Your idea and public candidate excerpts are sent to Groq or Google Gemini for analysis. This version does not save new ideas or results; download the report if you want a copy. Verify licensing and hackathon rules before reusing code.</p></footer>
  </main>;
}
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
