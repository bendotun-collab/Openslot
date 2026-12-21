-- Disposable runner database only.
\i supabase/schema.sql
alter table businesses add stripe_account_id text;
alter table bookings add customer_name text,add customer_email text,add customer_phone text,add booking_reference text,add amount_cents integer,add payment_status text,add confirmed_at timestamptz,add stripe_checkout_session_id text,add stripe_payment_intent_id text,add currency text default 'cad';
\i supabase/migrations/20261206_payment_lifecycle.sql
\i supabase/migrations/20261221_manual.sql
\i supabase/migrations/20261222_refund_sync.sql
begin;
set local request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
insert into auth.users(id) values(auth.uid());
insert into businesses(owner_id,name,business_type,stripe_account_id) values(auth.uid(),'Test','catering','acct_sample');
insert into open_slots(business_id,slot_type,title,start_at,expires_at,price_cents,quantity_available,listing)
 select id,'catering','Sample',now()-interval '1 hour',now()+interval '2 hours',1500,5,'{"kind":"food"}' from businesses;
select book_open_slot(id,5,'sample','test@example.invalid',null) from open_slots;
update bookings set stripe_payment_intent_id='pi_demo',payment_status='paid',status='confirmed',checkout_tax_cents=0;
set local role service_role;
do $$
begin
 if public.record_booking_refund('pi_demo','re_first','cad',900)<>'partially_refunded'
    then raise exception 'Partial refund failed'; end if;
 if not exists(select from open_slots where quantity_available=0) then raise exception 'Partial restock'; end if;
 perform public.record_booking_refund('pi_demo','re_balance','cad',7500);
 perform public.record_booking_refund('pi_demo','re_balance','cad',7500);
 if not exists(select from open_slots where quantity_available=5 and status='open') or
    not exists(select from bookings where refunded_cents=8400 and payment_status='refunded' and status='cancelled')
    then raise exception 'Full refund or duplicate failed'; end if;
end $$;
rollback;