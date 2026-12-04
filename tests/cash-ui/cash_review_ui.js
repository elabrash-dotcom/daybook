// Mobile UI test for Review mode (buttons decide, swipe browses, undo, back, order, resume, failures). Mocked backend.
// Usage: node cash_review_ui.js <dir-with-node_modules/@supabase/supabase-js>   (serve the repo on :8765)
const { chromium, devices } = require('playwright');
const S = process.argv[2];
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const exp = Math.floor(Date.now()/1000) + 36000;
const tok = b64({alg:'HS256',typ:'JWT'}) + '.' + b64({sub:'u1', exp, role:'authenticated', aud:'authenticated'}) + '.sig';
const user = {id:'u1', aud:'authenticated', role:'authenticated', email:'x@example.com', app_metadata:{}, user_metadata:{}, created_at:'2026-01-01T00:00:00Z'};
const sess = {access_token:tok, refresh_token:'r', expires_in:36000, expires_at:exp, token_type:'bearer', user};
const now = Date.now(), N = 60;
const id = i => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const events = Array.from({length:N}, (_, i) => ({ id:id(i), preserve:false, user_hold:false, store_key:'mcc', event_uid:'e'+i, detected_at:new Date(now - (N - i) * 5e3).toISOString(), kind:'cash', confidence:0.5 + (i % 40) / 100, track_id:String(i),
  bbox:null, detections:[], frame_width:3840, frame_height:2160, snapshot_raw_path: i === 6 ? null : 'u1/raw'+i, snapshot_annotated_path: i === 6 ? null : 'u1/ann'+i, clip_path:null,
  match_status: i === 5 ? 'matched' : 'unmatched', matched_payment_id:null, match_delta_seconds:null, match_locked:false, match_note:null, label:null, label_note:null, labelled_at:null,
  matched_payment: i === 5 ? {source_ref:'T00M64', cash_amount:150, total_amount:150, paid_at:new Date(now - (N - 5) * 5e3 + 11e3).toISOString()} : null }));
for(let k = 0; k < 7; k++){ const e = {...events[0], id:id(100 + k), event_uid:'old'+k, detected_at:new Date(now - 3 * 864e5 - (7 - k) * 5e3).toISOString(), snapshot_raw_path:'u1/rawold'+k, snapshot_annotated_path:'u1/annold'+k, match_status:'unmatched', matched_payment:null, label:null}; events.push(e); }
const payments = [], reviews = [], drawers = [];
const patches = [], imgReqs = [], linkCalls = [], errors = []; let failPatch = false;
const svg = (t, c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="${c}"/><rect x="760" y="380" width="120" height="80" fill="none" stroke="#3f3" stroke-width="8"/><text x="60" y="140" font-size="90" fill="#fff">${t}</text></svg>`;

(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({...devices['iPhone 13']});
  await ctx.addInitScript(([k, v]) => { try{ localStorage.setItem(k, v); localStorage.removeItem('rvOrder'); }catch(_){} }, ['sb-scjfvvwylrgpbrmdsjxb-auth-token', JSON.stringify(sess)]);
  await ctx.route('https://cdn.jsdelivr.net/**', r => r.fulfill({path: S + '/node_modules/@supabase/supabase-js/dist/umd/supabase.js', contentType:'application/javascript'}));
  await ctx.route('https://fonts.googleapis.com/**', r => r.fulfill({body:'', contentType:'text/css'}));
  await ctx.route('http://localhost:8765/_img/**', async r => { const n = r.request().url().split('/_img/')[1]; imgReqs.push(n); await new Promise(res => setTimeout(res, 60)); r.fulfill({body: svg(n, /raw/.test(n) ? '#556' : '#654'), contentType:'image/svg+xml'}); });
  await ctx.route('https://scjfvvwylrgpbrmdsjxb.supabase.co/**', async r => {
    const u = new URL(r.request().url()), m = r.request().method(), p = u.pathname;
    const H = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*','access-control-expose-headers':'content-range'};
    const J = (o, st=200) => r.fulfill({status:st, contentType:'application/json', headers:H, body: JSON.stringify(o)});
    if(m === 'OPTIONS') return r.fulfill({status:204, headers:H});
    if(p.endsWith('/cash/sync/status')) return J({ok:true, ready:true, active:null, last_job:null, last_ok:null, scheduled:[], server_time:new Date().toISOString()});
    if(p.endsWith('/cash/images')){ const ids = JSON.parse(r.request().postData()).event_ids; linkCalls.push(ids.length); const items = {};
      for(const x of ids){ const e = events.find(q => q.id === x); if(e) items[x] = {raw: e.snapshot_raw_path ? `http://localhost:8765/_img/raw-${e.event_uid}.svg` : null, annotated: e.snapshot_annotated_path ? `http://localhost:8765/_img/ann-${e.event_uid}.svg` : null, clip:null}; }
      return J({ok:true, items}); }
    if(p.endsWith('/cash/review')){ reviews.push(JSON.parse(r.request().postData())); return J({ok:true}); }
    if(p.startsWith('/functions/v1/agent-gateway')) return J({ok:true});
    if(p.startsWith('/auth/v1/user')) return J(user);
    const cr = list => r.fulfill({status:200, contentType:'application/json', headers:{...H, 'content-range':`0-0/${list.length}`}, body: m === 'HEAD' ? '' : JSON.stringify(list)});
    if(p === '/rest/v1/cash_events'){
      if(m === 'PATCH'){ const b = JSON.parse(r.request().postData() || '{}'), uid = (u.searchParams.get('id') || '').replace('eq.', ''); patches.push({id: uid, ...b});
        if(failPatch) return J({message:'boom'}, 500);
        const e = events.find(q => q.id === uid); if(e){ Object.assign(e, b); if('label' in b) e.labelled_at = b.label ? new Date().toISOString() : null; }
        return r.fulfill({status:200, contentType:'application/json', headers:H, body: JSON.stringify(e ? [{id:uid}] : [])}); }
      let rows = events.slice(); const lab = u.searchParams.get('label');
      for(const v of u.searchParams.getAll('detected_at')){ const [op, ...r] = v.split('.'), t = Date.parse(r.join('.')); if(op === 'gte') rows = rows.filter(e => Date.parse(e.detected_at) >= t); if(op === 'lt') rows = rows.filter(e => Date.parse(e.detected_at) < t); }
      if(lab === 'is.null') rows = rows.filter(e => !e.label); else if(lab === 'not.is.null') rows = rows.filter(e => e.label);
      const ord = u.searchParams.get('order') || '';
      if(ord.startsWith('labelled_at')) rows.sort((a, b) => String(b.labelled_at).localeCompare(String(a.labelled_at))); else rows.sort((a, b) => ord.includes('.asc') ? a.detected_at.localeCompare(b.detected_at) : b.detected_at.localeCompare(a.detected_at));
      const off = +u.searchParams.get('offset') || 0, lim = +u.searchParams.get('limit') || 1000; return cr(rows.slice(off, off + lim));
    }
    if(p === '/rest/v1/cash_drawer_events'){ let rows = drawers.slice(); for(const k of ['gte', 'lte']) for(const v of u.searchParams.getAll('opened_at')){ const [op, ...r] = v.split('.'); if(op === k){ const t = Date.parse(r.join('.')); rows = rows.filter(x => k === 'gte' ? Date.parse(x.opened_at) >= t : Date.parse(x.opened_at) <= t); } } return cr(rows); }
    if(p === '/rest/v1/cash_pos_payments'){ let rows = payments.slice(); for(const k of ['gte', 'lte']) for(const v of u.searchParams.getAll('paid_at')){ const [op, ...r] = v.split('.'); if(op === k){ const t = Date.parse(r.join('.')); rows = rows.filter(x => k === 'gte' ? Date.parse(x.paid_at) >= t : Date.parse(x.paid_at) <= t); } } return cr(rows); }
    if(p === '/rest/v1/agents') return J([{id:'a1', slug:'stockwise', name:'StockWise', description:'', status:'active'}]);
    if(p.startsWith('/rest/v1/')) return cr([]);
    return J({});
  });
  const pg = await ctx.newPage();
  pg.on('pageerror', e => { if(!/rt-settings-app|realtime/.test(e.message)) errors.push(e.message); });
  const ok = (c, m) => { if(!c){ console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
  const ct = () => pg.locator('#rvCt').innerText();
  const photoLoaded = () => pg.waitForFunction(() => { const i = document.querySelector('#rvCard img'); return i && i.complete && i.naturalWidth > 0; }, null, {timeout: 8000});
  const drag = async (dx, steps = 8) => { const b = await pg.locator('#rvStage').boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2; await pg.mouse.move(x, y); await pg.mouse.down(); for(let k = 1; k <= steps; k++) await pg.mouse.move(x + dx * k / steps, y + 4); return {up: () => pg.mouse.up()}; };

  await pg.goto('http://localhost:8765/index.html'); await pg.waitForSelector('[data-cash]', {timeout: 20000}); await pg.click('[data-cash]'); await pg.waitForSelector('[data-rvstart]');
  ok(/Review 60 · Today/.test(await pg.locator('[data-rvstart]').innerText()), 'the button follows the day you picked: ' + (await pg.locator('[data-rvstart]').innerText()).replace(/\n/g, ' '));
  await pg.click('[data-cashf="range.7d"]'); await pg.waitForFunction(() => /Review 67 · Last 7 days/.test(document.querySelector('[data-rvstart]').innerText), null, {timeout: 6000});
  ok(true, 'choosing 7 days changes it to 67 · Last 7 days');
  await pg.click('[data-rvstart]'); await pg.waitForSelector('#rvCard'); await photoLoaded();
  ok(/67 left/.test(await ct()) && /Last 7 days/.test(await ct()) && /ann-old0\.svg/.test(await pg.locator('#rvCard img').evaluate(i => i.src)), 'the review only holds what is in that range, oldest first: ' + await ct());
  ok(!/Today/.test(await pg.locator('#rvCard .rvchip').first().innerText()) && /\d{1,2} \w{3}/.test(await pg.locator('#rvCard .rvchip').first().innerText()), 'the photo shows its date, not just the time: ' + await pg.locator('#rvCard .rvchip').first().innerText());
  await pg.click('[data-rv="close"]'); await pg.waitForSelector('[data-rvstart]');
  await pg.click('[data-cashf="range.today"]'); await pg.waitForFunction(() => /Review 60 · Today/.test(document.querySelector('[data-rvstart]').innerText), null, {timeout: 6000});
  await pg.click('[data-rvstart]'); await pg.waitForSelector('#rvCard'); await photoLoaded();
  ok(/60 left · 0 done/.test(await ct()) && /Today · oldest first/.test(await ct()), 'the counter says what is left and what is done, with the range and order: ' + (await ct()).replace(/\n/g, ' | '));
  ok(/e0\b/.test(await pg.locator('#rvCard img').evaluate(i => i.src)) || /ann-e0\.svg/.test(await pg.locator('#rvCard img').evaluate(i => i.src)), 'oldest detection first (and the annotated photo is shown)');
  const lay = await pg.evaluate(() => { const v = innerHeight, q = s => document.querySelector(s).getBoundingClientRect(); return {v, top: q('.rvtop').height, bar: q('.rvbar').height, stage: q('#rvStage').height, img: q('#rvCard img').height, note: q('.rvnote').height, chip: Math.max(...[...document.querySelectorAll('#rvCard .rvchip')].map(e => e.getBoundingClientRect().height))}; });
  ok(lay.stage / lay.v > 0.74 && lay.top < 56 && lay.bar < 90 && lay.note <= 34 && lay.chip < 26, `slim chrome: photo area ${(100 * lay.stage / lay.v).toFixed(0)}% of the screen, top bar ${lay.top.toFixed(0)}px, message row ${lay.note.toFixed(0)}px, buttons bar ${lay.bar.toFixed(0)}px, chips ${lay.chip.toFixed(0)}px tall`);
  ok(!await pg.locator('.rvedge, .rvtint').count() && await pg.locator('.rvnav').count() === 2, 'no red/green edges any more (swiping does not decide); small ‹ › arrows sit on the photo sides');
  ok(/No sale found/.test(await pg.locator('#rvCard').innerText()) && /\d+:\d\d/.test(await pg.locator('#rvCard').innerText()), 'time, confidence and "No sale found" are shown on the photo');
  await pg.waitForTimeout(500);
  ok(linkCalls[0] >= 8, 'photo links for the next ' + linkCalls[0] + ' are requested in ONE call');
  ok(['ann-e1.svg', 'ann-e2.svg', 'ann-e3.svg'].every(n => imgReqs.includes(n)), 'the next three photos are already downloading in the background');
  ok(/False/.test(await pg.locator('.rvbtn.f').innerText()) && /Cash/.test(await pg.locator('.rvbtn.c').innerText()) && !/[←→]/.test(await pg.locator('.rvbar').innerText()), 'the two buttons are labelled False and Cash (no arrows)');
  await pg.screenshot({path: (process.env.SHOTS || '/tmp') + '/review-1.png'});

  // buttons
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '2'); await photoLoaded();
  ok(patches.at(-1).id === id(0) && patches.at(-1).label === 'confirmed_cash' && Object.keys(patches.at(-1)).length === 2, '👍 saves Confirmed cash for the first one (a single small update)');
  ok(/Cash/.test(await pg.locator('#rvToast').innerText()) && /UNDO/.test(await pg.locator('#rvToast').innerText()), 'an UNDO bar appears');
  const over = await pg.evaluate(() => { const t = document.querySelector('#rvToast').getBoundingClientRect(), hit = r => !(r.right <= t.left || r.left >= t.right || r.bottom <= t.top || r.top >= t.bottom);
    const others = [...document.querySelectorAll('.rvtop button, .rvct, .rvbtn, #rvStage, #rvCard .rvchip, .rvnav')].filter(e => hit(e.getBoundingClientRect())).map(e => e.className || e.id || e.tagName); return others; });
  ok(over.length === 0, 'the UNDO bar covers nothing (top icons, counter, photo, chips, buttons): overlaps = ' + JSON.stringify(over));
  await pg.click('.rvbtn.f'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '3'); await photoLoaded();
  ok(patches.at(-1).id === id(1) && patches.at(-1).label === 'false_detection', '👎 saves False detection for the second');

  // swiping only browses
  let before = patches.length; let d = await drag(-40); await d.up(); await pg.waitForTimeout(300);
  ok(patches.length === before && (await pg.locator('#rvCt').getAttribute('data-i')) === '3', 'a short pull springs back: same photo, nothing changes');
  d = await drag(-260); await d.up(); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '4'); await photoLoaded();
  ok(patches.length === before && events[2].label === null, 'swiping LEFT shows the NEXT photo and decides nothing');
  d = await drag(260); await d.up(); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '3'); await photoLoaded();
  ok(patches.length === before, 'swiping RIGHT goes back to the previous photo, still nothing decided');
  await pg.click('.rvnav.r'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '4'); await pg.click('.rvnav.l'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '3'); await photoLoaded();
  ok(patches.length === before, 'the ‹ › arrows on the photo do the same');
  await pg.click('.rvbtn.f'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '4'); await photoLoaded();
  ok(patches.at(-1).id === id(2) && patches.at(-1).label === 'false_detection', 'the 👎 button saves False');
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '5'); await photoLoaded();
  ok(patches.at(-1).id === id(3) && patches.at(-1).label === 'confirmed_cash', 'the 👍 button saves Cash');

  // undo
  await pg.click('#rvToast b'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '4'); await pg.waitForTimeout(150);
  ok(patches.at(-1).id === id(3) && patches.at(-1).label === null, 'UNDO clears that decision and returns to the same photo');
  ok(events[3].label === null, 'and it is back in the to-review list');
  // back + re-decide jumps forward to where you were
  await pg.click('[data-rv="back"]'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '3'); await photoLoaded();
  ok(/You: .*False/.test(await pg.locator('#rvCard').innerText()), '⟲ Back shows the earlier photo with what you chose');
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '4'); await photoLoaded();
  ok(patches.at(-1).id === id(2) && patches.at(-1).label === 'confirmed_cash' && events[2].label === 'confirmed_cash', 'changing it overwrites the label and returns you to where you were (not the start)');
  // matched event and a missing photo
  await pg.click('.rvbtn.f'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '5'); await pg.waitForTimeout(100);
  await pg.click('.rvbtn.f'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '6'); await photoLoaded();
  ok(/T00M64/.test(await pg.locator('#rvCard').innerText()) && /\$150/.test(await pg.locator('#rvCard').innerText()), 'a matched detection shows its sale (T00M64 $150) on the photo and stays in the queue');
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '7'); await pg.waitForTimeout(300);
  ok(/No photo was uploaded/.test(await pg.locator('#rvCard').innerText()), 'a detection with no photo says so (and can still be decided)');
  // raw / boxes chip, and zoom
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '8'); await photoLoaded();
  const s1 = await pg.locator('#rvCard img').evaluate(i => i.src); await pg.click('[data-rv="side"]'); await pg.waitForFunction(o => { const i = document.querySelector('#rvCard img'); return i && i.src !== o && i.naturalWidth > 0; }, s1, {timeout: 6000});
  ok(/raw-e7\.svg/.test(await pg.locator('#rvCard img').evaluate(i => i.src)), 'the Boxes/Raw chip flips to the raw frame');
  await pg.click('[data-rv="side"]'); await photoLoaded();
  const pinch = async (from, to) => pg.evaluate(([f, t]) => { const st = document.querySelector('#rvStage'), b = st.getBoundingClientRect(), cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const ev = (type, id, x) => st.dispatchEvent(new PointerEvent(type, {pointerId: id, pointerType: 'touch', clientX: x, clientY: cy, bubbles: true, isPrimary: id === 1}));
    ev('pointerdown', 1, cx - f / 2); ev('pointerdown', 2, cx + f / 2); for(let k = 1; k <= 6; k++){ const w = f + (t - f) * k / 6; ev('pointermove', 1, cx - w / 2); ev('pointermove', 2, cx + w / 2); } ev('pointerup', 1, cx - t / 2); ev('pointerup', 2, cx + t / 2); }, [from, to]);
  const scaleOf = () => pg.locator('#rvCard img').evaluate(i => { const m = /scale\(([\d.]+)\)/.exec(i.style.transform); return m ? +m[1] : 1; });
  const beforeZoom = patches.length; await pinch(80, 240); const z1 = await scaleOf();
  ok(z1 > 2 && z1 <= 6, 'pinching out two fingers zooms the photo in (' + z1.toFixed(1) + '×)');
  const d2 = await drag(-260); await d2.up(); await pg.waitForTimeout(250);
  ok(patches.length === beforeZoom && (await pg.locator('#rvCt').getAttribute('data-i')) === '8', 'while zoomed a long drag moves the photo and does NOT decide anything');
  await pinch(240, 60); await pg.waitForTimeout(300);
  ok(await scaleOf() === 1, 'pinching back in returns to normal size');
  await pinch(80, 200); await pg.mouse.click(200, 400); await pg.waitForTimeout(80); await pg.mouse.click(200, 400); await pg.waitForTimeout(300);
  ok(await scaleOf() === 1, 'double-tap while zoomed resets the zoom');
  await pg.mouse.click(200, 400); await pg.waitForTimeout(80); await pg.mouse.click(200, 400); await pg.waitForTimeout(300);
  ok(await scaleOf() > 2, 'double-tap on a normal photo zooms in');
  // zoom happens where you pinch: pinching a corner brings that corner up, no dragging needed
  await pg.mouse.click(200, 400); await pg.waitForTimeout(60); await pg.mouse.click(200, 400); await pg.waitForTimeout(300);
  if(await scaleOf() > 1) { await pg.mouse.click(200, 400); await pg.waitForTimeout(60); await pg.mouse.click(200, 400); await pg.waitForTimeout(300); }
  const geoNow = () => pg.evaluate(() => { const st = document.querySelector('#rvStage').getBoundingClientRect(), i = document.querySelector('#rvCard img').getBoundingClientRect(); return {sl: st.left, sr: st.right, st: st.top, sb: st.bottom, l: i.left, r: i.right, t: i.top, b: i.bottom}; });
  const pinchAt = (fx, fy, f, to) => pg.evaluate(([x, y, a, b]) => { const stg = document.querySelector('#rvStage'); const ev = (type, id, px) => stg.dispatchEvent(new PointerEvent(type, {pointerId: id, pointerType: 'touch', clientX: px, clientY: y, bubbles: true, isPrimary: id === 1}));
    ev('pointerdown', 1, x - a / 2); ev('pointerdown', 2, x + a / 2); for(let k = 1; k <= 6; k++){ const w = a + (b - a) * k / 6; ev('pointermove', 1, x - w / 2); ev('pointermove', 2, x + w / 2); } ev('pointerup', 1, x - b / 2); ev('pointerup', 2, x + b / 2); }, [fx, fy, f, to]);
  let g0 = await geoNow(); await pinchAt(g0.l + 24, g0.t + 24, 70, 240); await pg.waitForTimeout(200);
  let g1 = await geoNow(), sc = await scaleOf();
  ok(sc > 2 && Math.abs((g1.l + 24 * sc) - (g0.l + 24)) < 25 && g1.l > g1.sl - 150, 'pinching on the TOP-LEFT corner zooms into that corner: the spot under your fingers stays put (it moved ' + Math.abs((g1.l + 24 * sc) - (g0.l + 24)).toFixed(0) + 'px; zooming from the centre would have shifted it ~' + ((sc - 1) * (g0.r - g0.l) / 2).toFixed(0) + 'px), ' + sc.toFixed(1) + '×');
  await pinchAt(g1.sl + 200, g1.st + 200, 240, 60); await pg.waitForTimeout(300); ok(await scaleOf() === 1, 'pinching back in resets');
  g0 = await geoNow(); await pinchAt(g0.r - 24, g0.b - 24, 70, 240); await pg.waitForTimeout(200); g1 = await geoNow(); sc = await scaleOf();
  ok(sc > 2 && Math.abs((g1.r - 24 * sc) - (g0.r - 24)) < 25 && g1.r < g1.sr + 150, 'pinching on the BOTTOM-RIGHT corner zooms into that corner too (the spot under your fingers moved ' + Math.abs((g1.r - 24 * sc) - (g0.r - 24)).toFixed(0) + 'px)');
  await pinchAt(g1.sl + 200, g1.st + 200, 240, 60); await pg.waitForTimeout(300);
  g0 = await geoNow(); const mx = g0.l + 30, my = g0.t + 30; await pg.mouse.click(mx, my); await pg.waitForTimeout(60); await pg.mouse.click(mx, my); await pg.waitForTimeout(300); g1 = await geoNow();
  ok(await scaleOf() > 2 && Math.abs((g1.l + 30 * (await scaleOf())) - (g0.l + 30)) < 25, 'double-tapping near a corner zooms in right there too');
  { const gz = await geoNow(), d3 = await drag(300); await d3.up(); await pg.waitForTimeout(250); const gp = await geoNow(); ok(gp.l <= gp.sl + 1, 'dragging a zoomed photo never pulls it past its own edge (left edge ' + gp.l.toFixed(0) + ')'); }
  await pg.mouse.click(200, 400); await pg.waitForTimeout(60); await pg.mouse.click(200, 400); await pg.waitForTimeout(300);
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '9'); await photoLoaded();
  ok(await scaleOf() === 1, 'the next photo always starts at normal size');
  await pg.screenshot({path: (process.env.SHOTS || '/tmp') + '/review-zoom.png'});
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '10'); await photoLoaded();
  events[7].label = null; patches.length && 0;

  // save failure: never skipped, retry works
  failPatch = true; await pg.click('.rvbtn.f'); await pg.waitForSelector('#rvToast.bad', {timeout: 5000});
  ok(/Couldn.t save/.test(await pg.locator('#rvToast').innerText()) && events[9].label === null, 'if saving fails a red message appears and the decision is not counted as saved');
  failPatch = false; await pg.click('#rvToast b'); await pg.waitForFunction(() => !document.querySelector('#rvToast.bad'), null, {timeout: 5000});
  ok(events[9].label === 'false_detection', 'Retry saves it');

  // recent decisions
  await pg.click('[data-rv="recent"]'); await pg.waitForSelector('#rvList [data-rvopen]');
  ok(await pg.locator('#rvList [data-rvopen]').count() >= 8 && /Recent decisions/.test(await pg.locator('#rvList').innerText()), '☰ lists recent decisions');
  const rows = await pg.locator('#rvList .row').evaluateAll(rs => rs.map(r => ({t: r.innerText, c: getComputedStyle(r).borderLeftColor})));
  ok(rows.every(r => /Today|Yesterday|\w{3} \d/.test(r.t)) && rows.some(r => /👎 FALSE/.test(r.t)) && rows.some(r => /👍 CASH/.test(r.t)), 'every row shows its date and a 👎 FALSE or 👍 CASH tag');
  ok(rows.filter(r => /FALSE/.test(r.t)).every(r => /224, 71, 58/.test(r.c)) && rows.filter(r => /CASH/.test(r.t)).every(r => /47, 166, 106/.test(r.c)), 'false rows have a red edge and cash rows a green edge');
  await pg.locator('#rvList').evaluate(l => { l.scrollTop = 99999; });
  const cb = await pg.locator('#rvList [data-rv="queue"]').boundingBox(); ok(cb && cb.y >= 0 && cb.y < 90 && cb.height >= 40, 'the Close button stays at the top, big enough to tap, even after scrolling the list down (y=' + (cb && cb.y.toFixed(0)) + ', h=' + (cb && cb.height.toFixed(0)) + ')');
  await pg.screenshot({path: (process.env.SHOTS || '/tmp') + '/review-recent.png'});
  await pg.click('#rvList [data-rv="queue"]'); await pg.waitForFunction(() => !document.querySelector('#rvList'), null, {timeout: 4000});
  ok(true, 'Close returns to the review'); await pg.click('[data-rv="recent"]'); await pg.waitForSelector('#rvList [data-rvopen]');
  await pg.click('#rvList [data-rvopen]'); await pg.waitForSelector('#rvCard'); await photoLoaded();
  ok(/You: /.test(await pg.locator('#rvCard').innerText()), 'tapping one opens its photo with your decision');
  const flip = /Cash/.test(await pg.locator('#rvCard').innerText()) ? '.rvbtn.f' : '.rvbtn.c'; await pg.click(flip); await pg.waitForTimeout(300);
  ok(patches.at(-1).label === (flip === '.rvbtn.f' ? 'false_detection' : 'confirmed_cash'), 'and you can change it');
  await pg.click('#rvCard [data-rv="side"]').catch(() => {}); await pg.evaluate(() => { const b = document.querySelector('#rv [data-rv="queue"]'); if(b) b.click(); }); await pg.waitForTimeout(200);

  // close, reopen: only undecided remain; order toggle
  await pg.click('[data-rv="close"]'); await pg.waitForSelector('[data-rvstart]');
  const today = events.slice(0, N), left = today.filter(e => !e.label).length; ok(new RegExp('Review ' + left + ' · Today').test(await pg.locator('[data-rvstart]').innerText()), 'leaving and coming back: it counts only the ones still undecided (' + left + ')');
  await pg.click('[data-rvstart]'); await photoLoaded(); const first = await pg.locator('#rvCard img').evaluate(i => i.src); const firstUndecided = today.find(e => !e.label).event_uid;
  ok(first.includes('ann-' + firstUndecided + '.svg'), 'it resumes at the oldest undecided one (' + firstUndecided + ')');
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '2'); await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '3'); await photoLoaded();
  const here = await pg.locator('#rvCard img').evaluate(i => i.src), leftNow = today.filter(e => !e.label).length;
  await pg.click('[data-rv="order"]'); await pg.waitForFunction(() => /newest first/.test(document.querySelector('#rvCt').innerText), null, {timeout: 6000}); await photoLoaded(); await pg.waitForTimeout(200);
  ok((await pg.locator('#rvCard img').evaluate(i => i.src)) === here && /2 done/.test(await ct()) && new RegExp(leftNow + ' left').test(await ct()), 'switching the order keeps you on the SAME photo and the counts do not restart: ' + (await ct()).replace(/\n/g, ' | '));
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => /3 done/.test(document.querySelector('#rvCt').innerText)); await photoLoaded();
  const newest = today.filter(e => !e.label).slice(-1)[0].event_uid; ok((await pg.locator('#rvCard img').evaluate(i => i.src)).includes('ann-' + newest + '.svg'), 'then it carries on from the newest end (' + newest + ') and wraps round to the rest');
  const there = await pg.locator('#rvCard img').evaluate(i => i.src);
  await pg.click('[data-rv="order"]'); await pg.waitForFunction(() => /oldest first/.test(document.querySelector('#rvCt').innerText), null, {timeout: 6000}); await photoLoaded(); await pg.waitForTimeout(200);
  ok((await pg.locator('#rvCard img').evaluate(i => i.src)) === there && /3 done/.test(await ct()), 'switching back also keeps the same photo and the done count');

  // skip one photo, decide the rest: the skipped one must come back (not "all caught up")
  await pg.waitForTimeout(300); const skippedSrc = await pg.locator('#rvCard img').evaluate(i => i.src);
  await pg.keyboard.press('ArrowRight'); await pg.waitForTimeout(200);
  for(let k = 0; k < left + 4 && today.filter(e => !e.label).length > 1; k++){ await pg.keyboard.press('f'); await pg.waitForTimeout(220); }
  await pg.waitForTimeout(400); await photoLoaded();
  ok((await pg.locator('#rvCard img').evaluate(i => i.src)) === skippedSrc && /1 left/.test(await ct()), 'the photo you skipped comes back at the end: ' + (await ct()).replace(/\n/g, ' | '));
  await pg.keyboard.press('f'); await pg.waitForTimeout(300);
  await pg.waitForSelector('#rvCard [data-rv="reload"]', {timeout: 8000});
  ok(/All caught up/.test(await pg.locator('#rvCard').innerText()) && today.every(e => e.label), 'when the queue is finished: "All caught up" and nothing is left unlabelled');
  const nowT = Date.now(), mk = (n, extra) => ({...events[0], id: id(200 + n), event_uid: 'new' + n, label: null, labelled_at: null, detected_at: new Date(nowT - (4 - n) * 3000).toISOString(), snapshot_raw_path: 'u1/rawn' + n, snapshot_annotated_path: 'u1/annn' + n, match_status: 'unmatched', matched_payment: null, ...extra});
  const nr = mk(1, {match_status: 'needs_review'}), mt = mk(2, {match_status: 'matched', matched_payment_id: 'pay-m', matched_payment: {source_ref: 'T00M64', cash_amount: 150, total_amount: 150, paid_at: new Date(Date.parse(mk(2).detected_at) + 11e3).toISOString()}}), um = mk(3);
  events.push(nr, mt, um);
  payments.push({id: 'pay-a', source_ref: 'I57L18', cash_amount: 15, total_amount: 15, paid_at: new Date(Date.parse(nr.detected_at) + 20e3).toISOString(), matched_event_id: null, reconciliation_status: 'needs_review'},
    {id: 'pay-b', source_ref: 'I03R64', cash_amount: 25, total_amount: 25, paid_at: new Date(Date.parse(nr.detected_at) - 60e3).toISOString(), matched_event_id: null, reconciliation_status: 'needs_review'},
    {id: 'pay-m', source_ref: 'T00M64', cash_amount: 150, total_amount: 150, paid_at: mt.matched_payment.paid_at, matched_event_id: mt.id, reconciliation_status: 'matched'},
    {id: 'pay-far', source_ref: 'I99Z99', cash_amount: 40, total_amount: 40, paid_at: new Date(Date.parse(um.detected_at) + 400e3).toISOString(), matched_event_id: null, reconciliation_status: 'pending'});
  await pg.click('#rvCard [data-rv="reload"]'); await pg.waitForFunction(() => /\d left/.test(document.querySelector('#rvCt').innerText) && document.querySelector('#rvCt').dataset.i === '1', null, {timeout: 6000});
  ok(true, 'new detections that arrive later show up on "Check for new"');
  await pg.waitForSelector('#rvSales .sale', {timeout: 6000});
  const panel = await pg.locator('#rvSales').innerText();
  ok(/Detection at \d{1,2}:\d\d:\d\d/.test(panel) && /I57L18 · \$15\.00/.test(panel) && /I03R64 · \$25\.00/.test(panel) && /20 s after/.test(panel) && /60 s before/.test(panel) && /More than one sale could fit/.test(panel), 'a "needs review" photo opens the sales by itself, with sale numbers, amounts, exact times (with seconds) and how far apart: ' + panel.replace(/\n/g, ' | ').slice(0, 170));
  ok(await pg.locator('#rvSales [data-rv="match"]').count() === 2, 'each possible sale has its own Match button');
  const pb = await pg.locator('#rvSales').boundingBox(), sb2 = await pg.locator('#rvStage').boundingBox(); ok(pb.height < sb2.height * 0.42, 'the sales sheet takes under half the photo: ' + (100 * pb.height / sb2.height).toFixed(0) + '%');
  const clash = await pg.evaluate(() => { const t = document.querySelector('#rvToast'), sh = document.querySelector('#rvSales').getBoundingClientRect(); if(!t) return false; const r = t.getBoundingClientRect(); return !(r.right <= sh.left || r.left >= sh.right || r.bottom <= sh.top || r.top >= sh.bottom); });
  ok(!clash, 'the UNDO bar and the sales sheet never overlap');
  await pg.screenshot({path: (process.env.SHOTS || '/tmp') + '/review-needs.png'});
  const rb = reviews.length; await pg.locator('#rvSales [data-rv="match"]').first().click(); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '2', null, {timeout: 6000}); await photoLoaded();
  ok(reviews.length === rb + 1 && reviews.at(-1).action === 'match' && reviews.at(-1).payment_id === 'pay-a' && reviews.at(-1).event_id === nr.id && events.find(e => e.id === nr.id).label === 'confirmed_cash', 'Match picks that sale (I57L18, the closest) and marks the detection as Cash in one tap, then moves on');
  ok(!await pg.locator('#rvSales').count(), 'the sheet closes by itself on the next photo');
  await pg.click('#rvCard [data-rv="sales"]'); await pg.waitForSelector('#rvSales .sale');
  ok(/T00M64 · \$150\.00/.test(await pg.locator('#rvSales').innerText()) && /matched/.test(await pg.locator('#rvSales').innerText()) && /11 s after/.test(await pg.locator('#rvSales').innerText()), 'tap "ⓘ" on a matched photo: shows the sale it matched, T00M64 $150.00, its exact time and the gap');
  await pg.click('#rvSales [data-rv="salesx"]'); ok(!await pg.locator('#rvSales').count(), 'the ✕ closes the sheet');
  await pg.click('.rvbtn.c'); await pg.waitForFunction(() => document.querySelector('#rvCt').dataset.i === '3'); await photoLoaded();
  await pg.click('#rvCard [data-rv="sales"]'); await pg.waitForSelector('#rvSales');
  console.log('DBG2', (await pg.locator('#rvSales').innerText()).replace(/\n/g,' | '));
  ok(/I99Z99/.test(await pg.locator('#rvSales').innerText()) && /too far apart/.test(await pg.locator('#rvSales').innerText()) && !await pg.locator('#rvSales .sale', {hasText: 'I99Z99'}).locator('[data-rv="match"]').count(), 'a sale too far away is marked "too far apart" and has no Match button');
  await pg.click('#rvSales [data-rv="salesx"]');
  // ---- register (cash drawer) matching: a detection with no sale that lines up with the till opening ----
  await pg.click('[data-rv="close"]'); await pg.waitForSelector('[data-rvstart]');
  const tNow = Date.now(), openedAt = new Date(tNow - 24e3).toISOString();
  const till = {reason: 'Shift start', manual_reason: '', note: '', staff: 'Yusief', opened_at: openedAt};
  const td = {...events[0], id: id(300), event_uid: 'till1', label: null, labelled_at: null, detected_at: new Date(tNow).toISOString(), snapshot_raw_path: 'u1/rawt1', snapshot_annotated_path: 'u1/annt1', match_status: 'unmatched', matched_payment: null, drawer: till, drawer_event_id: 'dr1', drawer_delta_seconds: 24};
  const tm = {...td, id: id(301), event_uid: 'till2', detected_at: new Date(tNow - 1e3).toISOString(), drawer: {reason: 'Manual open (no sale)', manual_reason: 'Getting change', note: 'for the bus', staff: 'Yusief', opened_at: new Date(tNow - 3e3).toISOString()}, drawer_event_id: 'dr2', drawer_delta_seconds: 2};
  events.push(td, tm);
  drawers.push({id: 'dr1', opened_at: openedAt, reason: 'Shift start', manual_reason: '', note: '', staff: 'Yusief', receipt: '', cash_amount: 0},
    {id: 'dr2', opened_at: tm.drawer.opened_at, reason: 'Manual open (no sale)', manual_reason: 'Getting change', note: 'for the bus', staff: 'Yusief', receipt: '', cash_amount: 0});
  await pg.click('[data-rvstart]'); await photoLoaded();
  for(let k = 0; k < 3 && !/newest first/.test(await ct()); k++){ const was = await ct(); await pg.click('[data-rv="order"]'); await pg.waitForFunction(w => document.querySelector('#rvCt').innerText !== w, was, {timeout: 6000}); await photoLoaded(); await pg.waitForTimeout(200); }
  { const was = await ct(); await pg.click('[data-rv="order"]'); await pg.waitForFunction(w => document.querySelector('#rvCt').innerText !== w, was, {timeout: 6000}); await pg.click('[data-rv="order"]'); await pg.waitForFunction(w => document.querySelector('#rvCt').innerText === w, was, {timeout: 6000}); await photoLoaded(); await pg.waitForTimeout(200); }   // two switches reload the queue so the new detections appear
  for(let k = 0; k < 6 && !(await pg.locator('#rvCard img').evaluate(i => i.src)).includes('till1'); k++){ await pg.keyboard.press('ArrowRight'); await pg.waitForTimeout(250); }   // the queue keeps you on the photo you were on, so go to the new detection
  await photoLoaded();
  const chipTxt = await pg.locator('#rvCard [data-rv="sales"]').innerText();
  ok(/🗄/.test(chipTxt) && /Shift start/.test(chipTxt) && /Yusief/.test(chipTxt) && !/No sale found/.test(chipTxt), 'a detection with no sale but a till opening shows the register chip instead of "No sale found": ' + chipTxt);
  const chipBox = await pg.locator('#rvCard [data-rv="sales"]').boundingBox(), stg = await pg.locator('#rvStage').boundingBox(); ok(chipBox.height < 30 && chipBox.width < stg.width * 0.8, 'the register chip stays small: ' + Math.round(chipBox.width) + '×' + Math.round(chipBox.height) + 'px');
  await pg.click('#rvCard [data-rv="sales"]'); await pg.waitForSelector('#rvSales .sale');
  const sheet = await pg.locator('#rvSales').innerText();
  ok(/Till drawer openings nearby/.test(sheet) && sheet.indexOf('Shift start') < sheet.indexOf('Getting change') && sheet.indexOf('Shift start') < sheet.indexOf('I57L18') && /Shift start · Yusief/.test(sheet) && /camera 24 s later/.test(sheet) && /Getting change/.test(sheet) && /linked/.test(sheet), 'the sheet lists the till openings with who, when and how far apart, and marks the linked one: ' + sheet.replace(/\n/g, ' | ').slice(0, 220));
  await pg.screenshot({path: (process.env.SHOTS || '/tmp') + '/review-till.png'});
  await pg.click('#rvSales [data-rv="salesx"]');
  ok(patches.length > 0 && !patches.some(x => x.id === td.id), 'looking at the register changed nothing (no label saved)');
  for(let k = 0; k < 6 && !(await pg.locator('#rvCard img').evaluate(i => i.src)).includes('till2'); k++){ await pg.keyboard.press('ArrowRight'); await pg.waitForTimeout(250); } await photoLoaded();
  ok(/Manual open/.test(await pg.locator('#rvCard [data-rv="sales"]').innerText()), 'the next one shows its own manual open on the chip');
  await pg.click('#rvCard [data-rv="sales"]'); await pg.waitForSelector('#rvSales .sale'); await pg.waitForFunction(() => /Getting change/.test(document.querySelector('#rvSales').innerText), null, {timeout: 6000});
  ok(/Getting change/.test(await pg.locator('#rvSales').innerText()) && /for the bus/.test(await pg.locator('#rvSales').innerText()), 'the sheet shows the reason picked (Getting change) and the note')
  await pg.click('#rvSales [data-rv="salesx"]');
  await pg.screenshot({path: (process.env.SHOTS || '/tmp') + '/review-2.png'});
  ok(!(await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), 'no horizontal scroll at phone width');
  await pg.click('[data-rv="close"]'); await pg.waitForSelector('[data-rvstart]');
  ok(errors.length === 0, 'no JS errors: ' + errors.join(' | '));
  await br.close();
})();
