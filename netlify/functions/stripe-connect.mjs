import {supabaseAdmin,userFromToken,json} from './_stripe.mjs';
async function stripeV2(path,body,idempotencyKey){
 const key=process.env.STRIPE_SECRET_KEY;
 if(!key) throw new Error('Stripe configuration missing');
 const headers={Authorization:'Bearer '+key,'Stripe-Version':'2026-11-18.endive','Content-Type':'application/json'};
 if(idempotencyKey) headers['Idempotency-Key']=idempotencyKey;
 const response=await fetch('https://api.stripe.com/v2/core/'+path,{method:'POST',headers,body:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok){console.error('Stripe Connect error',response.status,data.error?.code,response.headers.get('request-id'));throw new Error('Stripe onboarding could not be started. Please try again or contact support.');}
 return data;
}
export async function handler(event){
 try{
 if(event.httpMethod!=='POST')return json(405,{error:'Method not allowed'});
 const token=(event.headers.authorization||event.headers.Authorization||'').replace(/^Bearer\s+/i,'');
 const user=await userFromToken(token);
 if(!user)return json(401,{error:'Sign in required'});
 const {business_id:businessId}=JSON.parse(event.body||'{}');
 if(!businessId)return json(400,{error:'business_id required'});
 const rows=await supabaseAdmin('businesses?id=eq.'+encodeURIComponent(businessId)+'&owner_id=eq.'+encodeURIComponent(user.id)+'&select=*');
 const business=rows?.[0];
 if(!business)return json(403,{error:'Business not found'});
 let accountId=business.stripe_account_id;
 if(!accountId){
 const account=await stripeV2('accounts',{contact_email:business.contact_email||user.email,identity:{country:'CA'},dashboard:'express',defaults:{responsibilities:{fees_collector:'application',losses_collector:'application'}},configuration:{merchant:{capabilities:{card_payments:{requested:true}}},recipient:{capabilities:{stripe_balance:{stripe_transfers:{requested:true}}}}}},'openslot-account-v2-'+business.id);
 accountId=account.id;
 await supabaseAdmin('businesses?id=eq.'+encodeURIComponent(business.id),{method:'PATCH',body:{stripe_account_id:accountId}});
 }
 const origin='https://obaopenslot.netlify.app';
 const link=await stripeV2('account_links',{account:accountId,use_case:{type:'account_onboarding',account_onboarding:{configurations:['merchant','recipient'],refresh_url:origin+'/?stripe=refresh',return_url:origin+'/?stripe=return'}}});
 return json(200,{url:link.url});
 }catch(e){console.error('Connect onboarding failed',e.name);return json(500,{error:'Unable to start Stripe onboarding. Please check the function logs or contact support.'});}
}
