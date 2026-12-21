import crypto from 'node:crypto';
import {supabaseAdmin,json} from './_stripe.mjs';
export function verify(raw,sig,secret,now=Date.now()){
 const parts=sig.split(',').map(x=>x.trim().split('='));
 const t=parts.find(x=>x[0]==='t')?.[1];
 if(!t||!/^\d+$/.test(t)||Math.abs(now/1000-Number(t))>300)return false;
 const expected=crypto.createHmac('sha256',secret).update(t+'.'+raw).digest();
 return parts.filter(x=>x[0]==='v1').some(([,v])=>/^[a-f0-9]{64}$/i.test(v||'')&&crypto.timingSafeEqual(expected,Buffer.from(v,'hex')));
}
export async function handler(event){
 if(event.httpMethod!=='POST')return json(405,{error:'Method not allowed'});
 const secret=process.env.STRIPE_WEBHOOK_SECRET;
 if(!secret)return json(500,{error:'Webhook secret missing'});
 const raw=event.isBase64Encoded?Buffer.from(event.body,'base64').toString('utf8'):event.body||'';
 if(!verify(raw,event.headers['stripe-signature']||event.headers['Stripe-Signature']||'',secret))return json(400,{error:'Invalid signature'});
 try{
 const evt=JSON.parse(raw),s=evt.data?.object;
 if(['refund.created','refund.updated'].includes(evt.type)){
  if(s?.status!=='succeeded'||!s.payment_intent)return json(200,{received:true});
  if(s.object!=='refund'||!Number.isSafeInteger(s.amount)||s.amount<=0)
   return json(400,{error:'Invalid refund'});
  const result=await supabaseAdmin('rpc/record_booking_refund',{method:'POST',body:{
   p_intent:s.payment_intent,p_refund:s.id,p_currency:s.currency,p_amount:s.amount
  }});
  if(!['refunded','partially_refunded','duplicate'].includes(result))
   return json(503,{error:'Awaiting payment confirmation'});
  return json(200,{received:true});
 }
 const release=['checkout.session.expired','checkout.session.async_payment_failed'].includes(evt.type);
 if(!release&&(!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(evt.type)||s?.payment_status!=='paid'))return json(200,{received:true});
 const bid=s.metadata?.booking_id;
 if(!bid||!/^[0-9a-f-]{36}$/i.test(bid)||s.client_reference_id!==bid)return json(400,{error:'Invalid booking reference'});
 const rows=await supabaseAdmin('bookings?id=eq.'+encodeURIComponent(bid)+'&select=id,amount_cents,customer_fee_cents,currency,payment_status,stripe_checkout_session_id');
 const b=rows?.[0];
 const automatic=s.metadata?.pricing==='stripe_tax_v1';
 const tax=automatic?s.total_details?.amount_tax:0;
 if(!release&&automatic&&(!Number.isSafeInteger(tax)||tax<0||s.amount_subtotal!==b?.amount_cents+b?.customer_fee_cents||(!release&&s.automatic_tax?.status!=='complete')))return json(409,{error:'Tax mismatch'});
 if(!b||b.stripe_checkout_session_id!==s.id||(!release&&b.amount_cents+b.customer_fee_cents+tax!==s.amount_total)||b.currency.toLowerCase()!==s.currency)return json(409,{error:'Booking mismatch'});
 if(['paid','partially_refunded','refunded'].includes(b.payment_status))return json(200,{received:true});
 if(release){if(s.payment_status==='paid')return json(409,{error:'Unexpected paid session'});await supabaseAdmin('rpc/release_checkout_reservation',{method:'POST',body:{p_booking_id:bid,p_session_id:s.id,p_reason:evt.type==='checkout.session.expired'?'expired':'failed'}});return json(200,{received:true});}
 if(b.payment_status!=='pending')return json(409,{error:'Unexpected payment state'});
 await supabaseAdmin('bookings?id=eq.'+bid+'&payment_status=eq.pending&stripe_checkout_session_id=eq.'+encodeURIComponent(s.id),{method:'PATCH',body:{checkout_tax_cents:tax,payment_status:'paid',status:'confirmed',stripe_payment_intent_id:s.payment_intent,confirmed_at:new Date().toISOString()}});
 return json(200,{received:true});
 }catch(e){console.error('Webhook processing failed',e.name);return json(500,{error:'Webhook processing failed'});}
}

