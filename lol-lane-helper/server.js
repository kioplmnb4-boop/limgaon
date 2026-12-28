// 롤 맞라인 도우미 서버. Node 20 이상에서 "npm install" 다음 "node server.js"로 켜져요.
// 하는 일: 1) 페이지 보여주기  2) OP.GG 자료를 대신 받아서 잠깐 저장해 두기
//         3) 회원가입, 로그인, 커뮤니티, 1대1 대화(DATABASE_URL이 있을 때. 저장은 store.js)
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), DB = require('./store'), SM = require('./smcore');
const PORT = process.env.PORT || 3000;
const OPGG = process.env.OPGG_URL || 'https://mcp-api.op.gg/mcp';
const HOUR = 36e5;

// ---------- 페이지 파일 (여기 적힌 것만 보여줘요) ----------
const TYPES = { 'index.html': 'text/html; charset=utf-8', 'champions.json': 'application/json', 'items.json': 'application/json', 'meta.json': 'application/json', 'tiers.json': 'application/json', 'patch.json': 'application/json', 'champions.webp': 'image/webp', 'items.webp': 'image/webp' };
const FILES = {};
for (const f in TYPES) { const b = fs.readFileSync(path.join(__dirname, f)); FILES[f] = { b, z: f.endsWith('.webp') ? null : zlib.gzipSync(b) }; }
const CH = Object.fromEntries(JSON.parse(FILES['champions.json'].b).map(c => [c.id, c]));

// ---------- 잠깐 저장해 두는 곳 ----------
// 시간이 지난 답도 바로 지우지 않는다. OP.GG가 멈췄을 때 "예전 자료"라고 알리고 보여준다
class Store {
  constructor(max) { this.m = new Map(); this.max = max; }
  any(k) { return this.m.get(k); }
  get(k) { const e = this.m.get(k); return e && e.till > Date.now() ? e : undefined; }
  set(k, v, till, t = Date.now(), old = false) { this.m.delete(k); if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value); const e = { v, t, till, old }; this.m.set(k, e); return e; }
}
const ogStore = new Store(600), going = new Map();

// ---------- OP.GG (MCP) ----------
let session = null, id = 0;
async function rpc(method, params, notify) {
  const r = await fetch(OPGG, {
    method: 'POST', signal: AbortSignal.timeout(+process.env.OPGG_WAIT || 20000),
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
// OP.GG는 없는 소환사를 도구 오류나 연결 오류 어느 쪽으로든 알려준다
const lost = (name, t) => PLAYER.has(name) && /not found/i.test(t || '') ? { http: 404, say: '그런 소환사를 찾지 못했어요. 닉네임과 태그를 다시 확인해 주세요.' } : null;
// 왜 못 받았는지 이용자가 알 수 있는 말로 바꾼다. 연달아 실패하면 30초 동안은 바로 실패로 답해서 기다리게 하지 않는다
let fails = 0, rest = 0;
const reason = e => e.name === 'TimeoutError' ? 'OP.GG 응답이 너무 늦어요. 잠시 뒤에 다시 해주세요.' : e.status === 429 ? 'OP.GG에 요청이 몰려서 잠시 막혔어요. 조금 뒤에 다시 해주세요.' : e.status >= 500 ? 'OP.GG 서버에 문제가 있어요. 잠시 뒤에 다시 해주세요.' : 'OP.GG에 연결하지 못했어요. 잠시 뒤에 다시 해주세요.';
async function callTool(name, args) {
  if (Date.now() < rest) throw Object.assign(new Error('쉬는 중'), { http: 503, say: 'OP.GG가 지금 답하지 않아요. 잠시 뒤에 다시 해주세요.' });
  for (let i = 0; ; i++) {
    try {
      if (!session) await open();
      const { result } = await rpc('tools/call', { name, arguments: args });
      const t = result?.content?.find(x => x.type === 'text')?.text;
      if (result?.isError || !t) throw Object.assign(new Error('tool'), { tool: true, http: 404, say: 'OP.GG에 이 자료가 없거나 잠깐 받지 못했어요.', ...lost(name, t) });
      fails = 0; return t;
    } catch (e) { const x = lost(name, e.message); if (x) throw Object.assign(e, x); if (e.tool) throw e; session = null; if (i || e.name === 'TimeoutError') { if (++fails >= 3) { rest = Date.now() + 30000; fails = 0; } console.error('OP.GG:', e.message); throw Object.assign(e, { http: 503, say: reason(e) }); } }
  }
}
// 한꺼번에 너무 많이 묻지 않게 3개씩만 보낸다
let busy = 0; const line = [];
const turn = async f => { if (busy >= 3) await new Promise(r => line.push(r)); else busy++; try { return await f(); } finally { const n = line.shift(); n ? n() : busy--; } };
const POS = ['top', 'jungle', 'mid', 'adc', 'support'], NAME = /^[A-Z_]{2,20}$/;
const line1 = (s, n) => typeof s === 'string' && s.trim() && s.length <= n && !/[\u0000-\u001f#]/.test(s);
const who1 = a => line1(a.game_name, 24) && line1(a.tag_line, 8) && { game_name: a.game_name.trim(), tag_line: a.tag_line.trim(), region: 'KR', lang: 'ko_KR' };
const PLAYER = new Set(['lol_get_summoner_profile', 'lol_list_summoner_matches', 'lol_get_summoner_game_detail']);
const LEAGUE = new Set(['worlds', 'msi', 'first stand', 'ewc', 'lck', 'kespa', 'lpl', 'lec', 'lcs', 'lcp', 'cblol', 'ljl', 'vcs', 'tcl', 'al']);
const TOOLS = {
  // 대회 일정, 결과, 순위
  lol_esports_list_schedules: a => (a.mode === 'schedule' || a.mode === 'result') && (!a.league || LEAGUE.has(a.league)) && (!a.team_name || typeof a.team_name === 'string' && /^[\p{L}\p{N} .'’&!+():/#-]{1,40}$/u.test(a.team_name)) && { h: 1 / 12, a: { mode: a.mode, ...(a.league ? { league: a.league } : {}), ...(a.team_name ? { team_name: a.team_name, limit: 20 } : { limit: 50 }) } },
  lol_esports_list_team_standings: a => LEAGUE.has(a.short_name) && { h: 1 / 6, a: { short_name: a.short_name } },
  // 전적 검색
  lol_get_summoner_profile: a => { const w = who1(a); return w && { h: 1 / 12, a: { ...w, desired_output_fields: ['data.summoner.{game_name,tagline,level,profile_image_url,updated_at}', 'data.summoner.ladder_rank.{rank,total}', 'data.summoner.league_stats[].tier_info.{division,lp,tier,tier_image_url}', 'data.summoner.league_stats[].{game_type,win,lose}', 'data.summoner.most_champions.{game_type,play,win,lose,season_id}', 'data.summoner.most_champions.champion_stats[].{id,champion_name,play,win,lose,kill,death,assist}'] } }; },
  lol_list_summoner_matches: a => { const w = who1(a); return w && { h: 1 / 12, a: { ...w, limit: 20, desired_output_fields: ['data.game_history'] } }; },
  lol_get_summoner_game_detail: a => typeof a.game_id === 'string' && /^[\w=%-]{10,100}$/.test(a.game_id) && typeof a.created_at === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(a.created_at) && { h: 6, a: { game_id: a.game_id, created_at: a.created_at, region: 'KR', lang: 'ko_KR', ...(typeof a.focus_riot_id === 'string' && a.focus_riot_id.length <= 34 ? { focus_riot_id: a.focus_riot_id } : {}), desired_output_fields: ['data.game_detail.teams[].key', 'data.game_detail.teams[].game_stat.{is_win,champion_kill,dragon_kill,baron_kill,tower_kill}', 'data.game_detail.teams[].participants[].stats.{kill,death,assist,minion_kill,neutral_minion_kill,total_damage_dealt_to_champions}', 'data.game_detail.teams[].participants[].summoner.{game_name,tagline}', 'data.game_detail.teams[].participants[].{champion_id,champion_name,is_target,items[],position}'] } },
  lol_list_lane_meta_champions: a => ({ h: 1 / 6, a: { position: 'all', lang: 'ko_KR', desired_output_fields: POS.map(p => `data.positions.${p}[].{champion,play,win,ban_rate,role_rate,tier,rank}`) } }),
  lol_get_lane_matchup_guide: a => POS.includes(a.position) && NAME.test(a.my_champion) && NAME.test(a.opponent_champion) && { h: 1, a: { position: a.position, my_champion: a.my_champion, opponent_champion: a.opponent_champion, lang: 'ko_KR' } },
  lol_get_champion_analysis: a => POS.includes(a.position) && NAME.test(a.champion) && { h: 6, a: { game_mode: 'ranked', champion: a.champion, position: a.position, lang: 'ko_KR', desired_output_fields: ['data.runes.{primary_page_id,primary_page_name,primary_rune_ids[],primary_rune_names[],secondary_page_id,secondary_page_name,secondary_rune_ids[],secondary_rune_names[],stat_mod_ids[],play,win,pick_rate}', 'data.summoner_spells.{ids[],play,win,pick_rate}'] } },
  lol_get_champion_synergies: a => NAME.test(a.champion) && { h: 6, a: { champion: a.champion, my_position: 'adc', synergy_position: 'support', lang: 'ko_KR', desired_output_fields: ['data.synergies[].{synergy_champion_id,play,win}'] } }
};
const kept = (name, input) => { const c = TOOLS[name](input || {}); return c && ogStore.get(name + JSON.stringify(c.a)); };   // 저장해 둔 답은 검색 횟수에 넣지 않는다
const KEEP = 72 * HOUR;   // OP.GG가 멈췄을 때 이만큼 지난 자료까지만 쓴다
// 답: { v 내용, t 실제로 받은 시각, old OP.GG가 답하지 않아 저장해 둔 값이면 true }
async function ask(name, k, c) {
  const save = !PLAYER.has(name) && DB.on;   // 사람 전적은 DB에 남기지 않는다
  // 서버가 새로 켜진 직후에는 DB에 저장해 둔 답부터 본다(최대 2.5초)
  if (save && !ogStore.any(k)) { const d = await Promise.race([DB.ogGet(k).catch(() => null), new Promise(r => setTimeout(r, 2500, null))]); if (d) ogStore.set(k, d.v, d.t + c.h * HOUR, d.t); const e = ogStore.get(k); if (e) return e; }
  try {
    const v = await turn(() => callTool(name, c.a)), e = ogStore.set(k, v, Date.now() + c.h * HOUR); if (save) DB.ogPut(k, v, e.t).catch(() => {}); return e;
  } catch (e) {
    const s = e.http === 404 ? null : ogStore.any(k); if (!s || Date.now() - s.t > KEEP) throw e;
    return ogStore.set(k, s.v, Date.now() + 60000, s.t, true);   // 1분 뒤에 다시 물어본다
  }
}
function opgg(name, input) {
  const c = Object.hasOwn(TOOLS, name) && TOOLS[name](input || {}); if (!c) return Promise.reject(Object.assign(new Error('bad'), { bad: true }));
  const k = name + JSON.stringify(c.a), e = ogStore.get(k); if (e) return Promise.resolve(e);
  if (!going.has(k)) going.set(k, ask(name, k, c).finally(() => going.delete(k)));   // 같은 요청이 겹치면 한 번만 보낸다
  return going.get(k);
}

// ---------- 실시간 소식 (새 글과 메시지를 열려 있는 화면에 바로 보낸다) ----------
const live = new Set();
const say = (c, o) => { try { c.res.write(`data: ${JSON.stringify(o)}\n\n`); } catch {} };
const spread = (o, lock) => { for (const c of live) if (!lock || c.uid) say(c, o); };
const changed = x => spread({ doc: x.k === 'prof' ? { ...x, data: DB.hideR(x.data) } : x }, DB.LOCK.includes(x.k));
setInterval(() => { for (const c of live) try { c.res.write('data: {"hb":1}\n\n'); } catch {} }, 25000).unref();

// ---------- 서버 ----------
// 강타 싸움: 서버가 판을 만들어 주고, 끝나면 누른 시각으로 다시 계산해서 기록한다. 하다가 새 판을 시작하면 진 것으로 친다
const games = new Map(); setInterval(() => { const n = Date.now(); for (const [k, g] of games) if (n - g.t0 > 36e5) games.delete(k); }, 6e5).unref();
async function smite(u, b) {
  const lv = String(b.lv || ''), bad = say => { throw Object.assign(new Error('smite'), { http: 400, say }); };
  if (b.op === 'end') {
    const g = games.get(u?.id); if (!g || g.id !== b.id) bad('이 판의 기록을 찾지 못했어요. 새 판을 시작해 주세요.');
    const a = b.acts; let p = -1; if (!Array.isArray(a) || a.length > 200 || a.some(x => !Array.isArray(x) || !Number.isInteger(x[0]) || x[0] < p || x[0] > 6e4 || (p = x[0], x[1] !== 0 && x[1] !== 1))) bad('기록이 잘못됐어요.');
    const r = SM.replay(g.g, a); if (Date.now() - g.t0 < 1800 + r.t - 600) bad('기록이 잘못됐어요.'); games.delete(u.id);
    const best = await DB.smSave(u.id, g.g.lv, r.w === 'none' ? null : r.w !== 'foe', r.w === 'me' ? r.d : null); return { ...await DB.smRank(g.g.lv, u.id), best, w: r.w };
  }
  if (!Object.hasOwn(SM.LV, lv)) bad('요청이 잘못됐어요.');
  if (b.op === 'rank') return DB.smRank(lv, u?.id);
  if (!u) throw Object.assign(new Error('login'), { http: 401, say: '로그인이 필요해요.' });
  if (b.op === 'del') { if (!u.own) throw Object.assign(new Error('own'), { http: 403, say: '관리자만 할 수 있어요.' }); await DB.smDel(lv, String(b.uid || '')); return DB.smRank(lv, u.id); }
  if (b.op !== 'new') bad('요청이 잘못됐어요.');
  const old = games.get(u.id); if (old) { games.delete(u.id); if (Date.now() - old.t0 > 1800) await DB.smSave(u.id, old.g.lv, false, null); }
  const g = { id: require('crypto').randomBytes(9).toString('hex'), g: SM.make(lv), t0: Date.now() }; games.set(u.id, g); return { id: g.id, g: g.g };
}
const hits = new Map(); setInterval(() => hits.clear(), 60000).unref();
const slowHits = new Map(); setInterval(() => slowHits.clear(), 6e5).unref();
const body = (req, max) => new Promise((ok, no) => { const a = []; let n = 0; const bad = () => no(Object.assign(new Error('body'), { bad: true })); req.on('data', d => { n += d.length; if (n > max) { bad(); req.destroy(); } else a.push(d); }); req.on('end', () => { try { const j = JSON.parse(Buffer.concat(a).toString('utf8')); j && typeof j === 'object' ? ok(j) : bad(); } catch { bad(); } }); req.on('error', no); });
const raw = (req, max) => new Promise((ok, no) => { const a = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { no(Object.assign(new Error('big'), { http: 413, say: '사진은 한 장에 10MB까지 올릴 수 있어요.' })); req.pause(); } else a.push(d); }); req.on('end', () => ok(Buffer.concat(a))); req.on('error', no); });
let ups = 0;
const tokenOf = req => /(?:^|;\s*)lol_s=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
// 페이지에 원래 들어 있는 스크립트만 실행되게 한다. 누가 글에 몰래 코드를 넣어도 브라우저가 막는다
const HASH = [...String(FILES['index.html'].b).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${require('crypto').createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
const CSP = ["default-src 'self'", `script-src ${HASH}`, "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net", "font-src https://cdn.jsdelivr.net data:", "img-src 'self' data: blob: https://*.op.gg https://opgg-static.akamaized.net https://ddragon.leagueoflegends.com", "connect-src 'self' blob: http://127.0.0.1:21987 https://ddragon.leagueoflegends.com", "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'self'"].join('; ');
const SAFE = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Strict-Transport-Security': 'max-age=15552000', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': CSP };
let sawIp = false;
http.createServer(async (req, res) => {
  const p = req.url.split('?')[0], gz = /gzip/.test(req.headers['accept-encoding'] || ''), https = req.headers['x-forwarded-proto'] === 'https';
  const cookie = (t, age) => `lol_s=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${https ? '; Secure' : ''}`;
  const send = (c, o, h = {}) => { let b = Buffer.from(JSON.stringify(o)); h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SAFE, ...h }; if (gz && b.length > 1000) { b = zlib.gzipSync(b); h['Content-Encoding'] = 'gzip'; } res.writeHead(c, h); res.end(b); };
  try {
    // x-forwarded-for는 보내는 사람이 꾸며 낼 수 있어서, Render 앞단이 직접 붙이는 주소를 먼저 쓴다
    const ip = String(req.headers['cf-connecting-ip'] || req.headers['true-client-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim().slice(0, 60);
    if (!sawIp && req.headers['x-forwarded-for']) { sawIp = true; console.log('접속 주소 확인:', req.headers['cf-connecting-ip'] ? '앞단 주소' : '전달된 주소'); }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p === '/healthz') return send(200, { ok: true });
      if (p === '/api/config') { let db = false, u = null; try { db = await DB.open(); if (db) u = await DB.who(tokenOf(req)); } catch {} return send(200, { db, wantDb: DB.on, me: u?.id || null, own: !!u?.own }); }
      if (p === '/api/all' && DB.on) return send(200, await DB.all(await DB.who(tokenOf(req))));
      if (p === '/api/live' && DB.on) {
        if (live.size >= 500) return send(503, { error: '접속한 사람이 너무 많아요.' });
        const u = await DB.who(tokenOf(req)), c = { res, uid: u?.id, token: tokenOf(req) };
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', ...SAFE }); res.on('close', () => live.delete(c)); res.on('error', () => live.delete(c)); if (res.destroyed) return; live.add(c); say(c, { hi: 1 }); return;
      }
      if (p.startsWith('/api/file/') && DB.on) {
        if (!await DB.who(tokenOf(req))) return send(401, { error: '로그인이 필요해요.' }); const x = await DB.getFile(p.slice(10)); if (!x) return send(404, { error: '없는 사진이에요.' });
        res.writeHead(200, { ...SAFE, 'Content-Type': x.type === 'bin' ? 'application/octet-stream' : x.type, 'Content-Length': x.data.length, 'Cache-Control': 'private, max-age=86400, immutable', 'Content-Security-Policy': "default-src 'none'; sandbox" }); return res.end(req.method === 'HEAD' ? undefined : x.data);
      }
      const f = p === '/' ? 'index.html' : p.slice(1), x = Object.hasOwn(FILES, f) && FILES[f]; if (!x) return send(404, { error: '없는 주소예요.' });
      const z = gz && x.z; res.writeHead(200, { 'Content-Type': TYPES[f], 'Cache-Control': f.endsWith('.webp') ? 'public, max-age=86400' : 'no-cache', Vary: 'Accept-Encoding', ...SAFE, ...(z ? { 'Content-Encoding': 'gzip' } : {}) }); return res.end(req.method === 'HEAD' ? undefined : z || x.b);
    }
    if (req.method !== 'POST') return send(405, { error: '쓸 수 없는 방식이에요.' });
    // 다른 사이트가 이용자 몰래 요청을 보내지 못하게 한다
    let from = req.headers.origin; try { from = from && new URL(from).host; } catch { from = 'x'; }
    if (from && from !== req.headers.host || !(p === '/api/file' ? /^application\/octet-stream/ : /^application\/json/).test(req.headers['content-type'] || '')) return send(403, { error: '이 사이트에서만 쓸 수 있어요.' });
    const n = (hits.get(ip) || 0) + 1; hits.set(ip, n); if (n > 240) return send(429, { error: '요청이 너무 많아요. 1분 뒤에 다시 해 주세요.' });
    if (p === '/api/file' && DB.on) {
      const u = await DB.who(tokenOf(req)); if (!u) return send(401, { error: '로그인이 풀렸어요. 다시 로그인해 주세요.' });
      const k = 'file' + u.id, m = (slowHits.get(k) || 0) + 1; slowHits.set(k, m); if (m > 60) return send(429, { error: '사진을 너무 많이 올렸어요. 10분 뒤에 다시 해주세요.' });
      if (+req.headers['content-length'] > DB.FMAX) return send(413, { error: '사진은 한 장에 10MB까지 올릴 수 있어요.' }, { Connection: 'close' });
      if (ups >= 6) return send(503, { error: '지금 사진을 올리는 사람이 많아요. 잠시 뒤에 다시 해주세요.' }, { Connection: 'close' });
      ups++; try { return send(200, { id: await DB.putFile(u.id, await raw(req, DB.FMAX), req.url.endsWith('?dm=1')) }); } finally { ups--; }
    }
    const b = await body(req, p === '/api/doc' ? 1500000 : 6000);
    if (p === '/api/opgg' && (PLAYER.has(b.tool) || b.tool === 'lol_esports_list_schedules' && b.input?.team_name) && !kept(b.tool, b.input)) { const k = 'rec' + ip, m = (hits.get(k) || 0) + 1; hits.set(k, m); if (m > 40) return send(429, { error: '검색을 너무 많이 했어요. 1분 뒤에 다시 해주세요.' }); }
    if (p === '/api/opgg') { const r = await opgg(b.tool, b.input); return send(200, { text: r.v, t: r.t, ...(r.old ? { old: true } : {}) }); }
    if (!DB.on) return send(404, { error: '없는 주소예요.' });
    if (p === '/api/signup' || p === '/api/login') {
      const k = p + ip, m = (slowHits.get(k) || 0) + 1; slowHits.set(k, m); if (m > (p === '/api/signup' ? 10 : 30)) return send(429, { error: '너무 많이 시도했어요. 10분 뒤에 다시 해주세요.' });
      // 한 계정에 비밀번호를 계속 넣어 보는 것도 막는다(주소를 바꿔 가며 해도)
      const ak = p === '/api/login' && 'acc' + String(b.id || '').slice(0, 60).normalize('NFC').replace(/\s/g, '').toLowerCase(); if (ak && (slowHits.get(ak) || 0) >= 60) return send(429, { error: '이 아이디로 로그인에 너무 많이 실패했어요. 10분 뒤에 다시 해주세요.' });
      const { token, change, ...r } = p === '/api/signup' ? await DB.signup(b, CH) : await DB.login(b).catch(e => { if (e.http === 401) slowHits.set(ak, (slowHits.get(ak) || 0) + 1); throw e; }); if (change) changed(change);
      return send(200, r, { 'Set-Cookie': cookie(token, 2592000) });
    }
    const t = tokenOf(req), bye = f => { for (const c of live) if (f(c)) { live.delete(c); c.res.end(); } };
    if (p === '/api/logout') { await DB.logout(t); if (t) bye(c => c.token === t); return send(200, { ok: true }, { 'Set-Cookie': cookie('', 0) }); }
    if (p === '/api/smite') return send(200, await smite(await DB.who(t), b));
    const u = await DB.who(t); if (!u) return send(401, { error: '로그인이 풀렸어요. 다시 로그인해 주세요.' });
    if (p === '/api/fav') return send(200, { teams: b.op === 'set' ? await DB.favSet(u.id, b.teams) : await DB.fav(u.id) });
    if (p === '/api/leave') { await DB.leave(u.id, b.pw); bye(c => c.uid === u.id); spread({ gone: u.id }); return send(200, { ok: true }, { 'Set-Cookie': cookie('', 0) }); }
    if (p === '/api/report') { const r = await DB.report(u, String(b.uid || ''), b.why); if (r.ban) { bye(c => c.uid === b.uid); spread({ gone: b.uid }); } return send(200, r); }
    if (p === '/api/admin' || p === '/api/ban' || p === '/api/unban' || p === '/api/reset') {
      if (!u.own) return send(403, { error: '관리자만 쓸 수 있어요.' }); const id = String(b.uid || '');
      if (p === '/api/ban') { await DB.ban(id); bye(c => c.uid === id); spread({ gone: id }); } else if (p === '/api/unban') { await DB.unban(id); spread({ hi: 1 }); }
      if (p === '/api/reset') { const temp = await DB.reset(id); bye(c => c.uid === id); return send(200, { users: await DB.members(), temp }); }
      return send(200, { users: await DB.members() });
    }
    // 쓰는 중 표시: 그 상대에게만 보내고 저장하지 않는다
    if (p === '/api/room' && b.topic === 'dmt') { const to = String(b.data?.to || ''); for (const c of live) if (c.uid && c.uid === to) say(c, { room: { topic: 'dmt', data: { on: b.data.on ? 1 : 0 }, by: u.id } }); return send(200, { ok: true }); }
    if (p === '/api/room') { if (!['dm', 'dmx'].includes(b.topic) || JSON.stringify(b.data ?? null).length > 4096) return send(400, { error: '요청이 잘못됐어요.' }); spread({ room: { topic: b.topic, data: b.data, by: u.id, tab: String(b.tab || '').slice(0, 40) } }, true); return send(200, { ok: true }); }
    if (p === '/api/doc') {
      const m = /^(posts|cmts|likes|ccmts|prof|dm|chat|seen)\/(u[0-9a-f]{18})$/.exec(b.path || ''); if (!m) return send(400, { error: '요청이 잘못됐어요.' });
      if (b.op === 'get') return send(200, await DB.get(u, m[1], m[2]));
      const r = await DB.set(u, m[1], m[2], { data: b.data, rev: +b.rev || 0, merge: b.op === 'merge' && m[1] === 'chat' }, CH); if (!DB.PRIV.includes(m[1])) changed({ k: m[1], id: m[2], ...r });
      return send(200, { rev: r.rev });
    }
    send(404, { error: '없는 주소예요.' });
  } catch (e) {
    if (!e.bad && !e.say) console.error(e.message);
    if (!res.headersSent && !res.destroyed) send(e.http || (e.bad ? 400 : e.say ? 503 : 502), { error: e.bad ? '요청이 잘못됐어요.' : e.say || (p === '/api/opgg' ? 'OP.GG에서 자료를 받지 못했어요.' : '잠시 문제가 생겼어요. 조금 뒤에 다시 해주세요.') });
  }
}).listen(PORT, '0.0.0.0', () => { console.log(`켜졌어요. 포트 ${PORT}, DB ${DB.on ? '켜짐' : '꺼짐'}`); DB.open().catch(() => {}); });
