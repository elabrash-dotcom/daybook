-- Cash Audit: register (cash drawer) log. Additive and idempotent. Nothing here changes how camera events match sales.
-- StockWise records every time the till opens (shift start/end, manual open, refund, sale...). The agent copies the rows here
-- during a POS sync; a deterministic function links camera detections to the nearest non-sale opening.
create table if not exists public.cash_drawer_events (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references auth.users (id) on delete cascade,
  store_key     text not null check (store_key ~ '^[a-z0-9_-]{1,40}$'),
  store_id      uuid not null,
  source_uuid   text not null check (length(source_uuid) between 1 and 160),   -- StockWise cash_drawer_openings id
  opened_at     timestamptz not null,
  reason        text not null default '' check (length(reason) <= 120),         -- Shift start, Shift end, Manual open (no sale), Cash sale, Repair payment...
  manual_reason text not null default '' check (length(manual_reason) <= 120),  -- Getting change, Cash deposit / removal, Other
  note          text not null default '' check (length(note) <= 300),
  staff         text not null default '' check (length(staff) <= 120),
  receipt       text not null default '' check (length(receipt) <= 80),
  cash_amount   numeric(12, 2),
  outcome       text not null default '' check (length(outcome) <= 60),
  business_date date not null,
  fetched_at    timestamptz not null default now(),
  constraint cash_drawer_events_key unique (owner_id, source_uuid)
);
create index if not exists cash_drawer_events_time on public.cash_drawer_events (owner_id, store_key, opened_at desc);

alter table public.cash_events add column if not exists drawer_event_id uuid references public.cash_drawer_events (id) on delete set null;
alter table public.cash_events add column if not exists drawer_delta_seconds numeric;
alter table public.cash_sync_log add column if not exists drawer_count integer not null default 0 check (drawer_count >= 0);

alter table public.cash_drawer_events enable row level security;
revoke all on public.cash_drawer_events from anon, authenticated;
grant select on public.cash_drawer_events to authenticated;
drop policy if exists cash_drawer_events_select on public.cash_drawer_events;
create policy cash_drawer_events_select on public.cash_drawer_events for select to authenticated using (owner_id = (select auth.uid()));

-- Link each camera event to the nearest till opening that was NOT a sale (sales are matched to invoices/tickets instead).
-- Display only: it never touches match_status, labels or payment links. Same clock-offset convention as payment matching.
create or replace function public.cash_apply_drawer_match(
  p_owner uuid, p_store text, p_from timestamptz, p_to timestamptz, p_offset numeric default 0, p_window numeric default 120
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true),''), nullif(current_setting('request.jwt.claims', true),'')::jsonb->>'role', 'service_role') <> 'service_role' then raise exception 'service role required'; end if;
  update public.cash_events set drawer_event_id = null, drawer_delta_seconds = null
    where owner_id = p_owner and store_key = p_store and detected_at >= p_from and detected_at < p_to and drawer_event_id is not null;
  with cand as (
    select distinct on (e.id) e.id as event_id, d.id as drawer_id,
           extract(epoch from (e.detected_at - d.opened_at)) - coalesce(p_offset, 0) as delta
    from public.cash_events e
    join public.cash_drawer_events d on d.owner_id = e.owner_id and d.store_key = e.store_key
      and lower(d.outcome) in ('opened', '')
      and lower(d.reason) not in ('cash sale', 'repair payment')
      and abs(extract(epoch from (e.detected_at - d.opened_at)) - coalesce(p_offset, 0)) <= p_window
    where e.owner_id = p_owner and e.store_key = p_store and e.detected_at >= p_from and e.detected_at < p_to
    order by e.id, abs(extract(epoch from (e.detected_at - d.opened_at)) - coalesce(p_offset, 0)), d.opened_at
  )
  update public.cash_events e set drawer_event_id = c.drawer_id, drawer_delta_seconds = round(c.delta, 1)
    from cand c where e.id = c.event_id;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'linked', n);
end $$;
revoke all on function public.cash_apply_drawer_match(uuid, text, timestamptz, timestamptz, numeric, numeric) from public, anon, authenticated;
