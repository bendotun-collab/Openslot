// In-memory adapter for the opt-in PR demo. Never calls external APIs.
export function previewClient(){
 const user={id:'preview',email:'customer@example.invalid'}
 const tables={businesses:[],provider_preferences:[],open_slots:[],bookings:[],catalogue_items:[],marketplace_subcategories:[]}
 let id=0
 return {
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
   if(name!=='book_open_slot'||!slot||Date.parse(slot.expires_at)<=Date.now()||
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