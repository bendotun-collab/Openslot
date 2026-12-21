import {PGlite} from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const db=new PGlite(),read=p=>fs.readFileSync('supabase/'+p,'utf8')
try{
await db.exec(`create role authenticated;create role anon;create role service_role;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000001'::uuid$$;
`+read('schema.sql').replace('create extension if not exists pgcrypto;','')+`
alter table businesses add stripe_account_id text;
alter table bookings add customer_name text,add customer_email text,add customer_phone text,add booking_reference text,add amount_cents integer,add payment_status text,add confirmed_at timestamptz,add stripe_checkout_session_id text,add stripe_payment_intent_id text,add currency text default 'cad';
`+read('migrations/20261206_payment_lifecycle.sql')+read('migrations/20261221_manual.sql')+read('migrations/20261222_refund_sync.sql'))
await db.exec(`insert into auth.users values(auth.uid());insert into businesses(owner_id,name,business_type,stripe_account_id) values(auth.uid(),'Vendor','catering','acct');
insert into open_slots(business_id,slot_type,title,start_at,expires_at,price_cents,quantity_available,listing) select id,'catering','meal',now()-interval '1 hour',now()+interval '2 hours',1500,5,'{"kind":"food"}' from businesses;`)
const {handler}=await import('../netlify/functions/stripe-webhook.mjs')
const {createHmac}=await import('node:crypto')
await db.exec('grant select,update on bookings,open_slots to service_role;alter role service_role bypassrls')
Object.assign(process.env,{SUPABASE_URL:'https://test.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture',STRIPE_WEBHOOK_SECRET:'local-secret'})
let last
global.fetch=async(url,opt)=>{
 assert.equal(url,'https://test.invalid/rest/v1/rpc/record_booking_refund')
 const a=JSON.parse(opt.body)
 try{
  await db.exec('set role service_role')
  last=(await db.query('select record_booking_refund($1,$2,$3,$4) as result',[a.p_intent,a.p_refund,a.p_currency,a.p_amount])).rows[0].result
  return Response.json(last)
 }finally{await db.exec('reset role')}
}
async function send(refund,type='refund.created',tamper=false){
 const body=JSON.stringify({type,data:{object:refund}}),ts=Math.floor(Date.now()/1000)
 const sig=createHmac('sha256','local-secret').update(ts+'.'+body).digest('hex')
 return (await handler({httpMethod:'POST',headers:{'stripe-signature':'t='+ts+',v1='+sig},body:body+(tamper?' ':'')})).statusCode
}
async function reserve(intent,tax=0){
 await db.exec("select book_open_slot(id,5,'sample','test@example.invalid',null) from open_slots")
 await db.query("update bookings set stripe_payment_intent_id=$1,payment_status='paid',status='confirmed',checkout_tax_cents=$2 where payment_status='unpaid'",[intent,tax])
 return async()=> (await db.query('select quantity_available,refunded_cents,payment_status,b.status as booking,s.status as slot from bookings b join open_slots s on s.id=b.slot_id where stripe_payment_intent_id=$1',[intent])).rows[0]
}
const fixture=(n,amount=8400)=>({object:'refund',id:'re_'+n,payment_intent:'pi_'+n,status:'succeeded',currency:'cad',amount})
const records=process.argv[2]?JSON.parse(fs.readFileSync(process.argv[2])):[fixture(1),fixture(2)]
for(const r of records){
 assert.equal(await send(r),503)
 const state=await reserve(r.payment_intent)
 assert.equal(await send(r,'refund.created',true),400)
 assert.equal(await send({...r,status:'pending'}),200)
 assert.equal(await send({...r,status:'failed'},'refund.updated'),200)
 assert.equal((await state()).refunded_cents,0)
 assert.equal(await send(r),200);assert.equal(last,'refunded')
 assert.equal(await send(r,'refund.updated'),200);assert.equal(last,'duplicate')
 assert.deepEqual(await state(),{quantity_available:5,refunded_cents:8400,payment_status:'refunded',booking:'cancelled',slot:'open'})
}
console.log('PASS full refunds, missing payment retry, tamper rejection, failed/pending, duplicate delivery and inventory')
const state=await reserve('pi_3',100)
assert.equal(await send(fixture(3,1000)),200)
assert.deepEqual(await state(),{quantity_available:0,refunded_cents:1000,payment_status:'partially_refunded',booking:'confirmed',slot:'booked'})
const rest={...fixture(3,7500),id:'re_balance'}
assert.equal(await send({...rest,currency:'usd'}),500)
assert.equal(await send({...rest,amount:7501}),500)
assert.equal(await send(rest,'refund.updated'),200)
assert.equal((await state()).quantity_available,5)
const expired=await reserve('pi_4')
await db.exec("update open_slots set expires_at=now()-interval '1 second'")
assert.equal(await send(fixture(4)),200)
assert.equal((await expired()).quantity_available,0)
assert.equal((await expired()).payment_status,'refunded')
await db.exec('set role authenticated')
await assert.rejects(db.query("select record_booking_refund('pi_4','re_4','cad',8400)"),/permission denied/)
console.log('PASS partial then balance with tax, currency and over-refund rejection, expired stock and RPC permissions')
}finally{await db.close()}
