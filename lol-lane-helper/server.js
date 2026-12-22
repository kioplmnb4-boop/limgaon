// 롤 맞라인 도우미 서버. 따로 설치할 것 없이 Node 20 이상에서 "node server.js"로 켜져요.
// 하는 일: 1) 페이지 보여주기  2) OP.GG 자료를 대신 받아서 저장해 두기  3) AI 설명(열쇠가 있을 때만)
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib');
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

// ---------- 서버 ----------
const hits = new Map(); setInterval(() => hits.clear(), 60000).unref();
const body = req => new Promise((ok, no) => { let s = ''; req.on('data', d => { s += d; if (s.length > 4000) { no(Object.assign(new Error('big'), { bad: true })); req.destroy(); } }); req.on('end', () => { try { const j = JSON.parse(s); j && typeof j === 'object' ? ok(j) : no(Object.assign(new Error('json'), { bad: true })); } catch { no(Object.assign(new Error('json'), { bad: true })); } }); req.on('error', no); });
http.createServer(async (req, res) => {
  const p = req.url.split('?')[0], gz = /gzip/.test(req.headers['accept-encoding'] || '');
  const send = (c, o) => { let b = Buffer.from(JSON.stringify(o)); const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }; if (gz && b.length > 1000) { b = zlib.gzipSync(b); h['Content-Encoding'] = 'gzip'; } res.writeHead(c, h); res.end(b); };
  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p === '/healthz') return send(200, { ok: true });
      if (p === '/api/config') return send(200, { ai: !!KEY });
      const f = p === '/' ? 'index.html' : p.slice(1), x = Object.hasOwn(FILES, f) && FILES[f]; if (!x) return send(404, { error: '없는 주소예요.' });
      const z = gz && x.z; res.writeHead(200, { 'Content-Type': TYPES[f], 'Cache-Control': f.endsWith('.webp') ? 'public, max-age=86400' : 'no-cache', 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding', ...(z ? { 'Content-Encoding': 'gzip' } : {}) }); return res.end(req.method === 'HEAD' ? undefined : z || x.b);
    }
    if (req.method !== 'POST') return send(405, { error: '쓸 수 없는 방식이에요.' });
    const who = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim().slice(0, 60), n = (hits.get(who) || 0) + 1; hits.set(who, n);
    if (n > 90) return send(429, { error: '요청이 너무 많아요. 1분 뒤에 다시 해 주세요.' });
    const b = await body(req);
    if (p === '/api/opgg') return send(200, { text: await opgg(b.tool, b.input) });
    if (p === '/api/ai') return send(200, { text: await aiTip(b, who) });
    send(404, { error: '없는 주소예요.' });
  } catch (e) {
    if (!e.bad && !e.say) console.error(e.message);
    if (!res.headersSent && !res.destroyed) send(e.bad ? 400 : e.say ? 503 : 502, { error: e.bad ? '요청이 잘못됐어요.' : e.say || 'OP.GG에서 자료를 받지 못했어요.' });
  }
}).listen(PORT, '0.0.0.0', () => console.log(`켜졌어요. 포트 ${PORT}, AI ${KEY ? '켜짐' : '꺼짐'}`));
