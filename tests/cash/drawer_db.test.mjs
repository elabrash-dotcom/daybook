// Register (cash drawer) matching on real PostgreSQL using the real migrations.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DB = "cashdrawer_" + process.pid;
const psql = (db, sql, file) => { const r = spawnSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", "-X", "-d", db, "-t", "-A", ...(file ? ["-f", file] : ["-c", sql])], { encoding: "utf8" }); return { ok: r.status === 0, out: (r.stdout || "").trim(), err: r.stderr || "" }; };
const q = (sql) => { const r = psql(DB, sql); assert.ok(r.ok, r.err + "\n" + sql); return r.out; };
const A = "aaaaaaaa-0000-0000-0000-000000000001", B = "bbbbbbbb-0000-0000-0000-000000000002", DEV = "dddddddd-0000-0000-0000-00000000000a";
const STORE = "744a2cca-638a-41ee-ae7c-9930877b7c7c";
const T0 = "2026-12-04 00:00:00+00";
const ev = (uid, secs, extra = "") => q(`insert into cash_events(owner_id,device_id,store_key,event_uid,detected_at,match_status${extra ? "," + extra.split("=")[0] : ""}) values ('${A}','${DEV}','mcc','${uid}','${T0}'::timestamptz + interval '${secs} seconds','unmatched'${extra ? ",'" + extra.split("=")[1] + "'" : ""})`);
const dr = (uid, secs, reason, extra = {}) => q(`insert into cash_drawer_events(owner_id,store_key,store_id,source_uuid,opened_at,reason,manual_reason,staff,outcome,business_date) values ('${A}','mcc','${STORE}','${uid}','${T0}'::timestamptz + interval '${secs} seconds','${reason}','${extra.m || ""}','${extra.staff || "Yusief"}','${extra.outcome || "opened"}','2026-12-04')`);
const run = (offset = 0) => JSON.parse(q(`select public.cash_apply_drawer_match('${A}','mcc','${T0}'::timestamptz - interval '1 hour','${T0}'::timestamptz + interval '4 hours',${offset},120)`));
const link = (uid) => q(`select coalesce(d.reason,'-') || '|' || coalesce(e.drawer_delta_seconds::text,'-') from cash_events e left join cash_drawer_events d on d.id=e.drawer_event_id where e.event_uid='${uid}'`);

test.before(() => {
  assert.ok(psql("postgres", "select 1").ok, "no local postgres");
  assert.ok(psql("postgres", `create database ${DB}`).ok);
  for (const f of ["supabase_stub.sql", "phase2_stub.sql", "../../supabase/migrations/20261113_cash_audit_phase1.sql", "../../supabase/migrations/20261115_cash_audit_phase2.sql", "../../supabase/migrations/20261116_cash_sync.sql", "../../supabase/migrations/20261118_cash_drawer.sql"]) { const r = psql(DB, "", path.join(here, f)); assert.ok(r.ok, f + ": " + r.err); }
  q(`insert into auth.users(id,email) values ('${A}','a@x'),('${B}','b@x'); insert into agent_devices(id,owner_id,label,channel,store_key,token_hash) values ('${DEV}','${A}','jetson','camera','mcc','h1');`);
});
test.after(() => { psql("postgres", `drop database if exists ${DB} with (force)`); });

test("migration re-runs cleanly (additive, idempotent)", () => {
  assert.ok(psql(DB, "", path.join(here, "../../supabase/migrations/20261118_cash_drawer.sql")).ok);
});

test("a camera event within 2 minutes of a non-sale opening is linked to it, with the gap", () => {
  dr("d-shift", 1000, "Shift start"); ev("e-shift", 1024);
  dr("d-manual", 2000, "Manual open (no sale)", { m: "Getting change" }); ev("e-manual", 1998);
  assert.equal(run().linked, 2);
  assert.equal(link("e-shift"), "Shift start|24.0");
  assert.equal(link("e-manual"), "Manual open (no sale)|-2.0");
});

test("outside the window: not linked. Failed openings and sale openings never count", () => {
  ev("e-far", 3000); dr("d-far", 3000 + 200, "Shift end");
  ev("e-sale", 4000); dr("d-sale", 4001, "Cash sale"); dr("d-ticket", 4002, "Repair payment");
  ev("e-failed", 5000); dr("d-failed", 5001, "Manual open (no sale)", { outcome: "failed" });
  run();
  assert.equal(link("e-far"), "-|-");
  assert.equal(link("e-sale"), "-|-", "a sale opening is matched through the invoice/ticket, not the register link");
  assert.equal(link("e-failed"), "-|-");
});

test("nearest opening wins; several detections can share one opening", () => {
  dr("d-n1", 6000, "Shift end"); dr("d-n2", 6050, "Manual open (no sale)"); ev("e-n1", 6040); ev("e-n2", 6005); ev("e-n3", 6070);
  run();
  assert.equal(link("e-n1"), "Manual open (no sale)|-10.0");
  assert.equal(link("e-n2"), "Shift end|5.0");
  assert.equal(link("e-n3"), "Manual open (no sale)|20.0");
});

test("the clock offset is applied like payment matching", () => {
  ev("e-off", 7090); dr("d-off", 7000, "Shift start");     // camera clock runs 90 s ahead
  run(0); assert.equal(link("e-off"), "Shift start|90.0");   // 90 s is inside 120 s anyway
  ev("e-off2", 7160); dr("d-off2", 7200, "Shift end");      // 160 s early
  run(0); assert.equal(link("e-off2"), "Shift end|-40.0");  // nearest by raw time is d-off2 (-40) — fine
  q(`delete from cash_events where event_uid in ('e-off','e-off2')`);
  ev("e-off3", 8200); dr("d-off3", 8000, "Shift start");    // 200 s apart
  run(0); assert.equal(link("e-off3"), "-|-");
  run(100); assert.equal(link("e-off3"), "Shift start|100.0"); // camera clock 100 s ahead: now within the window
});

test("it is display only: match_status, payment links and labels are untouched; re-running is stable", () => {
  q(`update cash_events set label='confirmed_cash' where event_uid='e-shift'`);
  const before = q(`select string_agg(event_uid||match_status||coalesce(label,'-')||coalesce(matched_payment_id::text,'-'),',' order by event_uid) from cash_events`);
  run(0); run(0);
  assert.equal(q(`select string_agg(event_uid||match_status||coalesce(label,'-')||coalesce(matched_payment_id::text,'-'),',' order by event_uid) from cash_events`), before);
  assert.equal(link("e-shift"), "Shift start|24.0");
});

test("deleting a register row unlinks the event (no dangling link) and the owner key is unique", () => {
  assert.equal(psql(DB, `insert into cash_drawer_events(owner_id,store_key,store_id,source_uuid,opened_at,business_date) values ('${A}','mcc','${STORE}','d-shift',now(),'2026-12-04')`).ok, false, "same StockWise row cannot be stored twice");
  q(`delete from cash_drawer_events where source_uuid='d-manual'`);
  assert.equal(link("e-manual").split("|")[0], "-");
});

test("RLS: the owner reads their register rows; another owner and anonymous users see none; nobody can write", () => {
  const as = (role, uid, sql) => psql(DB, `set role ${role}; select set_config('request.jwt.claim.sub','${uid}',false); select set_config('request.jwt.claims', '{"sub":"${uid}","role":"${role}"}', false); ${sql}`);
  assert.ok(Number(as("authenticated", A, "select count(*) from cash_drawer_events").out.split("\n").pop()) > 0);
  assert.equal(as("authenticated", B, "select count(*) from cash_drawer_events").out.split("\n").pop(), "0");
  assert.equal(as("authenticated", A, `insert into cash_drawer_events(owner_id,store_key,store_id,source_uuid,opened_at,business_date) values ('${A}','mcc','${STORE}','hack',now(),'2026-12-04')`).ok, false);
  assert.equal(as("authenticated", A, `select public.cash_apply_drawer_match('${A}','mcc',now(),now(),0,120)`).ok, false, "the matcher function is not callable by signed-in users");
  assert.equal(as("anon", A, "select count(*) from cash_drawer_events").ok, false);
});
