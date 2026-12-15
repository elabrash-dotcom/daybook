create table if not exists public.cash_review_receipts (
  event_id uuid primary key references public.cash_events(id) on delete cascade,
  device_id uuid not null,
  label text not null check (label in ('confirmed_cash','false_detection')),
  labelled_at timestamptz not null,
  checked_at timestamptz not null,
  received_at timestamptz not null default now(),
  raw_sha256 text not null check (raw_sha256 ~ '^[a-f0-9]{64}$'),
  annotated_sha256 text not null check (annotated_sha256 ~ '^[a-f0-9]{64}$')
);
alter table public.cash_review_receipts enable row level security;
revoke all on table public.cash_review_receipts from public, anon, authenticated;
grant select on table public.cash_review_receipts to service_role;

create or replace function public.cash_record_review_receipt(
  p_owner uuid, p_device uuid, p_store text, p_uid text, p_label text,
  p_labelled_at timestamptz, p_checked_at timestamptz, p_raw_sha256 text, p_annotated_sha256 text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_saved uuid;
begin
  if p_label is null or p_label not in ('confirmed_cash','false_detection')
     or p_labelled_at is null or p_checked_at is null
     or p_checked_at < greatest(p_labelled_at, now() - interval '20 minutes')
     or p_checked_at > now() + interval '2 minutes'
     or p_raw_sha256 is null or p_annotated_sha256 is null
     or p_raw_sha256 !~ '^[a-f0-9]{64}$' or p_annotated_sha256 !~ '^[a-f0-9]{64}$'
  then return false; end if;
  select e.id into v_event from public.cash_events e
   where e.owner_id=p_owner and e.device_id=p_device and e.store_key=p_store
     and e.event_uid=p_uid and e.label=p_label and e.labelled_at=p_labelled_at
   for update;
  if not found then return false; end if;
  insert into public.cash_review_receipts as prior(event_id,device_id,label,labelled_at,checked_at,raw_sha256,annotated_sha256)
  values (v_event,p_device,p_label,p_labelled_at,p_checked_at,p_raw_sha256,p_annotated_sha256)
  on conflict(event_id) do update set device_id=excluded.device_id,label=excluded.label,labelled_at=excluded.labelled_at,
    checked_at=excluded.checked_at,received_at=now(),raw_sha256=excluded.raw_sha256,annotated_sha256=excluded.annotated_sha256
  where prior.labelled_at<excluded.labelled_at or
    (prior.labelled_at=excluded.labelled_at and prior.checked_at<=excluded.checked_at)
  returning event_id into v_saved;
  return v_saved is not null;
end;
$$;
revoke all on function public.cash_record_review_receipt(uuid,uuid,text,text,text,timestamptz,timestamptz,text,text) from public, anon, authenticated;
grant execute on function public.cash_record_review_receipt(uuid,uuid,text,text,text,timestamptz,timestamptz,text,text) to service_role;