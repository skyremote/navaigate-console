import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { snapshotSchema, project, flatten, state, clip, type Snapshot } from "./model";
export const rpcContract=defineRpcContract({snapshot:{input:z.object({threadId:z.string().regex(/^thr_[a-zA-Z0-9_-]+$/)}),output:snapshotSchema}});
export default function plugin(bb:BbPluginApi){
 async function snapshot(threadId:string):Promise<Snapshot>{
  const [thread,timeline,children]=await Promise.all([bb.sdk.threads.get({threadId}),bb.sdk.threads.timeline({threadId,includeNestedRows:"true",segmentLimit:"6"}),bb.sdk.threads.list({parentThreadId:threadId,includeHidden:true,limit:25})]);
  const rows=flatten(timeline.rows), lastUser=rows.filter(r=>r.kind==="conversation"&&r.role==="user").sort((a,b)=>a.sourceSeqEnd-b.sourceSeqEnd).at(-1);
  const turnId=rows.filter(r=>r.turnId!==null).sort((a,b)=>a.sourceSeqEnd-b.sourceSeqEnd).at(-1)?.turnId??null;
  const current=turnId?timeline.rows.filter(r=>r.turnId===turnId):timeline.rows;
  const projected=project(current);
  const notes:string[]=[];
  for(const child of children.slice(0,8)){
   const existing=projected.agents.find(a=>a.id===child.id);
   if(existing){existing.state=state(child.status);continue;}
   projected.agents.push({id:child.id,name:child.title||"Child agent",brief:"Linked child thread",state:state(child.status),result:"",round:1,parentId:null});
  }
  if(children.length>8)notes.push("Showing up to 8 linked child threads.");
  if(projected.agents.length===0)notes.push("No delegation recorded for this turn. The lead is working directly.");
  if(projected.events.length>60)notes.push("Showing the latest 60 events.");
  return {threadId,title:thread.title||"Agent flow",state:state(thread.status),request:lastUser?.kind==="conversation"?clip(lastUser.text,500):"Latest recorded activity",events:projected.events.sort((a,b)=>a.at-b.at).slice(-60),agents:projected.agents.slice(0,24),updatedAt:Date.now(),notes};
 }
 bb.rpc.register(rpcContract,{snapshot:({threadId})=>snapshot(threadId)});
 bb.cli.register({name:"agent-flow",summary:"Inspect recorded agent activity",commands:[{name:"show",summary:"Read a thread's current flow",usage:"bb agent-flow show <thread-id>"}],async run(args){if(args[0]!=="show"||!args[1])return {exitCode:1,stderr:"Usage: bb agent-flow show <thread-id>"};const input=rpcContract.snapshot.input.parse({threadId:args[1]});return {exitCode:0,stdout:JSON.stringify(await snapshot(input.threadId))};}});
}
