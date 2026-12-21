import {getStore} from '@netlify/blobs'
import {createHash} from 'node:crypto'
import {verify} from './stripe-webhook.mjs'

const digest=value=>createHash('sha256').update(value).digest('hex')
const valid=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value)
const reply=status=>new Response(null,{status})

// Only anonymous, opt-in test fixtures. No customer data or production DB access.
// Each receipt is immutable. The hosted database tests apply the transactions.
export default async function receipt(req,context){
 if(context.deploy.context!=='deploy-preview'||process.env.OPENSLOT_SANDBOX_ONLY!=='true')return reply(404)
 const secret=process.env.OPENSLOT_TEST_SIGNING_KEY
 if(!secret)return reply(503)
 const store=getStore({name:'openslot-preview-m1-receipts',consistency:'strong'})
 if(req.method==='GET'){
  const run=new URL(req.url).searchParams.get('run')
  if(!valid(run))return reply(400)
  const pay=await store.get(run+'/paid',{type:'json'})
  if(!pay)return reply(404)
  const {blobs}=await store.list({prefix:run+'/refunds/'})
  const refunds=await Promise.all(blobs.map(b=>store.get(b.key,{type:'json'})))
  return Response.json({pay,refunds:refunds.filter(r=>r.intent===pay.intent)},{headers:{'cache-control':'no-store'}})
 }
 if(req.method!=='POST')return reply(405)
 const body=await req.text()
 if(!verify(body,req.headers.get('stripe-signature')||'',secret))return reply(400)
 const event=JSON.parse(body),s=event.data?.object,run=s?.metadata?.openslot_test
 // Stripe Refund objects omit livemode. The signed event envelope always carries it.
 if(event.livemode!==false||s?.livemode===true)return reply(403)
 if(!valid(run)||!s.payment_intent||s.currency!=='cad')return reply(204)
 const intent=digest(s.payment_intent)
 if(event.type==='checkout.session.completed'&&s.payment_status==='paid'&&s.automatic_tax?.status==='complete'){
  await store.setJSON(run+'/paid',{intent,total:s.amount_total,tax:s.total_details.amount_tax,currency:s.currency},{onlyIfNew:true})
 }else if(['refund.created','refund.updated'].includes(event.type)&&s.object==='refund'&&s.status==='succeeded'){
  const id=digest(s.id)
  await store.setJSON(run+'/refunds/'+id,{id,intent,amount:s.amount,currency:s.currency},{onlyIfNew:true})
 }
 return reply(204)
}