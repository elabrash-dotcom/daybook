-- One-time reviewed historic duplicate cleanup. Empty queue has no effect.
create table if not exists public.cash_legacy_archive_queue (
  event_id uuid primary key references public.cash_events(id) on delete restrict,
  raw_path text not null, annotated_path text not null, label text not null, labelled_at timestamptz not null,
  enqueued_at timestamptz not null default now(),
  claimed_at timestamptz, completed_at timestamptz
);
alter table public.cash_legacy_archive_queue enable row level security;
revoke all on table public.cash_legacy_archive_queue from public, anon, authenticated;
grant select,insert on table public.cash_legacy_archive_queue to service_role;

create or replace function public.cash_legacy_archive_protect() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.cash_legacy_archive_queue q where q.event_id=old.id
    and q.claimed_at is not null and q.completed_at is null)
    and (new.label is distinct from old.label or new.labelled_at is distinct from old.labelled_at
      or new.preserve is distinct from old.preserve or new.match_locked is distinct from old.match_locked
      or new.snapshot_annotated_path is distinct from old.snapshot_annotated_path
      or new.snapshot_raw_path is distinct from old.snapshot_raw_path)
  then raise exception 'Snapshot archive pending; try again shortly' using errcode='55000'; end if;
  return new;
end; $$;
create trigger cash_legacy_archive_protect before update on public.cash_events
for each row execute function public.cash_legacy_archive_protect();
revoke all on function public.cash_legacy_archive_protect() from public,anon,authenticated;

create or replace function public.cash_legacy_archive_claim()
returns table(event_id uuid, raw_path text, annotated_path text)
language plpgsql security definer set search_path='' as $$
begin
  if not pg_catalog.pg_try_advisory_xact_lock(726813002) then return; end if;
  return query
  with batch as (
    select e.id
    from public.cash_legacy_archive_queue q
    join public.cash_events e on e.id=q.event_id
    join public.cash_review_receipts a on a.event_id=e.id and a.device_id=e.device_id
    where q.completed_at is null and (q.claimed_at is null or q.claimed_at<now()-interval '5 minutes')
      and e.preserve is false and e.match_locked is false and e.snapshots_archived_at is null
      and e.detected_at<'2026-12-15 03:05:28+00'::timestamptz
      and e.label in ('confirmed_cash','false_detection') and e.label=q.label and e.labelled_at=q.labelled_at
      and e.labelled_at<=now()-interval '24 hours'
      and a.label=e.label and a.labelled_at=e.labelled_at
      and ((a.checked_at>=now()-interval '16 hours' and a.received_at>=now()-interval '16 hours')
        or (q.claimed_at is not null and not exists(select 1 from storage.objects o
          where o.bucket_id='cash-snapshots' and o.name in(q.raw_path,q.annotated_path))))
      and e.snapshot_raw_path=q.raw_path and e.snapshot_annotated_path=q.annotated_path
      and q.raw_path=e.owner_id::text||'/'||e.store_key||'/'||to_char(e.detected_at at time zone 'Australia/Sydney','YYYY-MM-DD')||'/'||e.event_uid||'/raw.jpg'
      and q.annotated_path=e.owner_id::text||'/'||e.store_key||'/'||to_char(e.detected_at at time zone 'Australia/Sydney','YYYY-MM-DD')||'/'||e.event_uid||'/annotated.jpg'
    order by q.claimed_at asc nulls last,q.enqueued_at,e.id
    limit 40 for update of e skip locked
  )
  update public.cash_legacy_archive_queue q set claimed_at=now()
  from batch where q.event_id=batch.id
  returning q.event_id,q.raw_path,q.annotated_path;
end; $$;

create or replace function public.cash_legacy_archive_finish(p_events uuid[]) returns integer
language plpgsql security definer set search_path='' as $$
declare n int;
begin
  if coalesce(cardinality(p_events),0) not between 1 and 40 then return 0; end if;
  perform e.id from public.cash_events e where e.id=any(p_events) order by e.id for update;
  with done as (
    update public.cash_legacy_archive_queue q set completed_at=now()
    where q.event_id=any(p_events) and q.claimed_at is not null and q.completed_at is null
      and not exists(select 1 from storage.objects o where o.bucket_id='cash-snapshots'
        and o.name in(q.raw_path,q.annotated_path))
    returning q.event_id
  )
  update public.cash_events e set snapshot_raw_path=null,snapshot_annotated_path=null,snapshots_archived_at=now()
  from done where done.event_id=e.id;
  get diagnostics n=row_count;
  return n;
end; $$;
revoke all on function public.cash_legacy_archive_claim(),public.cash_legacy_archive_finish(uuid[]) from public,anon,authenticated;
grant execute on function public.cash_legacy_archive_claim(),public.cash_legacy_archive_finish(uuid[]) to service_role;