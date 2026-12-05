import {it,expect} from "vitest";
import {createFakePluginHost,makeThreadResponse,experimental_scanPublicSdkOnly} from "@get-bb/plugin-sdk/testing";
import plugin from "../server";
it("reads current turn only and never starts agents",async()=>{
 const old={id:"old",kind:"conversation",role:"assistant",text:"Old result",turnId:"oldturn",startedAt:1,sourceSeqEnd:1};
 const current={id:"new",kind:"conversation",role:"assistant",text:"Current result",turnId:"newturn",startedAt:3,sourceSeqEnd:3};
 const {bb,harness}=createFakePluginHost({pluginId:"agent-flow",sdk:{threads:{get:async()=>makeThreadResponse({id:"thr_test",status:"active"}),list:async()=>[],timeline:async()=>({rows:[{kind:"conversation",role:"user",text:"Build it",turnId:"newturn",startedAt:2}, {kind:"turn",turnId:"oldturn",sourceSeqEnd:1,children:[old]}, current]})}}});
 plugin(bb);const output=await harness.behavior.callRpc("snapshot",{threadId:"thr_test"}) as {events:{label:string}[],agents:unknown[],notes:string[]};
 expect(output.events.map(e=>e.label)).toEqual(["Current result"]);expect(output.agents).toEqual([]);expect(harness.inspection.sdk.callsTo("threads.spawn")).toEqual([]);
 await expect(harness.behavior.callRpc("snapshot",{threadId:"../bad"})).rejects.toThrow();await harness.lifecycle.dispose();
});
it("uses public plugin contracts only",async()=>{const r=await experimental_scanPublicSdkOnly(process.cwd(),{allow:[/^react$/,/^@testing-library\/react$/]});expect(r.violations).toEqual([]);expect(r.privateDependencies).toEqual([])});
