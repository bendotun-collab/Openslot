begin;
alter table public.bookings add column refunded_cents integer not null default 0 check (refunded_cents >= 0);
create unique index bookings_payment_intent_unique on public.bookings(stripe_payment_intent_id)
 where stripe_payment_intent_id is not null;

create table public.booking_refunds (
 stripe_refund_id text primary key,
 booking_id uuid not null references public.bookings(id),
 amount_cents integer not null check (amount_cents > 0),
 recorded_at timestamptz not null default now()
);
create index booking_refunds_booking on public.booking_refunds(booking_id);
alter table public.booking_refunds enable row level security;
revoke all on public.booking_refunds from public, anon, authenticated;

-- Only signed, successful refund objects reach this service-role RPC.
create function public.record_booking_refund(
 p_intent text, p_refund text, p_currency text, p_amount integer
) returns text language plpgsql security invoker set search_path='' as $$
declare
 b public.bookings%rowtype;
 total bigint;
 cumulative bigint;
 restored boolean := false;
begin
 if p_amount is null or p_amount<=0 or p_refund is null or p_refund !~ '^re_[a-zA-Z0-9]+$'
    or p_intent is null or p_intent !~ '^pi_[a-zA-Z0-9]+$' then
  raise exception 'Invalid refund';
 end if;
 select * into b from public.bookings where stripe_payment_intent_id=p_intent for update;
 -- A refund may arrive before checkout.session.completed. Request a retry.
 if not found then return 'retry'; end if;
 if lower(b.currency) is distinct from lower(p_currency) or p_currency is null then
  raise exception 'Refund currency mismatch';
 end if;
 if exists(select from public.booking_refunds where stripe_refund_id=p_refund) then
  if not exists(select from public.booking_refunds where stripe_refund_id=p_refund
      and booking_id=b.id and amount_cents=p_amount) then raise exception 'Conflicting refund'; end if;
  return 'duplicate';
 end if;
 if b.payment_status is null or b.payment_status not in ('paid','partially_refunded') then
  raise exception 'Invalid payment state';
 end if;
 total := b.amount_cents::bigint + coalesce(b.customer_fee_cents,0) + coalesce(b.checkout_tax_cents,0);
 cumulative := b.refunded_cents::bigint + p_amount;
 if total is null or cumulative>total then raise exception 'Refund exceeds payment'; end if;
 insert into public.booking_refunds(stripe_refund_id,booking_id,amount_cents)
 values(p_refund,b.id,p_amount);
 if cumulative=total and b.inventory_released_at is null and b.status='confirmed' then
  update public.open_slots set quantity_available=quantity_available+b.quantity,status='open'
   where id=b.slot_id and status in ('open','booked') and expires_at>clock_timestamp()
    and (start_at is null or start_at>clock_timestamp() or listing->>'kind' in ('food','product'))
    and (end_at is null or end_at>clock_timestamp());
  restored := found;
 end if;
 update public.bookings set refunded_cents=cumulative,
  payment_status=case when cumulative=total then 'refunded' else 'partially_refunded' end,
  status=case when cumulative=total and status='confirmed' then 'cancelled' else status end,
  inventory_released_at=case when restored then now() else inventory_released_at end
 where id=b.id;
 return case when cumulative=total then 'refunded' else 'partially_refunded' end;
end $$;
grant select,insert on public.booking_refunds to service_role;
revoke all on function public.record_booking_refund(text,text,text,integer) from public,anon,authenticated;
grant execute on function public.record_booking_refund(text,text,text,integer) to service_role;
commit;
