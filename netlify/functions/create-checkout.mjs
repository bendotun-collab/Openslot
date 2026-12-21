import{stripeRequest,supabaseAdmin,userFromToken,json}from'./_stripe.mjs';
export async function handler(event){try{if(event.httpMethod!=='POST')return json(405,{error:'Method not allowed'});const token=(event.headers.authorization||event.headers.Authorization||'').replace(/^Bearer /,'');const user=await userFromToken(token);if(!user)return json(401,{error:'Sign in required'});const body=JSON.parse(event.body||'{}');const bookingId=body.booking_id;if(!bookingId)return json(400,{error:'booking_id required'});const rows=await supabaseAdmin(`bookings?id=eq.${encodeURIComponent(bookingId)}&customer_id=eq.${user.id}&select=id,booking_reference,amount_cents,customer_fee_cents,currency,payment_status,stripe_checkout_session_id,open_slots(title,listing,business_id,businesses(stripe_account_id,stripe_onboarding_complete))`);const b=rows?.[0],slot=b?.open_slots,biz=slot?.businesses;if(!b||!slot)return json(404,{error:'Booking not found'});if(!['unpaid','pending'].includes(b.payment_status))return json(409,{error:'Booking is not payable'});if(b.stripe_checkout_session_id){const res=await fetch('https://api.stripe.com/v1/checkout/sessions/'+encodeURIComponent(b.stripe_checkout_session_id),{headers:{Authorization:'Bearer '+process.env.STRIPE_SECRET_KEY}});const existing=await res.json();if(res.ok&&existing.status==='open'&&existing.url)return json(200,{url:existing.url});return json(409,{error:'Checkout already exists; contact support if payment was not completed'});}if(!b.amount_cents||b.amount_cents<1)return json(400,{error:'No payment is required'});if(!biz?.stripe_account_id)return json(409,{error:'This provider has not connected Stripe yet'});const fee=b.customer_fee_cents;
const legacy=fee==null;
if(!legacy&&fee!==Math.round(b.amount_cents*12/100))return json(409,{error:'Reservation predates current pricing. Please contact support.'});
const origin=process.env.DEPLOY_PRIME_URL||'https://obaopenslot.netlify.app';
const kind=slot.listing?.kind;
const code=kind==='food'?'txcd_40060003':kind==='product'?'txcd_99999999':'txcd_20030000';
const params={mode:'payment',
 ...(!legacy?{
 'automatic_tax[enabled]':true,
 'line_items[0][price_data][product_data][tax_code]':code,
 'billing_address_collection':'required',
 'line_items[0][price_data][tax_behavior]':'exclusive',
 'payment_intent_data[transfer_data][amount]':b.amount_cents,
 'metadata[pricing]':'stripe_tax_v1'
 }:{}),success_url:origin+'/?payment=success&session_id={CHECKOUT_SESSION_ID}',cancel_url:origin+'/?payment=cancelled',client_reference_id:b.id,customer_email:user.email,'line_items[0][price_data][currency]':(b.currency||'cad').toLowerCase(),'line_items[0][price_data][product_data][name]':slot.title,'line_items[0][price_data][unit_amount]':b.amount_cents,'line_items[0][quantity]':1,...(legacy?{'payment_intent_data[application_fee_amount]':Math.round(b.amount_cents*Number(process.env.OPENSLOT_PLATFORM_FEE_PERCENT||10)/100)}:fee?{
 'line_items[1][price_data][currency]':(b.currency||'cad').toLowerCase(),
 'line_items[1][price_data][product_data][name]':'OpenSlot booking fee (12%)',
 'line_items[1][price_data][unit_amount]':fee,
 'line_items[1][quantity]':1,
 'line_items[1][price_data][product_data][tax_code]':'txcd_20030000',
 'line_items[1][price_data][tax_behavior]':'exclusive'
}:{}),'payment_intent_data[transfer_data][destination]':biz.stripe_account_id,'metadata[booking_id]':b.id,'metadata[booking_reference]':b.booking_reference||''};
const create=field=>stripeRequest('checkout/sessions',{...params,[field+'[0]']:'card'},'openslot-checkout-'+b.id);
let session;
try{session=await create('allowed_payment_method_types')}
catch(error){
 if(!/unknown parameter.*allowed_payment_method_types/i.test(error.message))throw error;
 session=await create('payment_method_types')
}
await supabaseAdmin(`bookings?id=eq.${b.id}`,{method:'PATCH',body:{stripe_checkout_session_id:session.id,payment_status:'pending'}});return json(200,{url:session.url})}catch(e){return json(e.message.includes('connected Stripe')?409:500,{error:e.message})}}