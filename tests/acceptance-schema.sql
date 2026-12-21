-- For the disposable CLI stack only. Run after hosted-refunds.sql.
\i supabase/migrations/20261001_marketplace_categories.sql
\i supabase/migrations/20261001_catalogue.sql
alter table businesses add stripe_onboarding_complete boolean default false;
grant usage on schema public to anon, authenticated, service_role;
grant select on businesses,open_slots,marketplace_categories,marketplace_subcategories,catalogue_items to anon,authenticated;
grant select on bookings to authenticated;
grant insert,update,delete on businesses,open_slots,catalogue_items to authenticated;
grant all on all tables in schema public to service_role;
notify pgrst,'reload schema';