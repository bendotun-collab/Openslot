import assert from 'node:assert/strict'
import {createHmac,randomBytes,randomUUID} from 'node:crypto'
import {createClient} from '@supabase/supabase-js'
import {handler} from '../netlify/functions/recovery.mjs'
import {sync} from '../recovery/providers.mjs'
import {open,seal} from '../recovery/auth.mjs'
import {reconcile} from '../recovery/rules.mjs'

const url='http://127.0.0.1:54321',origin='https://sandbox.example.invalid'
assert.equal(process.env.VITE_SUPABASE_URL,url)
Object.assign(process.env,{CONTEXT:'dev',RECOVERY_ENABLED:'true',RECOVERY_SUPABASE_URL:url,
 RECOVERY_SERVICE_KEY:process.env.SERVICE_ROLE_KEY,RECOVERY_ORIGIN:origin,RECOVERY_KEY:randomBytes(32).toString('base64'),
 GOOGLE_CLIENT_ID:'google-test',GOOGLE_CLIENT_SECRET:'test',SQUARE_CLIENT_ID:'square-test',SQUARE_CLIENT_SECRET:'test',
 SQUARE_SIGNATURE_KEY:'square-hook',RECOVERY_TICK_SECRET:randomUUID()})
const original=global.fetch
let provider,cancelled,busy,watch,denied,revoked=false,checkpoint=0
const start=new Date(Date.now()+86400000)
start.setUTCHours(16,0,0,0)
const end=new Date(+start+3600000)
const iso=start.toISOString()
const sq={id:'private-id',location_id:'site',start_at:iso,appointment_segments:[{duration_minutes:60,team_member_id:'staff',service_variation_id:'cut'}]}
global.fetch=async(input,opts={})=>{
 const path=String(input.url||input)
 if(path.startsWith(url+'/'))return original(input,opts)
 const reply=x=>Response.json(x)
 if(path.endsWith('/revoke')){revoked=true;return reply({success:true})}
 if(path.endsWith('/token'))return reply({access_token:'private-access',refresh_token:'private-refresh',merchant_id:provider==='square'?'shop':null,expires_in:3600,expires_at:end.toISOString()})
 assert.equal(opts.headers.Authorization,'Bearer private-access')
 if(denied)return new Response('',{status:401})
 if(path.endsWith('/channels/stop'))return reply({})
 if(path.endsWith('/watch')){watch=JSON.parse(opts.body);return reply({resourceId:'resource',expiration:String(+end)})}
 if(path.includes('/events?')){
  const qp=new URL(path).searchParams
  if(checkpoint)assert.equal(qp.get('syncToken'),String(checkpoint))
  const item=cancelled?{id:'private-id',status:'cancelled'}:{id:'private-id',summary:'[OS:cut] Confidential Person',status:'confirmed',start:{dateTime:iso},end:{dateTime:end.toISOString()}}
  return reply({items:[item],nextSyncToken:String(++checkpoint)})
 }
 if(path.endsWith('/freeBusy'))return reply({calendars:{staff:{busy:busy?[{start:iso,end:end.toISOString()}]:[]}}})
 if(path.includes('/v2/bookings?'))return reply({bookings:[{...sq,version:cancelled?2:1,status:cancelled?'CANCELLED_BY_CUSTOMER':'ACCEPTED',customer_id:'Confidential Person'}]})
 if(path.endsWith('/availability/search')){
  assert.equal(JSON.parse(opts.body).query.filter.segment_filters[0].team_member_id_filter.any[0],'staff')
  return reply({availabilities:busy?[]:[sq]})
 }
 throw Error('Unexpected outbound request')
}
const db=createClient(url,process.env.SERVICE_ROLE_KEY)
async function read(q){const {data,error}=await q;if(error)throw Error(error.message);return data}
async function account(){
 const client=createClient(url,process.env.ANON_KEY)
 const email=randomUUID()+'@example.com',password=randomUUID()+'Aa!'
 await read(db.auth.admin.createUser({email,password,email_confirm:true}))
 const {session}=await read(client.auth.signInWithPassword({email,password}))
 return {client,session}
}
const owner=await account(),customer=await account()
const {id:business_id}=await read(owner.client.from('businesses').insert({name:'Recovery fixture',business_type:'service',owner_id:owner.session.user.id}).select().single())
// Reach the provider-specific hold check instead of failing on missing Stripe setup.
await read(db.from('businesses').update({stripe_account_id:'acct_test_fixture',stripe_onboarding_complete:true}).eq('id',business_id))
const post=(action,rule,user=owner)=>handler({httpMethod:'POST',headers:{authorization:'Bearer '+user.session.access_token},body:JSON.stringify({business_id,action,rule,provider})})
const list=()=>read(customer.client.from('open_slots').select('*').eq('business_id',business_id))
assert.equal((await post('status',null,customer)).statusCode,403)
assert.ok((await customer.client.from('recovery_links').select()).error)
assert.throws(()=>open(seal({a:1},'test'),'wrong'))
for(provider of ['google','square']){
 cancelled=false;busy=false;denied=false;revoked=false
 const rule={provider,resource:'staff',service:'cut',title:'Approved haircut',duration:60,price:5000,location:'site',horizon:7,days:[0,1,2,3,4,5,6],open:'09:00',close:'17:00',enabled:true,discount:provider==='square'?4000:null}
 const auth=await post('connect',rule)
 assert.equal(auth.statusCode,200)
 const state=new URL(JSON.parse(auth.body).url).searchParams.get('state')
 const callback=cookie=>handler({httpMethod:'GET',headers:{cookie},queryStringParameters:{state,code:'test-code'}})
 assert.equal((await callback('bad')).statusCode,403)
 const cookie=auth.headers['Set-Cookie'].split(';')[0]
 assert.equal((await callback(cookie)).statusCode,303)
 assert.equal((await callback(cookie)).statusCode,403)
 assert.equal((await list()).length,0)
 const link=await read(db.from('recovery_links').select().eq('business_id',business_id).eq('provider',provider).single())
 assert.doesNotMatch(JSON.stringify(link),/private-access|private-refresh|Confidential Person/)
 const body=JSON.stringify({merchant_id:'shop',type:'booking.updated'})
 const hook=valid=>handler(provider==='google'?{httpMethod:'POST',queryStringParameters:{google:link.id},headers:{
  'x-goog-resource-id':'resource','x-goog-channel-id':watch.id,'x-goog-channel-token':valid?watch.token:'invalid'}
 }:{httpMethod:'POST',queryStringParameters:{square:'1'},body,headers:{'x-square-hmacsha256-signature':valid?
 createHmac('sha256','square-hook').update(origin+'/.netlify/functions/recovery?square=1'+body).digest('base64'):'bad'}})
 cancelled=true
 assert.equal((await hook(false)).statusCode,403)
 assert.equal((await list()).length,0)
 assert.equal((await hook(true)).statusCode,200)
 const first=(await list())[0]
 assert.equal(first?.title,rule.title)
 assert.equal(first.price_cents,rule.discount??rule.price)
 assert.equal(first.source,provider)
 assert.ok(Date.parse(first.expires_at)<=Date.now()+305000)
 const tick=authorization=>handler({httpMethod:'POST',headers:{authorization},queryStringParameters:{tick:'1'}})
 assert.equal((await tick('wrong')).statusCode,403)
 assert.equal((await tick('Bearer '+process.env.RECOVERY_TICK_SECRET)).statusCode,200)
 assert.equal(await read(db.rpc('reconcile_recovery',{p_id:link.id,p_revision:0,p_sealed:'stale',p_slots:[],p_health:'retry'})),false)
 assert.doesNotMatch(JSON.stringify(first),/private-id|Confidential Person|private-access/)
 assert.equal((await hook(true)).statusCode,200)
 assert.deepEqual((await list()).map(s=>s.id),[first.id])
 const result=await customer.client.rpc('book_open_slot',{p_slot_id:first.id,p_quantity:1,p_customer_name:'test',p_customer_email:'sample@example.com',p_customer_phone:null})
 assert.match(result.error?.message||'',/Provider confirmation required/)
 assert.equal((await list())[0].quantity_available,1)
 busy=true
 assert.equal((await hook(true)).statusCode,200)
 assert.equal((await list()).length,0)
 busy=false;cancelled=false
 assert.equal((await hook(true)).statusCode,200)
 cancelled=true
 assert.equal((await hook(true)).statusCode,200)
 assert.equal((await list()).length,1)
 denied=true
 assert.equal((await hook(true)).statusCode,503)
 assert.equal((await list()).length,0)
 assert.equal(JSON.parse((await post('status')).body).rows[0].health,'reconnect')
 assert.equal((await post('disconnect')).statusCode,200)
 assert.ok(revoked)
 assert.equal(JSON.parse((await post('status')).body).rows.length,0)
 console.log('PASS',provider,'OAuth state, encrypted tokens, webhook, approved recovery, repeat, pricing, privacy, booking block, rebooking, outage and disconnect')
 const item={id:'x',start:+start,end:+end,version:1,match:true}
 for(const r of [{...rule,enabled:false},{...rule,open:'15:00'},{...rule,duration:45}]){
  const baseline=await reconcile(r,[],[item],async()=>true)
  assert.equal((await reconcile(r,baseline.items,[{id:'x',cancelled:true,version:2}],async()=>true)).slots.length,0)
 }
 assert.equal((await reconcile(rule,[],[{id:'x',cancelled:true}],async()=>true)).slots.length,0)
 if(provider==='google'){
  let calls=0
  const fresh=await sync(rule,{cursor:'old',items:[item]},async()=>{
   if(++calls===1)throw Object.assign(Error('gone'),{status:410})
   if(calls===2)return {items:[{id:'x',status:'cancelled'}],nextPageToken:'second'}
   return {items:[],nextSyncToken:'fresh'}
  })
  assert.equal(fresh.cursor,'fresh');assert.equal(fresh.slots.length,0)
 }
}
console.log('PASS no arbitrary gaps, disabled publishing, business hours, duration, cursor reset and pagination')
