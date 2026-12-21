import {reconcile} from '../recovery/rules.mjs'
// In-memory adapter for the opt-in PR demo. Never calls external APIs.
export function previewClient(){
 const user={id:'preview',email:'customer@example.invalid'}
 const tables={businesses:[],provider_preferences:[],open_slots:[],bookings:[],catalogue_items:[],marketplace_subcategories:[]}
 const links=new Map();let id=0
 return {
  async recovery(action,provider,rule){
   if(action==='status')return {rows:[...links.values()]}
   const prior=links.get(provider)
   const clear=()=>{tables.open_slots=tables.open_slots.filter(x=>x.source!==provider)}
   if(action==='disconnect'){clear();links.delete(provider);return {}}
   if(action==='connect'){
    clear()
    const start=Math.ceil((Date.now()+3600000)/1800000)*1800000
    const candidates=Array.from({length:rule.horizon*48},(_,i)=>({id:'sample-'+i,start:start+i*1800000,end:start+i*1800000+rule.duration*60000,match:true,version:1}))
    const {items}=await reconcile(rule,[],candidates,async()=>true)
    links.set(provider,{provider,rule,items:items.slice(0,1),health:!rule.enabled?'Automatic publishing off':items.length?'Ready for a cancellation':'No matching time in this window'})
    return {}
   }
   if(!prior?.items.length)throw Error('Enable publishing and choose a longer window.')
   const event=prior.items[0],free=action==='cancel'
   const {slots}=await reconcile(prior.rule,prior.items,[{...event,cancelled:true,version:2}],async()=>free)
   clear()
   if(slots.length){
    const s=slots[0],r=prior.rule
    tables.open_slots.unshift({id:String(++id),business_id:tables.businesses[0].id,businesses:tables.businesses[0],
     title:r.title,slot_type:'service',source:provider,quantity_available:1,status:'open',price_cents:r.discount??r.price,
     regular_price_cents:r.price,start_at:s.start,end_at:s.end,expires_at:s.start})
   }
   prior.health=slots.length?'Published · see Customer':'Withdrawn · time unavailable'
   prior.checked_at=new Date().toISOString()
   return {}
  },
  auth:{
   getSession:async()=>({data:{session:{user}}}),
   onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})
  },
  from(name){
   const rows=tables[name],filters=[]
   let single=false
   return {
    select(){return this},
    order(){return this},
    limit(){return this},
    maybeSingle(){single=true;return this},
    eq(k,v){if(!k.includes('.'))filters.push(row=>row[k]===v);return this},
    gt(k,v){filters.push(row=>row[k]>v);return this},
    delete(){return {match:async values=>{
     tables[name]=rows.filter(row=>!Object.entries(values).every(([k,v])=>row[k]===v))
     return {}
    }}},
    async insert(row){
     rows.unshift({...row,id:String(++id),...(name==='open_slots'?{businesses:tables.businesses[0]}:{})})
     return {}
    },
    then(resolve){
     const data=rows.filter(row=>filters.every(f=>f(row))).map(row=>({...row}))
     return resolve({data:single?data[0]||null:data})
    }
   }
  },
  async rpc(name,args){
   const slot=tables.open_slots.find(s=>s.id===args.p_slot_id),qty=args.p_quantity
   if(name!=='book_open_slot'||!slot||['google','square'].includes(slot.source)||Date.parse(slot.expires_at)<=Date.now()||
      !Number.isInteger(qty)||qty<1||qty>slot.quantity_available)
    return {error:{message:'This quantity is no longer available.'}}
   slot.quantity_available-=qty
   if(!slot.quantity_available)slot.status='booked'
   const booking={id:String(++id),customer_id:user.id,customer_name:args.p_customer_name,
    open_slots:slot,quantity:qty,status:'Simulated',payment_status:'Demo only'}
   tables.bookings.unshift(booking)
   return {data:booking.id}
  }
 }
}