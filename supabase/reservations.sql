-- Al-Hawr: table reservation requests from the website.
-- Run once in Supabase: Dashboard > SQL Editor > New query > paste > Run.
-- Safe to run more than once.
--
-- Guests can only SEND a request, through request_reservation(). They can't
-- read, change or list reservations. The logged-in restaurant owner (merchant
-- portal) can see and update their own. Every request starts as 'pending'
-- until the restaurant confirms it.

-- ─── 1. Table ───────────────────────────────────────────────────────────────
create table if not exists public.reservations (
  id             bigint generated always as identity primary key,
  restaurant_id  uuid not null references public.restaurants (id) on delete cascade,
  guest_name     text not null,
  phone          text not null,
  email          text not null,
  party_size     int  not null check (party_size between 1 and 20),
  requested_date date not null,
  requested_time time not null,
  note           text not null default '',
  -- pending → confirmed / declined; cancelled if the guest calls to cancel
  status         text not null default 'pending'
                 check (status in ('pending', 'confirmed', 'declined', 'cancelled')),
  -- for a later "check your request" link or the acknowledgement email
  lookup_token   uuid not null default gen_random_uuid() unique,
  ack_email_sent_at timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists reservations_by_day
  on public.reservations (restaurant_id, requested_date, requested_time);

create or replace function public.touch_reservation() returns trigger
language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
drop trigger if exists reservations_touch on public.reservations;
create trigger reservations_touch before update on public.reservations
  for each row execute function public.touch_reservation();

-- ─── 2. Who can see what ────────────────────────────────────────────────────
alter table public.reservations enable row level security;

drop policy if exists "owner manages reservations" on public.reservations;
create policy "owner manages reservations" on public.reservations for all to authenticated
  using (exists (select 1 from public.restaurants r where r.id = restaurant_id and r.owner_id = auth.uid()))
  with check (exists (select 1 from public.restaurants r where r.id = restaurant_id and r.owner_id = auth.uid()));

-- No policy for anon: the public can't touch the table directly.
revoke all on public.reservations from anon;

-- Live updates in the portal.
do $$ begin
  alter publication supabase_realtime add table public.reservations;
exception when duplicate_object or undefined_object then null;
end $$;

-- ─── 3. Opening hours (Portland time) ───────────────────────────────────────
-- Returns true when a table can be booked at that day and time:
-- Tue–Fri 11:00–13:30 and 16:00–21:30, Sat 16:00–21:30, Sun 13:00–21:00,
-- closed Monday. (Last seating is 30 minutes before closing.)
create or replace function public.reservation_slot_ok(p_date date, p_time time)
returns boolean
language sql immutable
as $$
  select case extract(isodow from p_date)::int
    when 1 then false
    when 6 then p_time between time '16:00' and time '21:30'
    when 7 then p_time between time '13:00' and time '21:00'
    else p_time between time '11:00' and time '13:30'
      or p_time between time '16:00' and time '21:30'
  end;
$$;

-- ─── 4. The website calls this ──────────────────────────────────────────────
--   POST /rest/v1/rpc/request_reservation
--   { "p_name": "Nadia", "p_phone": "+1 503 555 0100", "p_email": "nadia@example.com",
--     "p_date": "2026-12-12", "p_time": "19:00", "p_party": 4, "p_note": "Patio if possible" }
-- Returns [{ reservation_id, status }]. Refusals come back as error P0001 with
-- a message the website shows to the guest as written.
create or replace function public.request_reservation(
  p_name  text,
  p_phone text,
  p_email text,
  p_date  date,
  p_time  time,
  p_party int,
  p_note  text default ''
)
returns table (reservation_id bigint, status text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  r public.restaurants;
  now_local timestamp := now() at time zone 'America/Los_Angeles';
  digits text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  new_row public.reservations;
begin
  select * into r from public.restaurants order by created_at limit 1;
  if r.id is null then raise exception 'Restaurant not found' using errcode = 'P0001'; end if;

  if coalesce(length(trim(p_name)), 0) < 1 or length(p_name) > 80 then
    raise exception 'Enter your name' using errcode = 'P0001'; end if;
  if length(digits) < 7 or length(digits) > 15 then
    raise exception 'Enter a phone number we can call' using errcode = 'P0001'; end if;
  if p_email is null or length(p_email) > 254
     or trim(p_email) !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then
    raise exception 'Enter a valid email address' using errcode = 'P0001'; end if;
  if p_party is null or p_party < 1 or p_party > 20 then
    raise exception 'Party size must be between 1 and 20. For bigger groups, please call us' using errcode = 'P0001'; end if;
  if p_date is null or p_time is null then
    raise exception 'Choose a date and time' using errcode = 'P0001'; end if;
  if (p_date + p_time) < now_local + interval '1 hour' then
    raise exception 'Choose a time at least one hour from now' using errcode = 'P0001'; end if;
  if p_date > now_local::date + 90 then
    raise exception 'We take requests up to 90 days ahead' using errcode = 'P0001'; end if;
  if not public.reservation_slot_ok(p_date, p_time) then
    raise exception 'We are closed at that time. Please choose another time' using errcode = 'P0001'; end if;

  -- Stop floods: at most 3 open requests per phone number in a day,
  -- and at most 30 requests in 10 minutes for the whole site.
  if (select count(*) from public.reservations x
      where regexp_replace(x.phone, '\D', '', 'g') = digits
        and x.created_at > now() - interval '24 hours') >= 3 then
    raise exception 'You already sent several requests today. Please call us to change them' using errcode = 'P0001'; end if;
  if (select count(*) from public.reservations x
      where x.created_at > now() - interval '10 minutes') >= 30 then
    raise exception 'We are getting a lot of requests right now. Please try again in a few minutes or call us' using errcode = 'P0001'; end if;

  insert into public.reservations
    (restaurant_id, guest_name, phone, email, party_size, requested_date, requested_time, note)
  values
    (r.id, trim(p_name), trim(p_phone), lower(trim(p_email)), p_party, p_date, p_time,
     left(coalesce(trim(p_note), ''), 500))
  returning * into new_row;

  return query select new_row.id, new_row.status;
end;
$$;

revoke all on function public.request_reservation(text, text, text, date, time, int, text) from public;
grant execute on function public.request_reservation(text, text, text, date, time, int, text) to anon, authenticated;

notify pgrst, 'reload schema';
