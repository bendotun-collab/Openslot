const day=86400000
export function validate(rule){
 const {provider,title,resource,service,location,price,discount,duration,horizon,days,open,close,enabled}=rule
 const text=x=>typeof x==='string'&&x.trim()&&x.length<=160
 const clock=x=>/^([01]\d|2[0-3]):[0-5]\d$/.test(x)
 if(!['google','square'].includes(provider)||![title,resource,service,location].every(text)||
    !Number.isInteger(price)||price<100||price>9999999||
    (discount!=null&&(!Number.isInteger(discount)||discount<100||discount>=price))||
    !Number.isInteger(duration)||duration<5||duration>480||
    !Number.isInteger(horizon)||horizon<1||horizon>30||
    !Array.isArray(days)||!days.length||!days.every(d=>Number.isInteger(d)&&d>=0&&d<7)||
    !clock(open)||!clock(close)||open>=close||typeof enabled!=='boolean')throw Error('Invalid rule')
 return {provider,title,resource,service,location,price,discount,duration,horizon,days,open,close,enabled}
}
const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',hourCycle:'h23',weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
function local(ms){
 const x=Object.fromEntries(fmt.formatToParts(ms).map(p=>[p.type,p.value]))
 return {date:x.year+x.month+x.day,day:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(x.weekday),time:x.hour+':'+x.minute}
}
function eligible(r,start,end,now){
 if(!(start>now&&start<=now+r.horizon*day&&end-start===r.duration*60000))return false
 const a=local(start),b=local(end)
 return a.date===b.date&&r.days.includes(a.day)&&a.time>=r.open&&b.time<=r.close
}
// A first observation, disappearance or arbitrary free interval never creates inventory.
export async function reconcile(rule,previous,changes,isFree,now=Date.now()){
 const r=validate(rule),items=new Map(),slots=[]
 if(!r.enabled)return {items:[],slots}
 for(const x of previous||[])if(x.start>now)items.set(x.id,x)
 for(const x of changes){
  if(!x.id)continue
  const old=items.get(x.id)
  if(old&&x.version<old.version)continue
  if(x.cancelled){
   if(old&&(!x.start||old.start===x.start)&&(!x.changed))
    items.set(x.id,{...old,version:x.version||old.version,cancelled:true})
   else items.delete(x.id)
  }else if(x.match&&eligible({...r,horizon:365},x.start,x.end,now)){
   items.set(x.id,{id:x.id,start:x.start,end:x.end,version:x.version,cancelled:false})
  }else items.delete(x.id)
 }
 for(const [id,x] of items){
  if(!x.cancelled)continue
  if(!eligible(r,x.start,x.end,now)||!await isFree(x)){items.delete(id);continue}
  if(slots.some(s=>Date.parse(s.start)<x.end&&Date.parse(s.end)>x.start))continue
  slots.push({start:new Date(x.start).toISOString(),end:new Date(x.end).toISOString()})
 }
 return {items:[...items.values()],slots}
}