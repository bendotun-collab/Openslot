import {createClient} from '@supabase/supabase-js'
import {validate} from '../../recovery/rules.mjs'
import {sync,api,eventsURL} from '../../recovery/providers.mjs'
import {hash,nonce,equal,seal,open,authorize,endpoint,tokens,revoke,signedSquare} from '../../recovery/auth.mjs'

const env=process.env
const respond=(statusCode,body={},headers={})=>({statusCode,body:JSON.stringify(body),headers:{'content-type':'application/json','cache-control':'no-store','referrer-policy':'no-referrer',...headers}})
const read=async q=>{const {error,data}=await q;if(error)throw Error('Database unavailable');return data}
const binding=l=>l.business_id+'/'+l.provider
const cookie=(v,seconds)=>'__Host-os-state='+v+'; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age='+seconds
async function withdraw(db,l,status){
 return read(db.rpc('reconcile_recovery',{p_id:l.id,p_revision:l.revision,p_sealed:l.sealed,p_slots:[],p_health:status}))
}
async function unlink(db,l){
 if(!await withdraw(db,l,'disconnected'))throw Error('Retry')
 const data=open(l.sealed,binding(l))
 if(data.watch)await api('google',data.token.access)('https://www.googleapis.com/calendar/v3/channels/stop',
  {id:data.watch.id,resourceId:data.watch.resource}).catch(()=>{})
 try{await revoke(l.provider,data.token)}catch{
  // Keep local access disabled; the owner can retry revocation.
  throw Error('Revoke failed')
 }
 await read(db.from('recovery_links').delete().eq('id',l.id).eq('revision',l.revision+1))
}
export async function refresh(db,l){
 if(!l.rule.enabled||l.health==='disconnected')return
 const data=open(l.sealed,binding(l))
 try{
  if(!(data.token.until>Date.now()+120000))data.token=await tokens(l.provider,{refresh_token:data.token.refresh})
  const get=api(l.provider,data.token.access)
  if(l.provider==='google'&&(!data.watch||data.watch.until<Date.now()+3600000)){
   const id=nonce().slice(0,32),token=nonce()
   const prior=data.watch
   const w=await get(eventsURL(l.rule)+'/watch',{id,token,type:'web_hook',address:endpoint()+'?google='+l.id})
   if(!w.resourceId||!(Number(w.expiration)>Date.now()))throw Error('Missing channel')
   data.watch={id,token,resource:w.resourceId,until:Number(w.expiration)}
   if(prior)await get('https://www.googleapis.com/calendar/v3/channels/stop',{id:prior.id,resourceId:prior.resource}).catch(()=>{})
  }
  const {slots,...snapshot}=await sync(l.rule,data.snapshot||{},get)
  data.snapshot=snapshot
  if(!await read(db.rpc('reconcile_recovery',{p_id:l.id,p_revision:l.revision,p_sealed:seal(data,binding(l)),p_slots:slots,p_health:'ok'})))throw Error('Retry')
 }catch(e){
  await withdraw(db,{...l,sealed:seal(data,binding(l))},[401,403].includes(e.status)?'reconnect':'retry')
  throw Error('Sync unavailable')
 }
}
export async function handler(event){
 const url=env.RECOVERY_SUPABASE_URL
 if(!['deploy-preview','dev'].includes(env.CONTEXT)||env.RECOVERY_ENABLED!=='true'||!url||
    url.includes('qellaqzlilvhtdnyapfb')||!env.RECOVERY_SERVICE_KEY||!env.RECOVERY_ORIGIN)return respond(404)
 try{
 const db=createClient(url,env.RECOVERY_SERVICE_KEY,{auth:{persistSession:false,autoRefreshToken:false}})
 const q=event.queryStringParameters||{},h=event.headers,raw=event.isBase64Encoded?Buffer.from(event.body,'base64').toString():event.body||''
 const links=()=>db.from('recovery_links')
 const states=()=>db.from('recovery_states')
 const owner=(id,user)=>read(db.from('businesses').select('id').eq('id',id).eq('owner_id',user).maybeSingle())
 if(event.httpMethod==='GET'&&q.state&&q.code){
  const verifier=h.cookie?.match(/(?:^|; *)__Host-os-state=([a-f0-9]{64})(?:;|$)/)?.[1]
  if(!verifier)return respond(403)
  const saved=await read(states().delete().eq('digest',hash(q.state+verifier)).gt('expires_at',new Date().toISOString()).select().maybeSingle())
  if(!saved||!await owner(saved.business_id,saved.owner_id))return respond(403)
  const {business_id,rule}=saved,provider=rule.provider
  const token=await tokens(provider,{code:q.code})
  const old=await read(links().select().eq('business_id',business_id).eq('provider',provider).maybeSingle())
  if(old&&!await withdraw(db,old,'disconnected'))return respond(409)
  const row={business_id,provider,rule,sealed:seal({token},business_id+'/'+provider),merchant:token.merchant||null,health:'pending'}
  const link=await read((old?links().update({...row,revision:old.revision+2}).eq('id',old.id).eq('revision',old.revision+1):links().insert(row)).select().single())
  await refresh(db,link)
  return respond(303,{}, {Location:env.RECOVERY_ORIGIN+'/?recovery=connected','Set-Cookie':cookie('',0)})
 }
 if(event.httpMethod!=='POST')return respond(405)
 if(q.google){
  const l=await read(links().select().eq('id',q.google).eq('provider','google').maybeSingle())
  const watch=l&&open(l.sealed,binding(l)).watch
  if(!watch||watch.until<=Date.now()||!equal(watch.token,h['x-goog-channel-token'])||watch.id!==h['x-goog-channel-id']||watch.resource!==h['x-goog-resource-id'])return respond(403)
  await refresh(db,l);return respond(200)
 }
 if(q.square==='1'){
  if(!signedSquare(endpoint()+'?square=1',raw,h['x-square-hmacsha256-signature'],env.SQUARE_SIGNATURE_KEY))return respond(403)
  const event=JSON.parse(raw)
  if(['booking.created','booking.updated'].includes(event.type)&&event.merchant_id){
   const rows=await read(links().select().eq('provider','square').eq('merchant',event.merchant_id))
   await Promise.all(rows.map(l=>refresh(db,l)))
  }
  return respond(200)
 }
 if(q.tick==='1'){
  if(!env.RECOVERY_TICK_SECRET||!equal(h.authorization,'Bearer '+env.RECOVERY_TICK_SECRET))return respond(403)
  const rows=await read(links().select().neq('health','disconnected').eq('rule->>enabled','true').order('checked_at',{nullsFirst:true}).limit(10))
  await Promise.all(rows.map(l=>refresh(db,l)))
  return respond(200)
 }
 const {data:{user}}=await db.auth.getUser((h.authorization||'').replace(/^Bearer /,''))
 if(!user)return respond(401)
 const {business_id,action,rule,provider}=JSON.parse(raw)
 if(!await owner(business_id,user.id))return respond(403)
 if(action==='status'){
  const rows=await read(links().select('provider,health,checked_at,rule').eq('business_id',business_id))
  return respond(200,{rows})
 }
 if(action==='connect'){
  const r=validate(rule),state=nonce(),verifier=nonce(),url=authorize(r.provider,state)
  await read(states().delete().lt('expires_at',new Date().toISOString()))
  await read(states().insert({digest:hash(state+verifier),owner_id:user.id,business_id,rule:r}))
  return respond(200,{url},{'Set-Cookie':cookie(verifier,600)})
 }
 const l=await read(links().select().eq('business_id',business_id).eq('provider',provider).single())
 if(action==='disconnect')await unlink(db,l)
 else if(action==='sync')await refresh(db,l)
 else return respond(400)
 return respond(200)
 }catch{return respond(503,{error:'Recovery unavailable. Check the connection and retry.'})}
}