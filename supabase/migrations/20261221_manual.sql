begin;
alter table public.open_slots add column listing jsonb,
 add column if not exists regular_price_cents integer;
alter table public.bookings add column customer_fee_cents integer,
 add column checkout_tax_cents integer check(checkout_tax_cents>=0);
create table public.provider_preferences (
 business_id uuid references public.businesses on delete cascade,
 provider text check(provider in ('google','square')),
 primary key(business_id,provider)
);
alter table public.provider_preferences enable row level security;
grant select,insert,delete on public.provider_preferences to authenticated;
create policy own_preferences on public.provider_preferences for all to authenticated
 using(exists(select from public.businesses b where b.id=business_id and b.owner_id=auth.uid()))
 with check(exists(select from public.businesses b where b.id=business_id and b.owner_id=auth.uid()));
create or replace function public.book_open_slot(p_slot_id uuid,p_quantity integer default 1,p_customer_name text default null,p_customer_email text default null,p_customer_phone text default null)
returns uuid language plpgsql security definer set search_path=public as $$
declare s public.open_slots%rowtype; bid uuid; paid_required boolean;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 select * into s from public.open_slots where id=p_slot_id for update;
 if not found or s.status<>'open' or s.expires_at<=now() or (s.start_at is not null and s.start_at<=now() and coalesce(s.listing->>'kind','') not in ('food','product')) then raise exception 'Slot unavailable'; end if;
 if p_quantity is null or p_quantity<1 or s.quantity_available<p_quantity then raise exception 'Insufficient availability'; end if;
 paid_required:=coalesce(s.price_cents,0)>0;
 if paid_required and not exists(select 1 from public.businesses where id=s.business_id and stripe_account_id is not null) then raise exception 'Provider has not connected Stripe'; end if;
 insert into public.bookings(slot_id,customer_id,quantity,customer_name,customer_email,customer_phone,booking_reference,amount_cents,customer_fee_cents,status,payment_status,confirmed_at)
 values(s.id,auth.uid(),p_quantity,p_customer_name,p_customer_email,p_customer_phone,'OS-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),coalesce(s.price_cents,0)*p_quantity,round(coalesce(s.price_cents,0)*p_quantity*0.12),case when paid_required then 'pending' else 'confirmed' end,case when paid_required then 'unpaid' else 'not_required' end,case when paid_required then null else now() end) returning id into bid;
 update public.open_slots set quantity_available=quantity_available-p_quantity,status=case when quantity_available-p_quantity=0 then 'booked'::public.slot_status else status end where id=s.id;
 return bid;
end $$;
revoke all on function public.book_open_slot(uuid,integer) from public,anon,authenticated;
revoke all on function public.book_open_slot(uuid,integer,text,text,text) from public,anon;
grant execute on function public.book_open_slot(uuid,integer,text,text,text) to authenticated;
create or replace function public.release_checkout_reservation(p_booking_id uuid,p_session_id text,p_reason text)
returns boolean language plpgsql security definer set search_path=public as $$
declare b public.bookings%rowtype;
begin
 if p_reason not in ('expired','failed') or p_reason is null or p_session_id is null then raise exception 'Invalid release'; end if;
 select * into b from public.bookings where id=p_booking_id for update;
 if not found or b.stripe_checkout_session_id is distinct from p_session_id then return false; end if;
 if b.payment_status in ('expired','failed') and b.inventory_released_at is not null then return true; end if;
 if b.payment_status<>'pending' or b.status<>'pending' or b.inventory_released_at is not null then return false; end if;
 update public.bookings set status='cancelled',payment_status=p_reason,inventory_released_at=now() where id=b.id;
 update public.open_slots set quantity_available=quantity_available+b.quantity,status=case when status='booked' and expires_at>now() and (start_at is null or start_at>now() or listing->>'kind' in ('food','product')) then 'open'::public.slot_status when status='booked' then 'expired'::public.slot_status else status end where id=b.slot_id;
 return true;
end $$;
revoke all on function public.release_checkout_reservation(uuid,text,text) from public,anon,authenticated;
grant execute on function public.release_checkout_reservation(uuid,text,text) to service_role;
commit;
