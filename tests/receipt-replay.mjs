// Verify a signed-receipt projection against a disposable Supabase DB on the runner.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'

const run=process.argv[2]
assert.match(run,/^[a-f0-9]{32}$/)
const response=await fetch('https://deploy-preview-3--obaopenslot.netlify.app/.netlify/functions/sandbox-receipt?run='+run,{redirect:'error'})
assert.equal(response.status,200)
const {pay,refunds}=await response.json()
assert.equal(pay.currency,'cad')
assert.equal(pay.total,8400)
assert.equal(pay.tax,0)
assert.match(pay.intent,/^[a-f0-9]{64}$/)
refunds.sort((a,b)=>a.amount-b.amount)
assert.deepEqual(refunds.map(r=>r.amount),[900,7500])
for(const r of refunds){
 assert.equal(r.intent,pay.intent)
 assert.equal(r.currency,pay.currency)
 assert.match(r.id,/^[a-f0-9]{64}$/)
}
const args=['-X','-v','ON_ERROR_STOP=1','postgresql://postgres:postgres@127.0.0.1:54322/postgres']
for(const [key,value] of Object.entries({intent:'pi_'+pay.intent,paid:pay.total,tax:pay.tax,
 first:'re_'+refunds[0].id,last:'re_'+refunds[1].id,partial:refunds[0].amount,balance:refunds[1].amount})){
 args.push('-v',key+'='+value)
}
execFileSync('psql',[...args,'-f','tests/receipt-replay.sql'],{stdio:'inherit'})
console.log('Netlify sandbox payment, partial refund, full refund and repeat delivery verified')