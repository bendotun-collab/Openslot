import {reconcile} from './rules.mjs'
export const square='https://connect.squareupsandbox.com'
const google='https://www.googleapis.com/calendar/v3'
const iso=t=>new Date(t).toISOString()
export async function request(url,options={}){
 const res=await fetch(url,{...options,signal:AbortSignal.timeout(8000),redirect:'error'})
 if(!res.ok)throw Object.assign(Error('Provider request failed'),{status:res.status})
 const raw=await res.text()
 return raw?JSON.parse(raw):{}
}
export function api(provider,token){
 return (url,body)=>request(url,{method:body?'POST':'GET',headers:{
  Authorization:'Bearer '+token,'Content-Type':'application/json',
  ...(provider==='square'?{'Square-Version':'2026-12-16'}:{})
 },body:body&&JSON.stringify(body)})
}
export function googleRow(e,r){
 const cancelled=e.status==='cancelled'
 return {id:e.id,version:Date.parse(e.updated)||0,start:Date.parse(e.start?.dateTime),end:Date.parse(e.end?.dateTime),
  cancelled,match:e.status==='confirmed'&&!e.recurrence&&!e.recurringEventId&&e.transparency!=='transparent'&&
   (e.extendedProperties?.private?.openslotService===r.service||e.summary?.startsWith('[OS:'+r.service+'] '))}
}
export function squareRow(e,r){
 const s=e.appointment_segments?.[0],start=Date.parse(e.start_at)
 const mapped=e.location_id===r.location&&e.appointment_segments?.length===1&&s.team_member_id===r.resource&&s.service_variation_id===r.service&&s.duration_minutes===r.duration
 return {id:e.id,version:e.version??0,start,end:start+r.duration*60000,changed:!mapped,
  cancelled:['CANCELLED_BY_SELLER','CANCELLED_BY_CUSTOMER'].includes(e.status),match:e.status==='ACCEPTED'&&mapped}
}
export const eventsURL=r=>google+'/calendars/'+encodeURIComponent(r.resource)+'/events'
async function calendar(r,state,get,now){
 const changes=[]
 const params=new URLSearchParams({showDeleted:'true',singleEvents:'false',maxResults:'2500',
 fields:'nextPageToken,nextSyncToken,items(id,status,updated,summary,start,end,recurrence,recurringEventId,transparency,extendedProperties/private)'})
 if(state.cursor)params.set('syncToken',state.cursor)
 else params.set('timeMin',iso(now))
 let cursor
 for(let page=0;page<20;page++){
  let data
  try{data=await get(eventsURL(r)+'?'+params)}
  catch(e){if(e.status===410&&state.cursor)return calendar(r,{},get,now);throw e}
  changes.push(...(data.items||[]).map(x=>googleRow(x,r)))
  if(!data.nextPageToken){cursor=data.nextSyncToken;break}
  params.set('pageToken',data.nextPageToken)
 }
 if(!cursor)throw Error('Incomplete sync')
 const result=await reconcile(r,state.items,changes,async x=>{
  const a=await get(google+'/freeBusy',{timeMin:iso(x.start),timeMax:iso(x.end),items:[{id:r.resource}]})
  const cal=a.calendars?.[r.resource]
  if(!cal||cal.errors?.length||!Array.isArray(cal.busy))throw Error('Capacity unknown')
  return cal.busy.length===0
 },now)
 return {...result,cursor}
}
async function bookings(r,state,get,now){
 const changes=[],params=new URLSearchParams({location_id:r.location,team_member_id:r.resource,
 start_at_min:iso(now),start_at_max:iso(now+r.horizon*86400000)})
 for(let page=0;page<20;page++){
  const data=await get(square+'/v2/bookings?'+params)
  if(data.errors?.length)throw Error('Bookings unavailable')
  changes.push(...(data.bookings||[]).map(x=>squareRow(x,r)))
  if(!data.cursor)break
  if(page===19)throw Error('Incomplete sync')
  params.set('cursor',data.cursor)
 }
 const seen=new Set(changes.map(x=>x.id))
 let availability
 return reconcile(r,state.items?.filter(x=>seen.has(x.id)),changes,async x=>{
  availability??=await get(square+'/v2/bookings/availability/search',{query:{filter:{
   location_id:r.location,start_at_range:{start_at:iso(now),end_at:iso(now+r.horizon*86400000)},
   segment_filters:[{service_variation_id:r.service,team_member_id_filter:{any:[r.resource]}}]
  }}})
  if(availability.errors?.length)throw Error('Availability unavailable')
  return availability.availabilities?.some(a=>Date.parse(a.start_at)===x.start&&squareRow({...a,status:'ACCEPTED'},r).match)
 },now)
}
export const sync=(rule,state,get,now=Date.now())=>(rule.provider==='google'?calendar:bookings)(rule,state,get,now)
