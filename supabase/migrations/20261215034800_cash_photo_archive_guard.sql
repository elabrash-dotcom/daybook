-- Cloud snapshot cleanup guards. Disabled until a service-role operator sets enabled.
alter table public.cash_events add column if not exists snapshots_archived_at timestamptz;
create table if not exists public.cash_photo_archive_settings (
  device_id uuid primary key,
  enabled boolean not null default false,
  first_detected_at timestamptz not null
);
create table if not exists public.cash_photo_archive_jobs (
  event_id uuid primary key references public.cash_events(id) on delete restrict,
  path text not null,
  state text not null default 'pending' check (state in ('pending','archived')),
  planned_at timestamptz not null default now(),
  completed_at timestamptz
);
alter table public.cash_photo_archive_settings enable row level security;
alter table public.cash_photo_archive_jobs enable row level security;
revoke all on table public.cash_photo_archive_settings, public.cash_photo_archive_jobs from public, anon, authenticated;
grant select,insert,update on table public.cash_photo_archive_settings to service_role;
grant select on table public.cash_photo_archive_jobs to service_role;

create or replace function public.cash_photo_archive_protect() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.cash_photo_archive_jobs j where j.event_id=old.id and j.state='pending')
    and (new.label is distinct from old.label or new.labelled_at is distinct from old.labelled_at
      or new.preserve is distinct from old.preserve or new.match_locked is distinct from old.match_locked
      or new.snapshot_annotated_path is distinct from old.snapshot_annotated_path
      or new.snapshot_raw_path is distinct from old.snapshot_raw_path)
  then raise exception 'Snapshot archive pending; try again shortly' using errcode='55000'; end if;
  if old.snapshots_archived_at is not null
    and (new.label is null or new.label not in ('confirmed_cash','false_detection'))
  then raise exception 'Restore the archived snapshot before returning it to the review queue' using errcode='55000'; end if;
  return new;
end;
$$;
drop trigger if exists cash_photo_archive_protect on public.cash_events;
create trigger cash_photo_archive_protect before update on public.cash_events
for each row execute function public.cash_photo_archive_protect();
revoke all on function public.cash_photo_archive_protect() from public,anon,authenticated;

-- Only the exact, current server receipt and single annotated JPG are eligible.
-- Historic dual-file records are deliberately out of scope for this version.
create or replace function public.cash_photo_archive_claim(p_device uuid)
returns table(event_id uuid, object_path text) language plpgsql security definer set search_path='' as $$
declare ev public.cash_events%rowtype;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(p_device::text, 3989))
  then return; end if;
  if not exists (select 1 from public.cash_photo_archive_settings s where s.device_id=p_device and s.enabled) then return; end if;
  -- Recover an interrupted call for the same immutable key before claiming another.
  select e.* into ev from public.cash_photo_archive_jobs j join public.cash_events e on e.id=j.event_id
   where e.device_id=p_device and j.state='pending' order by j.planned_at limit 1 for update of e;
  if found then
    return query select j.event_id,j.path from public.cash_photo_archive_jobs j where j.event_id=ev.id
       and (not exists(select 1 from storage.objects o where o.bucket_id='cash-snapshots' and o.name=j.path)
         or exists(select 1 from public.cash_review_receipts a where a.event_id=ev.id and a.device_id=ev.device_id
           and a.label=ev.label and a.labelled_at=ev.labelled_at and a.checked_at>=now()-interval '16 hours'
           and a.received_at>=now()-interval '16 hours'));
    return;
  end if;
  select e.* into ev from public.cash_events e
    join public.cash_review_receipts a on a.event_id=e.id
    join public.cash_photo_archive_settings s on s.device_id=e.device_id and s.enabled
  where e.device_id=p_device and e.detected_at>=s.first_detected_at
    and e.label in ('confirmed_cash','false_detection') and e.labelled_at<=now()-interval '24 hours'
    and e.preserve is false and e.match_locked is false
    and a.device_id=e.device_id and a.label=e.label and a.labelled_at=e.labelled_at
    and a.checked_at>=now()-interval '16 hours' and a.received_at>=now()-interval '16 hours'
    and e.snapshot_raw_path is null and e.snapshot_annotated_path is not null
    and e.snapshot_annotated_path = e.owner_id::text||'/'||e.store_key||'/'||
      to_char(e.detected_at at time zone 'Australia/Sydney','YYYY-MM-DD')||'/'||e.event_uid||'/annotated.jpg'
    and e.snapshots_archived_at is null
    and not exists (select 1 from public.cash_photo_archive_jobs j where j.event_id=e.id)
  order by e.labelled_at,e.id limit 1 for update of e skip locked;
  if not found then return; end if;
  insert into public.cash_photo_archive_jobs(event_id,path) values(ev.id,ev.snapshot_annotated_path);
  return query select ev.id,ev.snapshot_annotated_path;
end;
$$;

create or replace function public.cash_photo_archive_finish(p_device uuid,p_event uuid,p_path text) returns boolean
language plpgsql security definer set search_path='' as $$
declare ev public.cash_events%rowtype;
begin
  select e.* into ev from public.cash_events e where e.id=p_event and e.device_id=p_device for update;
  if not found then return false; end if;
  if ev.snapshots_archived_at is not null then
    return exists(select 1 from public.cash_photo_archive_jobs j where j.event_id=p_event and j.path=p_path and j.state='archived');
  end if;
  -- Confirm the object is gone via Storage's managed metadata, never delete that metadata directly.
  if exists(select 1 from storage.objects where bucket_id='cash-snapshots' and name=p_path) then return false; end if;
  update public.cash_photo_archive_jobs j set state='archived',completed_at=now()
   where j.event_id=p_event and j.path=p_path and j.state='pending' and ev.snapshot_annotated_path=p_path;
  if not found then return false; end if;
  update public.cash_events set snapshot_annotated_path=null,snapshots_archived_at=now() where id=p_event;
  return true;
end;
$$;
revoke all on function public.cash_photo_archive_claim(uuid) from public,anon,authenticated;
revoke all on function public.cash_photo_archive_finish(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.cash_photo_archive_claim(uuid) to service_role;
grant execute on function public.cash_photo_archive_finish(uuid,uuid,text) to service_role;