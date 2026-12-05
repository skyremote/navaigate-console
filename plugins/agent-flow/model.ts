import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
type TimelineRow = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["timeline"]>>["rows"][number];
export const stateSchema = z.enum(["working", "waiting", "complete", "error", "interrupted", "idle"]);
export type State = z.infer<typeof stateSchema>;
export const eventSchema = z.object({ id:z.string(), actor:z.string(), label:z.string(), detail:z.string(), state:stateSchema, at:z.number(), kind:z.enum(["message","work","delegation","result"]), turnId:z.string().nullable() });
export const agentSchema = z.object({ id:z.string(), name:z.string(), brief:z.string(), state:stateSchema, result:z.string(), round:z.number().int().positive(), parentId:z.string().nullable() });
export const snapshotSchema = z.object({ threadId:z.string(), title:z.string(), state:stateSchema, request:z.string(), events:z.array(eventSchema).max(60), agents:z.array(agentSchema).max(24), updatedAt:z.number(), notes:z.array(z.string()) });
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Agent = z.infer<typeof agentSchema>;
export function state(value:string):State { return ({pending:"working",active:"working",running:"working",starting:"waiting",provisioning:"waiting",queued:"waiting",completed:"complete",done:"complete",error:"error",failed:"error",interrupted:"interrupted",killed:"interrupted",stopped:"interrupted",paused:"waiting",skipped:"idle"} as Record<string,State>)[value] ?? "idle"; }
export const clip=(s:string,n=1600)=>s.length>n?s.slice(0,n)+"…":s;
export function flatten(rows:TimelineRow[]):TimelineRow[]{return rows.flatMap(row=>row.kind==="turn"?[row,...flatten(row.children??[])]:[row]);}
export function project(rows:TimelineRow[],actor="Lead") {
 const events:Snapshot["events"]=[], agents:Agent[]=[];
 for(const row of flatten(rows)) {
  if(row.kind==="conversation") { if(row.role==="assistant" && !row.text.trim().startsWith("::agent-flow"))events.push({id:row.id,actor,label:clip(row.text,160),detail:clip(row.text),state:"complete",at:row.startedAt,kind:"message",turnId:row.turnId}); }
  if(row.kind!=="work")continue;
  const presentation="presentation" in row?row.presentation:undefined;
  if(presentation?.suppress)continue;
  let label=presentation?.title || presentation?.label[row.status==="pending"?"pending":"completed"] || row.workKind;
  let detail=presentation?.detail || "";
  if(row.workKind==="delegation") {
   label=row.description||row.subagentType||"Delegated task"; detail=row.output;
   const identity=row.childRef||row.callId;
   const prior=agents.find(a=>a.id===identity);
   if(prior){prior.round++;prior.state=state(row.status);prior.result=clip(row.output);}
   else agents.push({id:identity,name:row.subagentType||"Agent",brief:clip(label,300),state:state(row.status),result:clip(row.output),round:1,parentId:null});
   events.push({id:row.id,actor,label:clip(label,160),detail:clip(detail),state:state(row.status),at:row.startedAt,kind:"delegation",turnId:row.turnId});
   if(row.childRows){const child=project(row.childRows,row.subagentType||"Agent");events.push(...child.events);agents.push(...child.agents.map(a=>({...a,parentId:identity})));}
   continue;
  }
  if(row.workKind==="workflow") {
   label=row.workflowName||row.description||"Workflow";detail=row.summary||row.error||"";
   for(const a of row.workflow?.agents??[])agents.push({id:row.id+":"+a.index,name:a.label,brief:clip(a.promptPreview||a.phaseTitle||a.agentType||"Workflow task",300),state:state(a.state),result:clip(a.resultPreview||a.error||a.lastToolSummary||""),round:Math.max(1,a.attempt),parentId:null});
  }
  if(row.workKind==="tool"){label=row.presentation?.title||(row.toolName.includes("cua_repl")?"Checking the interface":"Using "+row.toolName.replaceAll("_"," "));detail=row.presentation?.detail||row.output;}
  if(row.workKind==="command"){label=row.presentation?.title||commandLabel(row.command);detail=row.presentation?.detail||row.output;}
  if(row.workKind==="file-change"){label="Changed "+row.change.path;detail=row.change.diff||"";}
  events.push({id:row.id,actor,label:clip(label,160),detail:clip(detail),state:state(row.status),at:row.startedAt,kind:"work",turnId:row.turnId});
 }
 return {events,agents};
}

function commandLabel(command:string):string{const first=command.split("\n")[0]||"Project command";if(/^(npm|npx|pnpm|bun) (run )?(test|vitest)/.test(first))return "Running tests";if(/^bb plugin build/.test(first))return "Building the BB plugin";if(/^npm (install|ci)/.test(first))return "Installing project dependencies";if(/^(python|node)/.test(first))return "Running a project script";return clip(first,120)}
