import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {handler as checkout} from '../netlify/functions/create-checkout.mjs'
import {handler as webhook} from '../netlify/functions/stripe-webhook.mjs'

test('Connect destination, fee, signed confirmation and replay',async t=>{
 Object.assign(process.env,{SUPABASE_URL:'https://example.invalid',SUPABASE_SERVICE_ROLE_KEY:'mock',STRIPE_SECRET_KEY:'mock',STRIPE_WEBHOOK_SECRET:'test'})
 const id='11111111-1111-1111-1111-111111111111'
 const row={id,amount_cents:4500,customer_fee_cents:540,currency:'cad',payment_status:'unpaid',open_slots:{listing:{kind:'food'},title:'Meal',businesses:{stripe_account_id:'acct_demo'}}}
 let params,writes=0
 t.mock.method(globalThis,'fetch',async(url,opt)=>{
  if(url.endsWith('/auth/v1/user'))return Response.json({id:'u'})
  if(url.includes('api.stripe.com')){
   params=opt.body
   return Response.json({id:'cs_test',url:'https://example.invalid'})
  }
  if(opt.method==='PATCH'){writes++;Object.assign(row,JSON.parse(opt.body))}
  return Response.json([row])
 })
 const res=await checkout({httpMethod:'POST',headers:{authorization:'Bearer mock'},body:JSON.stringify({booking_id:id})})
 assert.equal(res.statusCode,200)
 assert.equal(params.get('line_items[0][price_data][unit_amount]'),'4500')
 assert.equal(params.get('line_items[1][price_data][unit_amount]'),'540')
 assert.equal(params.get('payment_intent_data[transfer_data][amount]'),'4500')
 assert.equal(params.get('allowed_payment_method_types[0]'),'card')
 assert.equal(params.get('line_items[0][price_data][product_data][tax_code]'),'txcd_40060003')
 assert.equal(params.get('automatic_tax[enabled]'),'true')
 assert.equal(params.get('payment_intent_data[transfer_data][destination]'),'acct_demo')
 function send(total,status='complete'){
  const ts=Math.floor(Date.now()/1000)
  const body=JSON.stringify({type:'checkout.session.completed',data:{object:{id:'cs_test',client_reference_id:id,metadata:{booking_id:id,pricing:'stripe_tax_v1'},automatic_tax:{status},total_details:{amount_tax:655},amount_subtotal:5040,payment_intent:'pi',payment_status:'paid',amount_total:total,currency:'cad'}}})
  const sig=createHmac('sha256','test').update(ts+'.'+body).digest('hex')
  return webhook({httpMethod:'POST',body,headers:{'stripe-signature':'t='+ts+',v1='+sig}})
 }
 assert.equal((await send(4500)).statusCode,409)
 assert.equal((await send(5695,'failed')).statusCode,409)
 for(let i=0;i<2;i++)assert.equal((await send(5695)).statusCode,200)
 assert.equal(row.checkout_tax_cents,655)
 assert.equal(row.status,'confirmed')
 assert.equal(writes,2)
})