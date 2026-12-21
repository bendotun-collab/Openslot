import {getDeployStore} from '@netlify/blobs'
import {randomBytes,publicEncrypt,createCipheriv} from 'node:crypto'
// Temporary PR-only delivery probe. No database or production credentials.
export default async function receipt(req,context){
 const reject=()=>new Response(null,{status:404})
 if(context.deploy.context!=='deploy-preview'||Date.now()>1797866249713)return reject()
 const store=getDeployStore('sandbox-receipt')
 const id='749805e7-902d-462b-b0c9-482984682def'
 if(req.method==='GET'){
  const body=await store.get(id)
  return body?new Response(body,{headers:{'cache-control':'no-store'}}):reject()
 }
 const signature=req.headers.get('stripe-signature')
 if(req.method!=='POST'||!signature)return reject()
 const body=await req.text()
 if(body.length>65536)return reject()
 const event=JSON.parse(body)
 if(event.livemode!==false||event.type!=='checkout.session.completed'||event.data?.object?.metadata?.booking_id!==id)return new Response(null,{status:204})
 const key=randomBytes(32),iv=randomBytes(12)
 const cipher=createCipheriv('aes-256-gcm',key,iv)
 const ciphertext=Buffer.concat([cipher.update(JSON.stringify({signature,body})),cipher.final()])
 const wrapped=publicEncrypt({key:`-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmWrCtE3ugHC/4Ceo4QHB
d1VWDu5bqNpPvJ/QTZ/yIWJYUHP90dIllQf/1ut0nxqvtt1ZBAVUVztIozp2x6kH
sJ68MJmgFLX9qejlu4R3iXbSAeOPOnzds5t7f1GYSAP5Z1Gf5e48XUqlAd8t6jBx
dKmUv4HOeqtoTU7MPt4GPlhdYG1JrOW4yJ3Dt/8Cd95/8uLKh9hXrJeQzzk4T0BS
V/sOaIUfQNq/689Ov466d8rris6PAHSxz9ZeWioEP3zcrAclPwVP5ez3lXsNmMRp
fBQvJUDOkdpN3PIGl3en42U/2enOWQr2Reuj8l8qZev8IIFI8V+RG85QqzYfXY2W
wQIDAQAB
-----END PUBLIC KEY-----`,oaepHash:'sha256'},key)
 await store.setJSON(id,[wrapped,iv,cipher.getAuthTag(),ciphertext].map(b=>b.toString('base64')))
 return new Response(null,{status:204})
}