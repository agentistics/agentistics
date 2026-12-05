import React from 'react'
import {expect,test} from 'bun:test'
import {render} from 'ink-testing-library'
import {ControlCenter} from '../../tui/src/control/ControlCenter'
import {createUsageTelemetry} from './telemetry'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms))
test('TUI keys in the next five-minute window extend active time without adding screen uses',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'qa-tui-slots-'))
  const realFetch=globalThis.fetch
  const size={columns:process.stdout.columns,rows:process.stdout.rows}
  let now=new Date('2026-12-01T11:00:00Z')
  const store=createUsageTelemetry({dataDir:dir,tmpDir:'/not-test-temp',env:{},isCompiled:true,now:()=>now,preferences:async()=>({usageNoticeSeenAt:'2026-12-01T00:00:00Z'})})
  const pending:Promise<unknown>[]=[]
  const done=async()=>({ok:true,message:''})
  const status={mode:'solo',modeLabel:'solo',version:'1.0.0',sessionView:{grouping:'repo',showClosed:false,showExited:false,showUnfiled:true,showDone:false,onlyActive:true,layout:'list'},services:[{id:'agentistics',label:'agentistics',state:'up',runtimes:[],running:['native'],active:{id:'native',kind:'native',state:'up',available:true,apiUrl:'http://telemetry.invalid:1'},startOptions:[],restartOptions:[],bootOptions:[],stopOptions:[]}]}
  const host={refresh:async()=>status,lastStatus:()=>status,start:done,restart:done,stop:done,setMode:done,upgrade:done,pendingArchiveMode:async()=>null,setArchiveMode:done,enableBoot:done,setLang:async()=>{},setSessionView:async()=>{},setMouse:async()=>{},setSessionPollMs:async()=>{},onOutput:()=>()=>{},readLog:async()=>[],sessions:async()=>({sessions:[],attention:0,rang:[]})}
  globalThis.fetch=(async(url,init)=>{
    if(String(url).includes('/api/telemetry/track')) for(const e of JSON.parse(String(init?.body)).events) pending.push(store.track(e.name,e.surface,e.count,e.activeOnly))
    return Response.json({ok:true})
  }) as typeof fetch
  Object.defineProperty(process.stdout,'columns',{value:100,configurable:true})
  Object.defineProperty(process.stdout,'rows',{value:34,configurable:true})
  const app=render(React.createElement(ControlCenter,{host:host as never,lang:'en',initial:{tab:'help'},onExit:()=>{}}))
  try{
    await pause(120);await Promise.all(pending)
    now=new Date('2026-12-01T11:05:00Z')
    app.stdin.write('j');await pause(80);await Promise.all(pending)
    now=new Date('2026-12-02T00:00:00Z')
    const p=(await store.preview())[0]!
    expect(p.features['tui.tela.ajuda']).toBe(1)
    expect(p.slots.tui).toBe(2)
  }finally{app.unmount();globalThis.fetch=realFetch;Object.defineProperty(process.stdout,'columns',{value:size.columns,configurable:true});Object.defineProperty(process.stdout,'rows',{value:size.rows,configurable:true});await rm(dir,{recursive:true,force:true})}
})
