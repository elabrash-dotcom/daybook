// Register (cash drawer) rows in the POS sync: validation, storage, sync log, agent instructions.
import test from "node:test";
import assert from "node:assert/strict";
import { cleanDrawer, handleCashSync } from "../../supabase/functions/agent-gateway/cash_phase2.ts";
import { INSTRUCTIONS } from "../../supabase/functions/agent-gateway/stockwise_def.ts";

const MCC = "744a2cca-638a-41ee-ae7c-9930877b7c7c", FAIRFIELD = "3f8758cf-c1db-43d8-8082-ccac8fca6409";
const drawer = (o = {}) => ({ store_id: MCC, store_key: "mcc", source_uuid: "drw-1", opened_at: "2026-12-04T10:30:28+11:00", business_date: "2026-12-04", reason: "Manual open (no sale)", manual_reason: "Getting change", note: "for the bus", staff: "Yusief", receipt: "", cash_amount: 0, outcome: "opened", ...o });

test("a register opening is accepted and normalised (UTC time, trimmed text)", () => {
  const c = cleanDrawer(drawer({ reason: "  Shift   start " }));
  assert.deepEqual([c.reason, c.opened_at, c.store_key, c.outcome, c.cash_amount], ["Shift start", "2026-12-03T23:30:28.000Z", "mcc", "opened", 0]);
});
test("rejected: other stores, bad ids/time/date, absurd amounts; text is length-bounded", () => {
  for (const [name, d] of [["Fairfield", drawer({ store_id: FAIRFIELD, store_key: "mccfairfield" })], ["wrong store id", drawer({ store_id: FAIRFIELD })], ["no id", drawer({ source_uuid: "" })], ["bad time", drawer({ opened_at: "yesterday" })], ["bad date", drawer({ business_date: "4/12" })], ["huge amount", drawer({ cash_amount: 1e9 })], ["nan amount", drawer({ cash_amount: "abc" })]]) assert.equal(cleanDrawer(d), null, name);
  assert.equal(cleanDrawer(drawer({ note: "x".repeat(900) })).note.length, 300);
  assert.equal(cleanDrawer(null), null);
});

const fakeSb = () => {
  const st = { drawers: [], logs: [], rpcs: [] };
  const q = (table) => { const api = { select() { return api; }, eq() { return api; }, in() { return api; }, gt() { return api; }, gte() { return api; }, lt() { return api; }, limit() { return api; }, maybeSingle: async () => ({ data: table === "cash_reconciliation_settings" ? { window_seconds: 120, ambiguity_seconds: 15, pending_minutes: 15, clock_offset_seconds: 0 } : null }),
    upsert(rows) { if (table === "cash_drawer_events") st.drawers.push(...rows); return Promise.resolve({ error: null }); },
    insert(row) { if (table === "cash_sync_log") st.logs.push(row); return Promise.resolve({ error: null }); },
    then(res) { return Promise.resolve({ data: [], error: null }).then(res); } }; return api; };
  return { from: q, rpc: async (n, a) => { st.rpcs.push([n, a]); return { data: { ok: true, matched: 0 }, error: null }; }, ...st };
};
const reply = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
const post = (sb, body) => handleCashSync(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), { id: "a", owner_id: "o" }, sb, reply);

test("sync with only register rows: stored, counted in the log, and the till matcher runs after reconciliation", async () => {
  const sb = fakeSb(); const r = await (await post(sb, { payments: [], drawer_openings: [drawer(), drawer({ source_uuid: "drw-2", reason: "Shift end" })] })).json();
  assert.deepEqual([r.ok, r.accepted, r.drawer], [true, 0, 2]);
  assert.deepEqual(sb.drawers.map((x) => [x.owner_id, x.source_uuid]), [["o", "drw-1"], ["o", "drw-2"]]);
  assert.equal(sb.logs[0].drawer_count, 2);
  assert.deepEqual(sb.rpcs.map((x) => x[0]), ["cash_apply_reconciliation", "cash_apply_drawer_match"]);
  assert.deepEqual([sb.rpcs[1][1].p_owner, sb.rpcs[1][1].p_store, sb.rpcs[1][1].p_window], ["o", "mcc", 120]);
});
test("an older agent that sends no register rows still works (nothing stored, count 0)", async () => {
  const sb = fakeSb(); const r = await (await post(sb, { payments: [] })).json();
  assert.deepEqual([r.ok, r.drawer], [true, 0]); assert.equal(sb.drawers.length, 0); assert.equal(sb.logs[0].drawer_count, 0);
});
test("one bad register row refuses the whole request (400) and stores nothing", async () => {
  const sb = fakeSb(); const res = await post(sb, { payments: [], drawer_openings: [drawer(), drawer({ store_id: FAIRFIELD })] });
  assert.equal(res.status, 400); assert.equal(sb.drawers.length, 0); assert.equal(sb.logs.length, 0);
});
test("too many register rows is refused (413)", async () => {
  const rows = Array.from({ length: 301 }, (_, i) => drawer({ source_uuid: "d" + i }));
  assert.equal((await post(fakeSb(), { payments: [], drawer_openings: rows })).status, 413);
});
test("agent instructions: Part C reads the register log for MCC, all reasons, and sends drawer_openings", () => {
  for (const must of ["Part C", "cash_drawer_openings", "drawer_openings", "Do NOT filter by reason", "744a2cca-638a-41ee-ae7c-9930877b7c7c"]) assert.ok(INSTRUCTIONS.includes(must), must);
});
