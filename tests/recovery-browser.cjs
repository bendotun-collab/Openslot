const {chromium}=require('playwright-core'),assert=require('node:assert/strict')
;(async()=>{
const b=await chromium.launch({channel:'chrome',args:['--disable-gpu']})
try{
for(const width of [375,1366]){
const p=await b.newPage({viewport:{width,height:850}})
p.setDefaultTimeout(8000);p.on('pageerror',e=>console.log(e.message))
await p.goto('http://127.0.0.1:4173/?demo=1')
const click=text=>p.getByText(text,{exact:true}).first().click(),fill=(k,v)=>p.locator('[name='+k+']').fill(v)
async function check(){assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow '+width)}
await check();await click('Business Dashboard');await click('Connect my booking system');await p.getByLabel('Business name').fill('Test');await click('Create business profile');await click('Google Calendar');await p.getByText('Google Calendar ✓ Saved').waitFor();await check()
for(const [provider,title] of [['google','Consultation'],['square','Haircut']]){
 await p.getByLabel('Booking platform').selectOption(provider)
 await p.getByLabel('Automatically publish').check()
 await click('Save simulation rule')
 await p.getByText(/Ready for a cancellation/).waitFor()
 await click('Simulate cancellation')
 await p.getByText(/Published · see Customer/).waitFor()
 await check()
 await click('Customer')
 const card=p.locator('article').filter({hasText:title})
 await card.getByText('Confirm with business').waitFor()
 assert.equal(await card.getByRole('button').count(),0)
 await check()
 await click('Business Dashboard');await click('Connect my booking system')
 await p.getByLabel('Booking platform').selectOption(provider)
 await click('Simulate external rebooking')
 await p.getByText(/Withdrawn · time unavailable/).waitFor()
 await click('Customer');await card.waitFor({state:'detached'})
 await click('Business Dashboard');await click('Connect my booking system')
 console.log(width,provider,'PASS')
}
}
}finally{await b.close()}
})()