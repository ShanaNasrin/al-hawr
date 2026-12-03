-- Order tracking for the Al-Hawr website.
-- Run once in Supabase: Dashboard > SQL Editor > New query > paste > Run.
--
-- Each order gets a long random tracking secret. The website keeps it in the
-- customer's tracking link. Customers can only ever read the ONE order whose
-- secret (or order number + phone) they have, and only these fields: status,
-- pickup time, dishes, total and times. Never names, other phones or notes.
-- The orders table itself stays closed to the public as before.

alter table public.orders
  add column if not exists track_token uuid not null default gen_random_uuid();

create unique index if not exists orders_track_token_key on public.orders (track_token);

-- Status of one order, looked up by its tracking secret.
create or replace function public.track_order(p_token uuid)
returns table (
  id bigint,
  status text,
  pickup text,
  items jsonb,
  total numeric,
  created_at timestamptz,
  ready_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select o.id::bigint, o.status::text, o.pickup::text, o.items::jsonb,
         o.total::numeric, o.created_at, o.ready_at
  from public.orders o
  where o.track_token = p_token
  limit 1;
$$;

-- For customers who lost their link: order number + the full phone number
-- they ordered with gives back the tracking secret.
create or replace function public.find_order(p_id bigint, p_phone text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select o.track_token
  from public.orders o
  where o.id = p_id
    and length(regexp_replace(p_phone, '\D', '', 'g')) >= 7
    and right(regexp_replace(o.phone, '\D', '', 'g'), 10)
      = right(regexp_replace(p_phone, '\D', '', 'g'), 10)
  limit 1;
$$;

revoke all on function public.track_order(uuid) from public;
revoke all on function public.find_order(bigint, text) from public;
grant execute on function public.track_order(uuid) to anon, authenticated;
grant execute on function public.find_order(bigint, text) to anon, authenticated;

-- Make the new functions visible to the website right away.
notify pgrst, 'reload schema';
