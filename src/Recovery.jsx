import React,{useState,useEffect} from 'react'
import {supabase,preview} from './supabase'
import {validate} from '../recovery/rules.mjs'

const names={google:'Google Calendar',square:'Square Appointments'}
export function Recovery({business,notice,refresh}){
 const [provider,select]=useState('google'),[rows,set]=useState([]),[busy,lock]=useState(false)
 const enabled=preview||import.meta.env.VITE_RECOVERY==='true'
 const active=rows.find(x=>x.provider===provider)
 async function call(action,rule){
  if(preview)return supabase.recovery(action,provider,rule)
  const {data:{session}}=await supabase.auth.getSession()
  const response=await fetch('/.netlify/functions/recovery',{method:'POST',headers:{
   'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},
   body:JSON.stringify({action,provider,rule,business_id:business.id})})
  if(!response.ok)throw Error('Connection unavailable. Retry or reconnect.')
  return response.json()
 }
 async function run(action,rule){
  lock(true)
  try{
   const result=await call(action,rule)
   if(result.url){window.location.assign(result.url);return}
   set((action==='status'?result:await call('status')).rows)
   if(action!=='status')refresh()
  }catch(e){notice(e.message)}
  finally{lock(false)}
 }
 useEffect(()=>{if(enabled)run('status')},[business.id])
 if(!enabled)return <p>Provider authorization is disabled here. Open the practice preview to test cancellation recovery.</p>
 const g=provider==='google',r=active?.rule
 function submit(e){
  e.preventDefault()
  const f=new FormData(e.currentTarget)
  try{
   const rule=validate({provider,title:f.get('title').trim(),resource:f.get('resource').trim(),location:f.get('location').trim(),
    service:f.get('service').trim(),price:Math.round(f.get('price')*100),discount:f.get('discount')?Math.round(f.get('discount')*100):null,
    days:f.getAll('day').map(Number),duration:Number(f.get('duration')),horizon:Number(f.get('horizon')),
    open:f.get('open'),close:f.get('close'),enabled:f.has('enabled')})
   run('connect',rule)
  }catch{notice('Check the working days, hours, price and optional discount.')}
 }
 const field=(key,label,value,type='text',props={})=><label>{label}<input name={key} required type={type} defaultValue={value} {...props}/></label>
 return <section className="recovery">
 <h2>Cancellation recovery</h2>
 <p>{preview?'Simulation only. No provider account or payment is used.':'Read-only access. Use a dedicated test account.'} Only previously confirmed bookings can be recovered. Checkout requires provider confirmation.</p>
 <label>Booking platform<select value={provider} disabled={busy} onChange={e=>select(e.target.value)}>
 {Object.entries(names).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
 {active&&<div className="connection"><strong>{names[provider]} · {active.health}</strong>
 <p>{r.title} · {r.duration} minutes · CA${((r.discount??r.price)/100).toFixed(2)}</p>
 {active.checked_at&&<small>Last check · {new Date(active.checked_at).toLocaleString()}</small>}
 <div className="actions">
 {preview?<><button disabled={busy||!r.enabled} onClick={()=>run('cancel')}>Simulate cancellation</button>
 <button disabled={busy} onClick={()=>run('rebook')}>Simulate external rebooking</button></>:<button disabled={busy} onClick={()=>run('sync')}>Check now</button>}
 <button disabled={busy} onClick={()=>run('disconnect')}>Disconnect</button></div></div>}
 <form className="two" key={provider+(active?.health||'')} onSubmit={submit}>
 {field('title','Public service name',r?.title||(preview?(g?'Consultation':'Haircut') :''))}
 {field('resource',g?'Calendar ID':'Team member ID',r?.resource||(preview?'sample-resource':''))}
 {field('location',g?'Business location':'Location ID',r?.location||(preview?'Ottawa':''))}
 {field('service',g?'Service code for [OS:code] event titles':'Service variation ID',r?.service||(preview?'sample-service':''))}
 {field('price','Regular price (CAD)',r?r.price/100:preview?60:'','number',{min:1,step:.01})}
 {field('discount','Discount price (optional)',r?.discount?r.discount/100:'','number',{min:1,step:.01,required:false})}
 {field('duration','Minutes per appointment',r?.duration||60,'number',{min:5,max:480})}
 {field('horizon','Days ahead',r?.horizon||7,'number',{min:1,max:30})}
 {field('open','Opens (Ottawa time)',r?.open||'09:00','time')}
 {field('close','Closes (Ottawa time)',r?.close||'17:00','time')}
 <div className="full days">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day,i)=><label key={day}>
 <input type="checkbox" name="day" value={i} defaultChecked={(r?.days??[1,2,3,4,5]).includes(i)}/>{day}</label>)}</div>
 <label className="full"><input type="checkbox" name="enabled" defaultChecked={r?.enabled}/> Automatically publish verified cancellations during these hours</label>
 <button disabled={busy} className="dark">{preview?'Save simulation rule':active?'Reconnect with these rules':'Authorize '+names[provider]}</button>
 </form></section>
}