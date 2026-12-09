// Refresh button: a task changed in the database (e.g. marked done by the AI) must show after tapping refresh. Mocked backend.
const { chromium, devices } = require('playwright');
const S = process.argv[3] || process.argv[2]; // dir with node_modules/@supabase/supabase-js; serve the repo on :8765
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const mode = process.argv[2] && !process.argv[2].includes('/') ? process.argv[2] : 'normal'; // normal | hidden | expired
const exp = mode === 'expired' ? Math.floor(Date.now()/1000) - 100 : Math.floor(Date.now()/1000) + 36000;
const mk = e => b64({alg:'HS256',typ:'JWT'}) + '.' + b64({sub:'u1', exp:e, role:'authenticated', aud:'authenticated'}) + '.sig';
const user = {id:'u1', aud:'authenticated', role:'authenticated', email:'x@example.com', app_metadata:{}, user_metadata:{}, created_at:'2026-01-01T00:00:00Z'};
const sess = {access_token:mk(exp), refresh_token:'r', expires_in:36000, expires_at:exp, token_type:'bearer', user};
const todayStr = new Date().toLocaleDateString('en-CA',{timeZone:'Australia/Sydney'});
let tasks = ['Alpha','Bravo','Charlie'].map((t,i)=>({id:`00000000-0000-4000-8000-00000000000${i+1}`, title:t, note:'', person_id:'me', person_ids:['me'], project_id:null, priority:null, date:todayStr, done:false, done_at:null, created_at:Date.now()-1e6+i, time:null, repeat_rule:null, remind_at:null, reminded_at:null}));
const reqs = [];
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({...devices['iPhone 13']});
  await ctx.addInitScript(([k, v]) => { try{ localStorage.setItem(k, v); }catch(_){} }, ['sb-scjfvvwylrgpbrmdsjxb-auth-token', JSON.stringify(sess)]);
  await ctx.route('https://cdn.jsdelivr.net/**', r => r.fulfill({path: S + '/node_modules/@supabase/supabase-js/dist/umd/supabase.js', contentType:'application/javascript'}));
  await ctx.route('https://fonts.googleapis.com/**', r => r.fulfill({body:'', contentType:'text/css'}));
  await ctx.route('https://scjfvvwylrgpbrmdsjxb.supabase.co/**', async r => {
    const u = new URL(r.request().url()), m = r.request().method(), p = u.pathname;
    const H = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*','access-control-expose-headers':'content-range'};
    const J = (o, st=200) => r.fulfill({status:st, contentType:'application/json', headers:H, body: JSON.stringify(o)});
    if(m === 'OPTIONS') return r.fulfill({status:204, headers:H});
    reqs.push(m+' '+p+' auth='+(r.request().headers()['authorization']||'').slice(-6)+' cc='+(r.request().headers()['cache-control']||''));
    if(p.startsWith('/auth/v1/token')){ const e = Math.floor(Date.now()/1000)+36000; return J({...sess, access_token:mk(e), expires_at:e}); }
    if(p.startsWith('/auth/v1/user')) return J(user);
    const cr = list => r.fulfill({status:200, contentType:'application/json', headers:{...H, 'content-range':`0-0/${list.length}`}, body: m === 'HEAD' ? '' : JSON.stringify(list)});
    if(p === '/rest/v1/tasks') return cr(tasks);
    if(p === '/rest/v1/people') return cr([{id:'me', name:'Me', color:'#EF7B2D', order:0, is_me:true}]);
    if(p.startsWith('/rest/v1/')) return cr([]);
    return J({});
  });
  await ctx.route('http://localhost:8765/**', r => r.continue());
  const pg = await ctx.newPage(); const errors=[]; pg.on('pageerror', e => errors.push(e.message));
  await pg.goto('http://localhost:8765/index.html'); await pg.waitForTimeout(2500);
  const txt = async () => (await pg.locator('#app').innerText()).replace(/\s+/g,' ');
  let t = await txt(); console.log('1 initial   Alpha visible:', /Alpha/.test(t), ' done section:', /Done · /.test(t));
  console.log('   refresh button present:', await pg.locator('[data-refresh]').count());
  tasks[0].done = true; tasks[0].done_at = Date.now();   // "MCP marks Alpha done"
  if(mode === 'hidden'){ await pg.evaluate(()=>{ Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true}); document.dispatchEvent(new Event('visibilitychange')); }); await pg.waitForTimeout(300); }
  reqs.length = 0;
  pg.on('console', m => console.log('   console:', m.type(), m.text().slice(0,200)));
  await pg.locator('[data-refresh]').click(); await pg.waitForTimeout(2500);
  console.log('   toast text:', await pg.evaluate(()=>[...document.querySelectorAll('.toast,#toast')].map(e=>e.innerText).join('|')));
  t = await txt(); console.log('2 after tap Done section now:', /Today.s tasks 1\/3/.test(t) && /TO DO · 2/.test(t), '| toast/text has "Refreshed":', /Refreshed/.test(t), '| couldn\'t reach:', /Couldn.t reach/.test(t));
  console.log('   requests after tap:', reqs.filter(x=>/tasks|token|user/.test(x)).join(' ; '));
  console.log('   TEXT:', t.slice(0,400));
  console.log('   page errors:', errors.slice(0,3));
  await br.close();
})();
