// 롤 맞라인 도우미 서버. Node 20 이상에서 "npm install" 다음 "node server.js"로 켜져요.
// 하는 일: 1) 페이지 보여주기  2) OP.GG 자료를 대신 받아서 저장해 두기  3) AI 설명(ANTHROPIC_API_KEY가 있을 때)
//         4) 회원가입, 로그인, 커뮤니티, 1대1 대화(DATABASE_URL이 있을 때. 저장은 store.js)
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), DB = require('./store');
const PORT = process.env.PORT || 3000;
const OPGG = process.env.OPGG_URL || 'https://mcp-api.op.gg/mcp';
const AI_URL = process.env.AI_URL || 'https://api.anthropic.com/v1/messages';
const KEY = process.env.ANTHROPIC_API_KEY || '';            // 열쇠는 Render 환경 변수에만 넣으세요
const MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';
const num = (v, d) => { const n = parseInt(v, 10); return n >= 0 ? n : d; };
const PER_PERSON = num(process.env.AI_PER_PERSON, 10);      // 한 사람이 하루에 쓸 수 있는 AI 횟수
const PER_DAY = num(process.env.AI_PER_DAY, 200);           // 모두 합쳐 하루에 쓸 수 있는 AI 횟수
const HOUR = 36e5;

// ---------- 페이지 파일 (여기 적힌 것만 보여줘요) ----------
const TYPES = { 'index.html': 'text/html; charset=utf-8', 'champions.json': 'application/json', 'items.json': 'application/json', 'meta.json': 'application/json', 'tiers.json': 'application/json', 'patch.json': 'application/json', 'champions.webp': 'image/webp', 'items.webp': 'image/webp' };
const FILES = {};
for (const f in TYPES) { const b = fs.readFileSync(path.join(__dirname, f)); FILES[f] = { b, z: f.endsWith('.webp') ? null : zlib.gzipSync(b) }; }
const CH = Object.fromEntries(JSON.parse(FILES['champions.json'].b).map(c => [c.id, c]));

// ---------- 잠깐 저장해 두는 곳 ----------
class Store {
  constructor(max) { this.m = new Map(); this.max = max; }
  get(k) { const e = this.m.get(k); if (!e) return; if (e.t < Date.now()) { this.m.delete(k); return; } return e.v; }
  set(k, v, ms) { this.m.delete(k); if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value); this.m.set(k, { v, t: Date.now() + ms }); }
}
const ogStore = new Store(600), aiStore = new Store(3000), going = new Map();

// ---------- OP.GG (MCP) ----------
let session = null, id = 0;
async function rpc(method, params, notify) {
  const r = await fetch(OPGG, {
    method: 'POST', signal: AbortSignal.timeout(40000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(session?.id ? { 'Mcp-Session-Id': session.id } : {}), ...(session?.v ? { 'MCP-Protocol-Version': session.v } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notify ? {} : { id: ++id }) })
  });
  if (!r.ok) { await r.text().catch(() => ''); throw Object.assign(new Error('OP.GG ' + r.status), { status: r.status }); }
  const text = await r.text(); if (notify) return null;
  let msg = null;
  if ((r.headers.get('content-type') || '').includes('event-stream')) {
    for (const ev of text.split(/\r?\n\r?\n/)) {
      const d = ev.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
      if (d) try { const j = JSON.parse(d); if ('result' in j || 'error' in j) msg = j; } catch {}
    }
  } else msg = JSON.parse(text);
  if (!msg || msg.error) throw new Error('OP.GG 답: ' + (msg?.error?.message || '비어 있음'));
  return { result: msg.result, sid: r.headers.get('mcp-session-id') };
}
let opening = null;
const open = () => opening ??= (async () => {
  session = null;
  const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'lol-lane-helper', version: '1.0' } });
  session = { id: r.sid, v: r.result?.protocolVersion };
  await rpc('notifications/initialized', {}, true).catch(() => {});
})().finally(() => { opening = null; });
async function callTool(name, args) {
  for (let i = 0; ; i++) {
    try {
      if (!session) await open();
      const { result } = await rpc('tools/call', { name, arguments: args });
      const t = result?.content?.find(x => x.type === 'text')?.text;
      if (result?.isError || !t) throw Object.assign(new Error('tool'), { tool: true });
      return t;
    } catch (e) { if (e.tool || i) throw e; session = null; }
  }
}
// 한꺼번에 너무 많이 묻지 않게 3개씩만 보낸다
let busy = 0; const line = [];
const turn = async f => { if (busy >= 3) await new Promise(r => line.push(r)); else busy++; try { return await f(); } finally { const n = line.shift(); n ? n() : busy--; } };
const POS = ['top', 'jungle', 'mid', 'adc', 'support'], NAME = /^[A-Z_]{2,20}$/;
const TOOLS = {
  lol_list_lane_meta_champions: a => ({ h: 1, a: { position: 'all', lang: 'ko_KR', desired_output_fields: POS.map(p => `data.positions.${p}[].{champion,play,win,ban_rate,tier,rank}`) } }),
  lol_get_lane_matchup_guide: a => POS.includes(a.position) && NAME.test(a.my_champion) && NAME.test(a.opponent_champion) && { h: 12, a: { position: a.position, my_champion: a.my_champion, opponent_champion: a.opponent_champion, lang: 'ko_KR' } },
  lol_get_champion_synergies: a => NAME.test(a.champion) && { h: 24, a: { champion: a.champion, my_position: 'adc', synergy_position: 'support', lang: 'ko_KR', desired_output_fields: ['data.synergies[].{synergy_champion_id,play,win}'] } }
};
function opgg(name, input) {
  const c = Object.hasOwn(TOOLS, name) && TOOLS[name](input || {}); if (!c) return Promise.reject(Object.assign(new Error('bad'), { bad: true }));
  const k = name + JSON.stringify(c.a), v = ogStore.get(k); if (v) return Promise.resolve(v);
  if (!going.has(k)) going.set(k, turn(() => callTool(name, c.a)).then(t => { ogStore.set(k, t, c.h * HOUR); return t; }).finally(() => going.delete(k)));
  return going.get(k);
}

// ---------- AI 설명 ----------
const KO = { TOP: '탑', JUNGLE: '정글', MID: '미드', ADC: '원딜', SUP: '서폿' };
let day = '', used = {}, total = 0;
const kit = c => `${c.n}, 기본 공격 사거리 ${c.r}\n패시브 ${c.p[0]}: ${c.p[1]}\n` + c.s.map((s, i) => `${'QWER'[i]} ${s[0]} (쿨타임 ${s[1]}초): ${s[2]}`).join('\n');
async function aiTip({ a, b, r }, who) {
  if (!Object.hasOwn(CH, a) || !Object.hasOwn(CH, b) || a === b || !Object.hasOwn(KO, r)) throw Object.assign(new Error('bad'), { bad: true });
  const k = [a, b, r] + '', old = aiStore.get(k); if (old) return old;
  if (!KEY) throw Object.assign(new Error('nokey'), { say: '아직 AI 열쇠가 연결되지 않았어요.' });
  const d = new Date(Date.now() + 9 * HOUR).toISOString().slice(0, 10); if (d !== day) { day = d; used = {}; total = 0; }
  if (total >= PER_DAY) throw Object.assign(new Error('day'), { say: '오늘 쓸 수 있는 AI 횟수를 모두 썼어요. 내일 다시 써 주세요.' });
  if ((used[who] || 0) >= PER_PERSON) throw Object.assign(new Error('me'), { say: `AI 설명은 한 사람이 하루에 ${PER_PERSON}번까지 볼 수 있어요. 내일 다시 써 주세요.` });
  used[who] = (used[who] || 0) + 1; total++;
  try {
    const x = await fetch(AI_URL, {
      method: 'POST', signal: AbortSignal.timeout(40000), headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: 1500, system: '너는 리그 오브 레전드 코치다. 아래에 적힌 스킬 설명만 근거로 쓴다. 승률이나 통계 숫자를 지어내지 말고, 적혀 있지 않은 효과를 말하지 마라. 처음 하는 사람도 이해할 쉬운 한국어 해요체로 쓴다. 마크다운 기호 없이 한 줄에 한 문장씩, 모두 5줄로 쓴다.', messages: [{ role: 'user', content: `${KO[r]}에서 내가 ${CH[a].n}, 상대가 ${CH[b].n}이다. 1~3레벨에 할 일, 조심할 스킬과 피하는 법, 싸울 타이밍, 6레벨 이후, 피해야 할 행동을 순서대로 알려줘.\n\n[내 챔피언]\n${kit(CH[a])}\n\n[상대 챔피언]\n${kit(CH[b])}` }] })
    });
    if (!x.ok) { console.error('AI 오류', x.status, (await x.text()).slice(0, 300)); throw new Error('ai'); }
    const j = await x.json(), t = (j.content || []).filter(y => y.type === 'text').map(y => y.text).join('\n').trim(); if (!t) throw new Error('empty');
    aiStore.set(k, t, 72 * HOUR); return t;
  } catch (e) { used[who]--; total--; throw Object.assign(e, { say: 'AI 설명을 받지 못했어요. 잠시 뒤에 다시 눌러 주세요.' }); }
}

// ---------- 실시간 소식 (새 글과 메시지를 열려 있는 화면에 바로 보낸다) ----------
const live = new Set();
const say = (c, o) => { try { c.res.write(`data: ${JSON.stringify(o)}\n\n`); } catch {} };
const spread = (o, lock) => { for (const c of live) if (!lock || c.uid) say(c, o); };
const changed = x => spread({ doc: x }, DB.LOCK.includes(x.k));
setInterval(() => { for (const c of live) try { c.res.write(': \n\n'); } catch {} }, 25000).unref();

// ---------- 서버 ----------
const hits = new Map(); setInterval(() => hits.clear(), 60000).unref();
const slowHits = new Map(); setInterval(() => slowHits.clear(), 6e5).unref();
const body = (req, max) => new Promise((ok, no) => { const a = []; let n = 0; const bad = () => no(Object.assign(new Error('body'), { bad: true })); req.on('data', d => { n += d.length; if (n > max) { bad(); req.destroy(); } else a.push(d); }); req.on('end', () => { try { const j = JSON.parse(Buffer.concat(a).toString('utf8')); j && typeof j === 'object' ? ok(j) : bad(); } catch { bad(); } }); req.on('error', no); });
const tokenOf = req => /(?:^|;\s*)lol_s=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
const SAFE = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'" };
http.createServer(async (req, res) => {
  const p = req.url.split('?')[0], gz = /gzip/.test(req.headers['accept-encoding'] || ''), https = req.headers['x-forwarded-proto'] === 'https';
  const cookie = (t, age) => `lol_s=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${https ? '; Secure' : ''}`;
  const send = (c, o, h = {}) => { let b = Buffer.from(JSON.stringify(o)); h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SAFE, ...h }; if (gz && b.length > 1000) { b = zlib.gzipSync(b); h['Content-Encoding'] = 'gzip'; } res.writeHead(c, h); res.end(b); };
  try {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim().slice(0, 60);
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p === '/healthz') return send(200, { ok: true });
      if (p === '/api/config') { let db = false, u = null; try { db = await DB.open(); if (db) u = await DB.who(tokenOf(req)); } catch {} return send(200, { ai: !!KEY, db, wantDb: DB.on, me: u?.id || null, own: !!u?.own }); }
      if (p === '/api/all' && DB.on) return send(200, await DB.all(await DB.who(tokenOf(req))));
      if (p === '/api/live' && DB.on) {
        if (live.size >= 500) return send(503, { error: '접속한 사람이 너무 많아요.' });
        const u = await DB.who(tokenOf(req)), c = { res, uid: u?.id, token: tokenOf(req) };
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', ...SAFE }); res.on('close', () => live.delete(c)); res.on('error', () => live.delete(c)); if (res.destroyed) return; live.add(c); say(c, { hi: 1 }); return;
      }
      const f = p === '/' ? 'index.html' : p.slice(1), x = Object.hasOwn(FILES, f) && FILES[f]; if (!x) return send(404, { error: '없는 주소예요.' });
      const z = gz && x.z; res.writeHead(200, { 'Content-Type': TYPES[f], 'Cache-Control': f.endsWith('.webp') ? 'public, max-age=86400' : 'no-cache', Vary: 'Accept-Encoding', ...SAFE, ...(z ? { 'Content-Encoding': 'gzip' } : {}) }); return res.end(req.method === 'HEAD' ? undefined : z || x.b);
    }
    if (req.method !== 'POST') return send(405, { error: '쓸 수 없는 방식이에요.' });
    // 다른 사이트가 이용자 몰래 요청을 보내지 못하게 한다
    let from = req.headers.origin; try { from = from && new URL(from).host; } catch { from = 'x'; }
    if (from && from !== req.headers.host || !/^application\/json/.test(req.headers['content-type'] || '')) return send(403, { error: '이 사이트에서만 쓸 수 있어요.' });
    const n = (hits.get(ip) || 0) + 1; hits.set(ip, n); if (n > 240) return send(429, { error: '요청이 너무 많아요. 1분 뒤에 다시 해 주세요.' });
    const b = await body(req, p === '/api/doc' ? 1500000 : 6000);
    if (p === '/api/opgg') return send(200, { text: await opgg(b.tool, b.input) });
    if (p === '/api/ai') return send(200, { text: await aiTip(b, ip) });
    if (!DB.on) return send(404, { error: '없는 주소예요.' });
    if (p === '/api/signup' || p === '/api/login') {
      const k = p + ip, m = (slowHits.get(k) || 0) + 1; slowHits.set(k, m); if (m > (p === '/api/signup' ? 10 : 30)) return send(429, { error: '너무 많이 시도했어요. 10분 뒤에 다시 해주세요.' });
      const { token, change, ...r } = p === '/api/signup' ? await DB.signup(b, CH) : await DB.login(b); if (change) changed(change);
      return send(200, r, { 'Set-Cookie': cookie(token, 2592000) });
    }
    const t = tokenOf(req), bye = f => { for (const c of live) if (f(c)) { live.delete(c); c.res.end(); } };
    if (p === '/api/logout') { await DB.logout(t); if (t) bye(c => c.token === t); return send(200, { ok: true }, { 'Set-Cookie': cookie('', 0) }); }
    const u = await DB.who(t); if (!u) return send(401, { error: '로그인이 풀렸어요. 다시 로그인해 주세요.' });
    if (p === '/api/leave') { await DB.leave(u.id, b.pw); bye(c => c.uid === u.id); spread({ gone: u.id }); return send(200, { ok: true }, { 'Set-Cookie': cookie('', 0) }); }
    if (p === '/api/report') { const r = await DB.report(u, String(b.uid || ''), b.why); if (r.ban) { bye(c => c.uid === b.uid); spread({ gone: b.uid }); } return send(200, r); }
    if (p === '/api/admin' || p === '/api/ban' || p === '/api/unban') {
      if (!u.own) return send(403, { error: '관리자만 쓸 수 있어요.' }); const id = String(b.uid || '');
      if (p === '/api/ban') { await DB.ban(id); bye(c => c.uid === id); spread({ gone: id }); } else if (p === '/api/unban') { await DB.unban(id); spread({ hi: 1 }); }
      return send(200, { users: await DB.members() });
    }
    if (p === '/api/room') { if (!['dm', 'dmx'].includes(b.topic) || JSON.stringify(b.data ?? null).length > 4096) return send(400, { error: '요청이 잘못됐어요.' }); spread({ room: { topic: b.topic, data: b.data, by: u.id, tab: String(b.tab || '').slice(0, 40) } }, true); return send(200, { ok: true }); }
    if (p === '/api/doc') {
      const m = /^(posts|cmts|likes|ccmts|prof|dm|chat)\/(u[0-9a-f]{18})$/.exec(b.path || ''); if (!m) return send(400, { error: '요청이 잘못됐어요.' });
      if (b.op === 'get') return send(200, await DB.get(u, m[1], m[2]));
      const r = await DB.set(u, m[1], m[2], { data: b.data, rev: +b.rev || 0, merge: b.op === 'merge' && m[1] === 'chat' }, CH); if (m[1] !== 'chat') changed({ k: m[1], id: m[2], ...r });
      return send(200, { rev: r.rev });
    }
    send(404, { error: '없는 주소예요.' });
  } catch (e) {
    if (!e.bad && !e.say) console.error(e.message);
    if (!res.headersSent && !res.destroyed) send(e.http || (e.bad ? 400 : e.say ? 503 : 502), { error: e.bad ? '요청이 잘못됐어요.' : e.say || (p === '/api/opgg' ? 'OP.GG에서 자료를 받지 못했어요.' : '잠시 문제가 생겼어요. 조금 뒤에 다시 해주세요.') });
  }
}).listen(PORT, '0.0.0.0', () => { console.log(`켜졌어요. 포트 ${PORT}, AI ${KEY ? '켜짐' : '꺼짐'}, DB ${DB.on ? '켜짐' : '꺼짐'}`); DB.open().catch(() => {}); });
