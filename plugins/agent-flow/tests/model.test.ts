import {describe,it,expect} from "vitest";
import {project,state} from "../model";
const base={id:"d1",threadId:"thr_test",turnId:"turn1",createdAt:1,startedAt:1,sourceSeqStart:1,sourceSeqEnd:2,kind:"work" as const,status:"pending" as const};
const delegation=(extra={})=>({...base,workKind:"delegation" as const,callId:"c1",toolName:"spawn_agent",childRef:"agent1",background:true,subagentType:"Reviewer",description:"Check permissions",output:"",completedAt:null,childRows:null,...extra});
describe("recorded activity",()=>{
 it("keeps interrupted and failed work distinct from completion",()=>{expect(state("failed")).toBe("error");expect(state("interrupted")).toBe("interrupted");expect(state("idle")).toBe("idle")});
 it("projects a delegation and its recorded report",()=>{const result=project([delegation({status:"completed",output:"Server check missing"})]);expect(result.agents[0]).toMatchObject({name:"Reviewer",state:"complete",result:"Server check missing",round:1});expect(result.events[0].kind).toBe("delegation")});
 it("only increments a return round for the same actual agent",()=>{const r=project([delegation(),delegation({id:"d2",callId:"c2"}),delegation({id:"d3",childRef:"other"})]);expect(r.agents.map(a=>a.round)).toEqual([2,1])});
 it("retains nested agent ownership",()=>{const r=project([delegation({childRows:[delegation({id:"inner",childRef:"nested"})]})]);expect(r.agents[1].parentId).toBe("agent1")});
 it("skips suppressed tools and does not fabricate review semantics",()=>{expect(project([{...delegation(),presentation:{suppress:true,label:{pending:"x",completed:"x"},icon:{glyph:"GitBranch"}}}]).events).toEqual([]);expect(project([]).agents).toEqual([])});
});
