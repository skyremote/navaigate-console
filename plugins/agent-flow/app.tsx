import {useEffect,useRef,useState} from "react";
import {definePluginApp,useRpc,useBbNavigate} from "@get-bb/plugin-sdk/app";
import type {rpcContract} from "./server";
import type {Snapshot,State,Agent} from "./model";
import "./flow.css";
const labels:Record<State,string>={working:"Working",waiting:"Waiting",complete:"Complete",error:"Failed",interrupted:"Interrupted",idle:"Idle"};
function useFlow(threadId:string){
 const rpc=useRpc<typeof rpcContract>(), rpcRef=useRef(rpc);rpcRef.current=rpc;
 const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState<string|null>(null),[paused,setPaused]=useState(false);
 useEffect(()=>{let disposed=false,timer:ReturnType<typeof setTimeout>;setError(null);
  async function load(){if(disposed)return;try{const next=await rpcRef.current.call("snapshot",{threadId});if(!disposed){setData(next);setError(null)}}catch(e){if(!disposed)setError(e instanceof Error?e.message:String(e))}finally{if(!disposed&&!paused)timer=setTimeout(()=>{if(document.visibilityState!=="hidden")void load();else timer=setTimeout(()=>void load(),5000)},3000)}}
  if(!paused)void load();return()=>{disposed=true;clearTimeout(timer)};
 },[threadId,paused]);
 return {data,error,paused,setPaused};
}
function Status({value}:{value:State}){return <span className={"af-status af-"+value}><i/>{labels[value]}</span>}
function AgentCard({agent}:{agent:Agent}){return <div className={"af-node af-"+agent.state}><div className="af-node-head"><span className="af-identity">{agent.name.slice(0,1).toUpperCase()}</span><strong>{agent.name}</strong><Status value={agent.state}/></div><p>{agent.brief}</p>{agent.round>1&&<span className="af-round">↶ Round {agent.round} · recorded return to this agent</span>}{agent.result&&<details><summary>Agent report</summary><pre>{agent.result}</pre></details>}</div>}
function AgentBranch({agent,agents,depth=0}:{agent:Agent,agents:Agent[],depth?:number}){const children=depth<5?agents.filter(a=>a.parentId===agent.id&&a.id!==agent.id):[];return <div className="af-branch"><svg className={"af-branch-wire af-wire af-"+agent.state} viewBox="0 0 24 48" aria-hidden="true"><path d="M0 0 V24 H24"/>{agent.state==="working"&&<path className="af-signal" d="M0 0 V24 H24"/>}{agent.state==="complete"&&<path className="af-return" d="M24 24 H0 V0"/>}</svg><AgentCard agent={agent}/>{children.length>0&&<div className="af-children">{children.map(a=><AgentBranch agent={a} agents={agents} depth={depth+1} key={a.id}/>)}</div>}</div>}
function Flow({threadId}:{threadId:string}){
 const {data:rawData,error,paused,setPaused}=useFlow(threadId),[view,setView]=useState<"conversation"|"flow">("flow"),[motion,setMotion]=useState(true);
 const data=rawData?.threadId===threadId?rawData:null;
 const [all,setAll]=useState(false);const visible=data?.events.slice(all?0:-8)??[];
 return <section className={"af-root "+(!motion||paused||error?"af-still":"")} aria-label="Live agent flow"><div className="af-heading"><div><h3>Agent flow</h3><span className="af-sub">{error?"Connection interrupted":paused?"Updates paused":"Recorded activity · refreshes every 3 seconds"}</span></div>{data&&<Status value={data.state}/>}</div>
 <div className="af-toolbar"><div className="af-tabs"><button aria-pressed={view==="conversation"} onClick={()=>setView("conversation")}>Conversation</button><button aria-pressed={view==="flow"} onClick={()=>setView("flow")}>Flow</button></div><div className="af-controls"><button aria-pressed={!motion} onClick={()=>setMotion(!motion)} title="Toggle animation">Motion {motion?"on":"off"}</button><button onClick={()=>setPaused(!paused)}>{paused?"Resume":"Pause"}</button></div></div>
 {error&&<p role="alert" className="af-error">{error} · {data?"Showing the last received state.":"Activity could not be loaded."}</p>}
 {!data&&!error&&<div className="af-empty" role="status">Loading this thread’s activity…</div>}
 {data&&<><div className="af-request"><span className="af-sub">Latest request</span><p>{data.request}</p></div>
 {view==="conversation"?<div className="af-timeline">{visible.map(e=><article className={"af-event af-"+e.state} key={e.id}><span className="af-event-dot"/><div className="af-event-head"><strong>{e.actor}</strong><span>{e.kind==="delegation"?"Delegated work":e.kind==="message"?"Update":"Activity"}</span><Status value={e.state}/></div><p>{e.label}</p>{e.detail&&e.detail!==e.label&&<details><summary>Show details</summary><pre>{e.detail}</pre></details>}</article>)}{data.events.length===0&&<p className="af-empty">Waiting for recorded activity.</p>}{data.events.length>8&&<button className="af-more" onClick={()=>setAll(!all)}>{all?"Show recent activity":"Show all "+data.events.length+" events"}</button>}</div>:
 <div className="af-graph"><div className={"af-lead af-node af-"+data.state}><div className="af-node-head"><span className="af-identity">L</span><strong>Lead agent</strong><Status value={data.state}/></div><p>{data.events.at(-1)?.label||data.title}</p></div>
 {data.agents.length>0?<><div className="af-wires" aria-hidden="true"><svg viewBox="0 0 800 84" preserveAspectRatio="none"><g className={"af-wire af-"+data.state}><path d="M400 0 V42 H12 V84"/>{data.state==="working"&&<path className="af-signal" d="M400 0 V42 H12 V84"/>}</g></svg><span>Delegate · work · report back</span></div><div className="af-agents">{data.agents.filter(a=>!a.parentId||!data.agents.some(p=>p.id===a.parentId)).map(a=><AgentBranch agent={a} agents={data.agents} key={a.id}/>)}</div></>:<div className="af-direct"><span className={"af-orbit af-"+data.state} aria-hidden="true"><i/><i/><i/></span><p>The lead is working directly.</p><span className="af-sub">Delegations will branch here when recorded.</span></div>}
 <div className="af-recent"><span className="af-sub">Latest activity</span>{data.events.slice(-3).map(e=><p key={e.id}><span className={"af-mini-dot af-"+e.state}/>{e.label}</p>)}</div></div>}
 {data.notes.map(n=><p className="af-note" key={n}>{n}</p>)}<div className="af-footer"><span>{data.agents.length} recorded agents · {data.events.length} events</span><span>{paused?"Paused":error?"Reconnecting":"Live"}</span></div></>}
 </section>
}
function Header({threadId}:{threadId:string}){const nav=useBbNavigate();return <button className="af-header-button" onClick={()=>nav.openThreadPanel({actionId:"activity",title:"Agent flow"})} aria-label="Open agent flow">⌘ <span>Agent flow</span></button>}
export default definePluginApp(app=>{
 app.slots.messageDirective({id:"agent-flow",component:({message})=><Flow threadId={message.threadId}/>});
 app.slots.threadPanelAction({id:"activity",title:"Agent flow",icon:"GitBranch",component:({threadId})=><div className="af-panel"><Flow threadId={threadId}/></div>,run:({openPanel})=>{openPanel({title:"Agent flow"})}});
 app.slots.experimental_threadHeaderAction({id:"flow",title:"Agent flow",component:Header});
});
