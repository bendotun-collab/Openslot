import {randomBytes,createCipheriv,createDecipheriv,createHash,createHmac,timingSafeEqual} from 'node:crypto'
import {square,request} from './providers.mjs'
const env=process.env
export const hash=s=>createHash('sha256').update(s).digest('hex')
export const nonce=()=>randomBytes(32).toString('hex')
export const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length>0&&timingSafeEqual(Buffer.from(hash(a)),Buffer.from(hash(b)))
export const signedSquare=(url,body,sig,key)=>!!key&&equal(createHmac('sha256',key).update(url+body).digest('base64'),sig)
function key(){
 const bytes=Buffer.from(env.RECOVERY_KEY||'','base64')
 if(bytes.length!==32)throw Error('Missing encryption key')
 return bytes
}
export function seal(data,binding){
 const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key(),iv)
 c.setAAD(Buffer.from(binding))
 const body=Buffer.concat([c.update(JSON.stringify(data)),c.final()])
 return Buffer.concat([iv,c.getAuthTag(),body]).toString('base64')
}
export function open(blob,binding){
 const b=Buffer.from(blob,'base64'),d=createDecipheriv('aes-256-gcm',key(),b.subarray(0,12))
 d.setAAD(Buffer.from(binding));d.setAuthTag(b.subarray(12,28))
 return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString())
}
const credentials=p=>{
 const client_id=env[p.toUpperCase()+'_CLIENT_ID'],client_secret=env[p.toUpperCase()+'_CLIENT_SECRET']
 if(!client_id||!client_secret)throw Error('Missing provider setup')
 return {client_id,client_secret}
}
export const endpoint=()=>env.RECOVERY_ORIGIN+'/.netlify/functions/recovery'
export function authorize(provider,state){
 const google=provider==='google'
 const url=google?'https://accounts.google.com/o/oauth2/v2/auth':square+'/oauth2/authorize'
 const args={client_id:credentials(provider).client_id,state,redirect_uri:endpoint(),response_type:'code',
 scope:google?'https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.events.freebusy':'APPOINTMENTS_READ APPOINTMENTS_ALL_READ'}
 if(google)Object.assign(args,{access_type:'offline',prompt:'consent'})
 return url+'?'+new URLSearchParams(args)
}
export async function tokens(provider,{code,refresh_token}){
 const input={...credentials(provider),...(code?{code,redirect_uri:endpoint(),grant_type:'authorization_code'}:{refresh_token,grant_type:'refresh_token'})}
 const google=provider==='google'
 const result=await request(google?'https://oauth2.googleapis.com/token':square+'/oauth2/token',{
  method:'POST',headers:{'Content-Type':google?'application/x-www-form-urlencoded':'application/json'},
  body:google?new URLSearchParams(input):JSON.stringify(input)
 })
 if(!result.access_token||!(result.refresh_token||refresh_token))throw Error('Offline access required')
 return {access:result.access_token,refresh:result.refresh_token||refresh_token,
  until:google?Date.now()+result.expires_in*1000:Date.parse(result.expires_at),merchant:result.merchant_id}
}
export async function revoke(provider,token){
 if(provider==='google')return request('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token:token.refresh})})
 const {client_id,client_secret}=credentials(provider)
 return request(square+'/oauth2/revoke',{method:'POST',headers:{Authorization:'Client '+client_secret,'Content-Type':'application/json'},
 body:JSON.stringify({client_id,access_token:token.access,revoke_only_access_token:true})})
}