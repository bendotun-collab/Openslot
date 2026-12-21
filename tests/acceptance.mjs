import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {randomUUID,createHmac} from 'node:crypto'
import {createClient} from '@supabase/supabase-js'
import {handler as webhook} from '../netlify/functions/stripe-webhook.mjs'

const api='http://127.0.0.1:54321',app='http://127.0.0.1:4173/'
assert.equal(process.env.VITE_SUPABASE_URL,api)
const key=process.env.ANON_KEY,secret=randomUUID()
const db=createClient(api,process.env.SERVICE_ROLE_KEY)
Object.assign(process.env,{SUPABASE_URL:api,SUPABASE_SERVICE_ROLE_KEY:process.env.SERVICE_ROLE_KEY,STRIPE_WEBHOOK_SECRET:secret})
const read=async query=>{const {error,data}=await query;if(error)throw Error(error.message);return data}
const browser=await chromium.launch({channel:'chrome',headless:true})
const click=(p,name)=>p.getByRole('button',{name,exact:true}).first().click()
const fit=async p=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Horizontal overflow')
const errors=[]
async function account(width){
 const email=randomUUID()+'@example.com',password=randomUUID()+'!2A'
 const p=await browser.newPage({viewport:{width,height:850},timezoneId:'America/Toronto'})
 p.setDefaultTimeout(12000)
 p.on('pageerror',e=>errors.push(e.message))
 p.on('response',r=>{if(r.status()>=400&&r.url().startsWith(api))console.log('API',r.status(),new URL(r.url()).pathname)})
 await p.goto(app)
 await fit(p)
 await click(p,'For Business')
 await click(p,'New to OpenSlot? Create an account')
 await p.getByLabel('Email').fill(email)
 await p.getByLabel('Password').fill(password)
 await click(p,'Create account')
 await p.getByRole('button',{name:'Business Dashboard'}).waitFor()
 const client=createClient(api,key)
 await read(client.auth.signInWithPassword({email,password}))
 return {p,client}
}
const card=(p,kind)=>p.locator('article').filter({hasText:'Fixture '+kind})
const field=(p,name,value)=>p.locator('[name='+name+']').fill(value)
async function publish(p,kind){
 await click(p,'Create a listing manually')
 await p.getByLabel('Listing category').selectOption(kind)
 const values={title:'Fixture '+kind,description:'Ottawa test',quantity:'5',price:kind==='appointment'?'0':'20',address:'100 Sample St',area:'Glebe',start:'2099-01-01T12:00',end:'2099-01-01T16:00',instructions:'Front desk',terms:'Refund before start'}
 if(kind==='food')values.discount='15'
 for(const [k,v] of Object.entries(values))await field(p,k,v)
 if(kind==='food'){await field(p,'allergens','Milk. Keep refrigerated.');await p.locator('[name=eligible]').check()}
 await fit(p)
 await click(p,'Publish OpenSlot')
 await p.getByText(values.title,{exact:true}).first().waitFor()
}
const reserve=(client,id,n)=>client.rpc('book_open_slot',{p_slot_id:id,p_quantity:n,p_customer_name:'Test',p_customer_email:'user@example.com',p_customer_phone:null})
async function signal(type,s){
 const body=JSON.stringify({type,data:{object:s}}),ts=Math.floor(Date.now()/1000)
 const sig=createHmac('sha256',secret).update(ts+'.'+body).digest('hex')
 const result=await webhook({httpMethod:'POST',body,headers:{'stripe-signature':'t='+ts+',v1='+sig}})
 assert.equal(result.statusCode,200,result.body)
}
try{
 const seller=await account(1366),buyer=await account(375),other=await account(390)
 const p=seller.p,c=buyer.p
 await click(p,'Business Dashboard')
 await click(p,'Connect my booking system')
 await p.getByLabel('Business name').fill('Ottawa sample shop')
 const sub=p.getByLabel('What best describes you?')
 await sub.waitFor()
 await sub.selectOption('hair-barber')
 await click(p,'Create business profile')
 await click(p,'Google Calendar')
 await p.getByText('Google Calendar ✓ Saved').waitFor()
 await click(p,'Square Appointments')
 await p.getByText('Square Appointments ✓ Saved').waitFor()
 assert.equal((await read(buyer.client.from('provider_preferences').select('*'))).length,0)
 const biz=await read(db.from('businesses').select('id').single())
 await read(db.from('businesses').update({stripe_account_id:'acct_fixture'}).eq('id',biz.id))
 console.log('PASS three signups and password logins, business setup, private provider preferences')
 for(const kind of ['food','product','service','appointment'])await publish(p,kind)
 await click(c,'Customer')
 for(const k of ['food','product','service','appointment'])await card(c,k).waitFor({timeout:35000})
 await fit(c)
 const lookup=async k=>read(db.from('open_slots').select('*').eq('title','Fixture '+k).single())
 const food=await lookup('food'),service=await lookup('service')
 assert.equal(food.price_cents,1500)
 assert.equal(food.regular_price_cents,2000)
 assert.equal(new Date(food.start_at).toISOString(),'2099-01-01T17:00:00.000Z')
 assert.equal(food.expires_at,food.end_at)
 assert.equal(service.expires_at,service.start_at)
 assert.equal((await read(buyer.client.from('open_slots').update({quantity_available:99}).eq('id',food.id).select('id'))).length,0)
 await card(c,'food').getByRole('button',{name:'Book'}).click()
 await c.getByLabel('Quantity').fill('5')
 await c.getByText('$84.00 CAD',{exact:true}).waitFor()
 await fit(c)
 await click(c,'×')
 await card(c,'appointment').getByRole('button',{name:'Book'}).click()
 await c.getByLabel('Your name').fill('Sam Sample')
 await click(c,'Confirm booking')
 await c.locator('.modalCard').waitFor({state:'hidden'})
 assert.equal((await lookup('appointment')).quantity_available,4)
 assert.equal((await read(other.client.from('bookings').select('id'))).length,0)
 console.log('PASS four categories, two-account discovery, Toronto windows, price, fee, booking and ownership')
 await read(db.from('open_slots').update({start_at:new Date(Date.now()-3600000).toISOString()}).eq('id',food.id))
 const race=await Promise.all([reserve(buyer.client,food.id,5),reserve(other.client,food.id,5)])
 assert.equal(race.filter(r=>!r.error).length,1,JSON.stringify(race.map(r=>r.error?.message)))
 assert.match(race.find(r=>r.error).error.message,/unavailable|Insufficient/i)
 assert.equal((await lookup('food')).quantity_available,0)
 await c.reload()
 await card(c,'service').waitFor()
 assert.equal(await card(c,'food').count(),0)
 console.log('PASS concurrent purchases of five units, one winner, sold-out hidden')
 async function session(id){
  const sid='cs_test_'+randomUUID()
  const b=await read(db.from('bookings').update({stripe_checkout_session_id:sid,payment_status:'pending'}).eq('id',id).select('*').single())
  assert.equal(b.customer_fee_cents,900)
  return {id:sid,client_reference_id:id,metadata:{booking_id:id,pricing:'stripe_tax_v1'},currency:'cad',amount_total:8400,amount_subtotal:8400,total_details:{amount_tax:0},automatic_tax:{status:'complete'},payment_status:'unpaid'}
 }
 let id=race.find(r=>!r.error).data
 for(const type of ['checkout.session.expired','checkout.session.async_payment_failed']){
  const s=await session(id)
  await signal(type,s);await signal(type,s)
  assert.equal((await lookup('food')).quantity_available,5)
  id=await read(reserve(buyer.client,food.id,5))
 }
 const s=await session(id)
 const paid={...s,payment_status:'paid',payment_intent:'pi_acceptance'}
 await signal('checkout.session.completed',paid)
 await signal('checkout.session.completed',paid)
 const refund={object:'refund',status:'succeeded',payment_intent:paid.payment_intent,currency:'cad',amount:900,id:'re_first'}
 await signal('refund.created',refund)
 assert.equal((await lookup('food')).quantity_available,0)
 await signal('refund.updated',{...refund,id:'re_final',amount:7500})
 await signal('refund.created',{...refund,id:'re_final',amount:7500})
 assert.equal((await lookup('food')).quantity_available,5)
 await click(c,'My Bookings')
 await c.getByText('Refunded $84.00 CAD').first().waitFor()
 await fit(c)
 await p.reload();await click(p,'Business Dashboard')
 await p.getByText('Refunded $84.00 CAD').first().waitFor()
 await fit(p)
 console.log('PASS signed payment, failure, expiry, duplicate and refund events via REST, both refund views')
 await click(c,'Customer')
 await card(c,'service').waitFor()
 await read(db.from('open_slots').update({expires_at:new Date(Date.now()-60000).toISOString()}).eq('id',service.id))
 assert.ok((await reserve(buyer.client,service.id,1)).error)
 await card(c,'service').waitFor({state:'detached',timeout:35000})
 assert.deepEqual(errors,[])
 console.log('PASS expired listing blocked and removed without refresh, mobile and desktop layouts')
}finally{await browser.close()}