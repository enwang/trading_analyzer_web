-- TEMPLATE — copy into any NEW migration that creates a table in "public".
-- From Oct 30, 2026 Supabase no longer auto-grants Data API access to new
-- public tables (Supabase notice, Oct 20, 2026). Without these GRANTs the
-- table returns "permission denied" via supabase-js / PostgREST / GraphQL
-- even when RLS and policies are correct. Existing tables are unaffected.
--
-- Replace public.<table> and keep the RLS policy lines you already write.

-- grant select on public.<table> to anon;
grant select, insert, update, delete on public.<table> to authenticated;
grant select, insert, update, delete on public.<table> to service_role;

-- Then the usual:
-- alter table public.<table> enable row level security;
-- create policy "..." on public.<table> for all using (auth.uid() = user_id);
