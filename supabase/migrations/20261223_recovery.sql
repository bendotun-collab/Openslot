begin;
create table public.recovery_links (
 id uuid primary key default gen_random_uuid(),
 business_id uuid not null references public.businesses on delete cascade,
 provider text not null check(provider in ('google','square')),
 rule jsonb not null,
 sealed text not null,
 merchant text,
 revision integer not null default 0,
 checked_at timestamptz,
 health text not null default 'pending',
 unique(business_id,provider)
);
create index recovery_merchant on public.recovery_links(merchant);
create table public.recovery_states(
 digest text primary key,
 owner_id uuid not null,
 business_id uuid not null references public.businesses on delete cascade,
 rule jsonb not null,
 expires_at timestamptz not null default now()+interval '10 minutes'
);
alter table public.recovery_states enable row level security;
alter table public.recovery_links enable row level security;
revoke all on public.recovery_links,public.recovery_states from public,anon,authenticated;
grant all on public.recovery_links,public.recovery_states to service_role;

create unique index recovered_time on public.open_slots(business_id,source,start_at)
 where source in ('google','square');
-- Neither read-only adapter can guarantee an exclusive provider hold.
create function public.guard_recovered_slot() returns trigger language plpgsql
 security definer set search_path='' as $$
begin
 if exists(select from public.open_slots where id=new.slot_id and source in ('google','square')) then
  raise exception 'Provider confirmation required';
 end if;
 return new;
end $$;
revoke all on function public.guard_recovered_slot() from public,anon,authenticated;
create trigger block_unheld_booking before insert or update of slot_id on public.bookings
 for each row execute function public.guard_recovered_slot();
create policy manual_changes_only on public.open_slots as restrictive for all to authenticated
 using(true) with check(source='manual');
create policy keep_provider_source on public.open_slots as restrictive for update to authenticated
 using(source='manual');

create function public.reconcile_recovery(p_id uuid,p_revision integer,p_sealed text,p_slots jsonb,p_health text)
 returns boolean language plpgsql security invoker set search_path='' as $$
declare link public.recovery_links%rowtype; entry jsonb; a timestamptz; z timestamptz;
begin
 select * into link from public.recovery_links where id=p_id for update;
 if not found or link.revision<>p_revision then return false; end if;
 if p_health<>'ok' or (link.rule->>'enabled')::boolean is not true then p_slots:='[]'; end if;
 update public.open_slots s set status='cancelled',quantity_available=0
 where s.business_id=link.business_id and s.source=link.provider and s.status='open'
 and not exists(select from jsonb_array_elements(p_slots) j where (j->>'start')::timestamptz=s.start_at);
 for entry in select value from jsonb_array_elements(p_slots) loop
  a:=(entry->>'start')::timestamptz; z:=(entry->>'end')::timestamptz;
  if a<=now() or z<=a then continue; end if;
  insert into public.open_slots(business_id,source,slot_type,category_id,title,start_at,end_at,expires_at,
   price_cents,regular_price_cents,quantity_available,status,fulfilment,description)
  values(link.business_id,link.provider,'service','service',link.rule->>'title',a,z,least(a,now()+interval '5 minutes'),
   coalesce((link.rule->>'discount')::integer,(link.rule->>'price')::integer),(link.rule->>'price')::integer,1,'open','onsite',
   'Confirm directly with the business before attending.')
  on conflict(business_id,source,start_at) where source in ('google','square')
  do update set status='open',quantity_available=1,expires_at=excluded.expires_at,end_at=excluded.end_at,
   price_cents=excluded.price_cents,regular_price_cents=excluded.regular_price_cents,title=excluded.title,
   created_at=case when public.open_slots.status='open' then public.open_slots.created_at else now() end
  where public.open_slots.status in ('open','cancelled','expired');
 end loop;
 update public.recovery_links set revision=revision+1,health=p_health,sealed=p_sealed,
 checked_at=case when p_health='ok' then now() else checked_at end where id=p_id;
 return true;
end $$;
revoke all on function public.reconcile_recovery(uuid,integer,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.reconcile_recovery(uuid,integer,text,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;