import React,{useState,useEffect} from 'react'
import {supabase} from './supabase'

const providers={google:'Google Calendar',square:'Square Appointments'}
export function Paths({business,path,choose,notice}){
 const [saved,save]=useState([])
 useEffect(()=>{if(business)supabase.from('provider_preferences').select('provider').eq('business_id',business.id).then(({data,error})=>error?notice(error.message):save(data.map(x=>x.provider)))},[business?.id])
 async function toggle(provider){
  const table=supabase.from('provider_preferences')
  const row={business_id:business.id,provider}
  const remove=saved.includes(provider)
  const {error}=await(remove?table.delete().match(row):table.insert(row))
  if(error)return notice(error.message)
  save(prev=>remove?prev.filter(x=>x!==provider):[...prev,provider])
 }
 return <><div className="paths">
 {[
 ['connect','I have a booking system','Choose a provider for automatic cancellation recovery when sync launches.','Connect my booking system'],
 ['manual','I want to create a listing','Publish meals, products, services or appointments directly on OpenSlot.','Create a listing manually']
 ].map(([key,title,copy,label])=><section className="panel" key={key}><h2>{title}</h2><p>{copy}</p><button className="dark" aria-pressed={path===key} onClick={()=>choose(key)}>{label}</button></section>)}
 </div>
 {path==='connect'&&<section className="panel"><h2>Booking preferences</h2><p>Account connection and sync are coming later. {business?'Save one or both preferences.':'Create your profile below to save your provider preferences.'}</p>
 {Object.entries(providers).map(([id,label])=><button className="provider" key={id} disabled={!business} aria-pressed={saved.includes(id)} onClick={()=>toggle(id)}>{label}{saved.includes(id)?' ✓ Saved':''}</button>)}</section>}</>
}
const types={food:'Prepared food',product:'Product',service:'Service',appointment:'Appointment',events:'Event space',dining:'Dining'}
export const money=n=>'$'+(n/100).toFixed(2)
export function Details({s}){
 const d=s.listing
 if(!d)return null
 return <div className="details">
 {/^https:\/\//i.test(d.photo)&&<img loading="lazy" referrerPolicy="no-referrer" src={d.photo} alt={s.title}/>}
 <b>{types[d.kind]} · {d.area}</b><p>{s.description}</p>
 <p>{d.address} · {s.fulfilment==='pickup'?'Pickup':'On site'} until {new Date(s.end_at).toLocaleString()}</p>
 <p>{d.instructions}</p>{d.allergens&&<p>Allergens and handling · {d.allergens}</p>}
 <p>Cancellation and refunds · {d.terms}</p>
 {s.regular_price_cents>s.price_cents&&<del>{money(s.regular_price_cents)}</del>}
 </div>
}
export function Manual({business,done,setNotice}){
 const [busy,lock]=useState(false),[items,list]=useState([])
 const [kind,change]=useState(({catering:'food',dining:'dining',events:'events'})[business.category_id]||'service')
 const pickup=['food','product'].includes(kind)
 useEffect(()=>{supabase.from('catalogue_items').select('*').eq('business_id',business.id).eq('active',true).order('name').then(({data})=>list(data||[]))},[business.id])
 function fill(e){
  const i=items.find(x=>x.id===e.target.value),f=e.target.form.elements
  f.namedItem('title').value=i?.name||''
  f.description.value=i?.description||''
  f.price.value=i?.default_price_cents==null?'':i.default_price_cents/100
 }
 async function submit(e){
  e.preventDefault()
  const v=Object.fromEntries([...new FormData(e.currentTarget)].map(([k,x])=>[k,x.trim()]))
  const start=new Date(v.start),end=new Date(v.end)
  const regular=Math.round(v.price*100),price=v.discount?Math.round(v.discount*100):regular
  if(!v.title||!v.address||!v.area||!v.terms||!v.instructions||!v.description||(kind==='food'&&!v.allergens))return setNotice('Complete all required fields.')
  if(end<=start||end<=new Date()||(!pickup&&start<=new Date()))return setNotice('Choose a valid window. Appointments must start in the future.')
  if(v.discount&&price>=regular)return setNotice('Discounted price must be below regular price.')
  const tax=Math.round(v.tax*100)
  if(tax>price)return setNotice('Included tax exceeds the selling price.')
  const category=kind==='food'?'catering':['events','dining'].includes(kind)?kind:'service'
  lock(true)
  const {error}=await supabase.from('open_slots').insert({
   business_id:business.id,catalogue_item_id:v.item||null,source:'manual',status:'open',
   slot_type:category==='events'?'service':category,category_id:category,
   subcategory_id:category===business.category_id?business.subcategory_id:null,
   title:v.title,description:v.description,regular_price_cents:regular,price_cents:price,
   quantity_available:Number(v.quantity),party_size:Number(v.party)||null,
   start_at:start.toISOString(),end_at:end.toISOString(),expires_at:(pickup?end:start).toISOString(),
   fulfilment:pickup?'pickup':'onsite',
   listing:{kind,address:v.address,area:v.area,photo:v.photo,terms:v.terms,instructions:v.instructions,
    allergens:v.allergens,attested:v.eligible==='on',tax}
  })
  lock(false)
  setNotice(error?error.message:'Published. View your listing in Explore.')
  if(!error)done()
 }
 const amount={min:0,max:99999,step:0.01}
 function field(name,label,type='text',props={}){
  return <label key={name}>{label}<input required name={name} type={type} maxLength={500} {...props}/></label>
 }
 return <section className="panel"><h2>Create a listing</h2>
 <p>Use local device time. Pickup items can sell until the window closes. Other bookings close at the start.</p>
 <form className="two" onSubmit={submit}>
 <label>Listing category<select value={kind} onChange={e=>change(e.target.value)}>{Object.entries(types).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 {!!items.length&&<label>Catalogue<select name="item" onChange={fill}><option value="">One-off listing</option>{items.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</select></label>}
 {field('title','Listing name')}{field('quantity','Available quantity','number',{min:1,max:9999,defaultValue:1})}
 {kind==='dining'&&field('party','Party size','number',{min:1})}
 {field('description','Description')}{field('photo','Photo URL (optional)','url',{required:false,pattern:'https://.+'})}
 {field('price','Regular price (CAD, tax included)','number',amount)}
 {field('discount','Discounted price (optional)','number',{...amount,required:false})}
 {field('tax','Tax included per unit (CAD)','number',{...amount,defaultValue:0})}
 {field('address','Business address')}{field('area','Neighbourhood')}
 {field('start',pickup?'Pickup starts':'Starts','datetime-local')}{field('end',pickup?'Pickup ends':'Ends','datetime-local')}
 {field('instructions','Fulfilment instructions')}{field('terms','Cancellation and refund terms')}
 {kind==='food'&&<>{field('allergens','Allergens, storage and safe handling')}
 <label><input type="checkbox" name="eligible" required/> I am eligible to sell this food and meet applicable food premises, preparation, temperature control and transport requirements.</label></>}
 <button className="dark" disabled={busy}>Publish OpenSlot</button>
 </form></section>
}