begin;
set local request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
insert into auth.users(id) values(auth.uid());
insert into businesses(owner_id,name,business_type,stripe_account_id) values(auth.uid(),'Test','catering','acct_sample');
insert into open_slots(business_id,slot_type,title,start_at,expires_at,price_cents,quantity_available,listing)
 select id,'catering','Sample',now()-interval '1 hour',now()+interval '2 hours',1500,5,'{"kind":"food"}' from businesses;
select book_open_slot(id,5,'sample','test@example.invalid',null) from open_slots;
update bookings set stripe_payment_intent_id=:'intent',payment_status='paid',status='confirmed',checkout_tax_cents=:tax
 where amount_cents+customer_fee_cents+:tax=:paid;
set local role service_role;
select record_booking_refund(:'intent',:'first','cad',:partial);
do $$begin
 if not exists(select from bookings where payment_status='partially_refunded' and refunded_cents=900 and status='confirmed')
 or not exists(select from open_slots where quantity_available=0) then raise exception 'Partial mismatch'; end if;
end$$;
select record_booking_refund(:'intent',:'last','cad',:balance);
select record_booking_refund(:'intent',:'last','cad',:balance);
do $$begin
 if (select count(*) from booking_refunds)<>2
 or not exists(select from bookings where payment_status='refunded' and refunded_cents=8400 and status='cancelled')
 or not exists(select from open_slots where quantity_available=5 and status='open')
 then raise exception 'Full refund mismatch'; end if;
end$$;
rollback;