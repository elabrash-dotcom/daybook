-- Read-only preflight. Does not modify Storage or the cash_events table.
-- Supply exact, recent Jetson read-back acknowledgements for the pilot only.
-- Each row must come from an authenticated device-scoped audit that opened the
-- original and the annotated frame and durably saved this exact label/version.
-- Do not fill this from an old filename list or copy cloud labels into it.
with jetson_ack(event_id, device_id, label, labelled_at, verified_at) as (
  select null::uuid, null::uuid, null::text, null::timestamptz, null::timestamptz
  where false
), checked as (
  select e.id, e.snapshot_raw_path, e.snapshot_annotated_path,
    case
      when e.label is null or e.label not in ('confirmed_cash','false_detection') or e.labelled_at is null then 'unreviewed'
      when e.preserve is distinct from false or e.match_locked is distinct from false then 'protected'
      when e.labelled_at > now() - interval '24 hours' then 'correction_window'
      when not exists (
        select 1 from jetson_ack a where a.event_id = e.id and a.device_id = e.device_id
          and a.label = e.label and a.labelled_at = e.labelled_at
          and a.verified_at >= greatest(e.labelled_at, now() - interval '24 hours')
          and a.verified_at <= now()
      ) then 'awaiting_jetson_confirmation'
      else 'passes_file_and_label_gate'
    end as state
  from public.cash_events e
  where e.snapshot_raw_path is not null or e.snapshot_annotated_path is not null
), assets as (
  select distinct c.id, c.state, p.path
  from checked c cross join lateral (values (c.snapshot_raw_path), (c.snapshot_annotated_path)) p(path)
  where p.path is not null
)
select a.state, count(distinct a.id) as events, count(o.id) as existing_images,
  coalesce(sum((o.metadata->>'size')::bigint), 0) as existing_bytes
from assets a left join storage.objects o on o.bucket_id = 'cash-snapshots' and o.name = a.path
group by a.state order by a.state;

-- A passing result is not a deletion authorization. Before enabling a job:
-- validate owner/device scope and freshness, handle label edits without races,
-- retain the event and an Archived UI indicator, and verify training export.
-- Remove only approved image keys through the Storage API; never delete SQL
-- storage metadata, clips, event records, or Jetson originals.
