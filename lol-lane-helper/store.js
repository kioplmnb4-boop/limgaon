// 회원과 글을 Postgres에 저장하는 부분. DATABASE_URL이 있을 때만 켜져요.
const crypto = require('crypto'), { promisify } = require('util');
const scrypt = promisify(crypto.scrypt), DAY = 864e5;
const URL_ = process.env.DATABASE_URL || '', ADMIN_PW = process.env.ADMIN_PW || '';
const BAN_AT = 2;                 // 서로 다른 사람 몇 명이 신고하면 정지할지
const WHY = ['욕설, 비방', '도배, 광고', '사기, 사칭', '부적절한 글이나 닉네임', '기타'];
// 같은 코드로 사이트를 하나 더 열 때 쓴다. DB_NAME을 적으면 같은 DB 주소 안에 그 이름의 DB를 따로 만들어서 회원과 글이 섞이지 않는다
const DB_NAME = process.env.DB_NAME || '';
let pool = null, ready = null;
const fail = (code, say) => Object.assign(new Error(say), { code, say, http: code });
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const str = (v, n) => typeof v === 'string' ? v.replace(/\u0000/g, '').slice(0, n) : '';
const num = v => Number.isFinite(+v) ? Math.max(0, Math.min(4e12, Math.floor(+v))) : 0;
const arr = (v, n) => Array.isArray(v) ? v.slice(-n) : [];

function open() {
  if (!URL_) return Promise.resolve(false);
  return ready ??= (async () => {
    const { Pool, Client } = require('pg');
    if (DB_NAME && !/^[a-z][a-z0-9_]{0,30}$/.test(DB_NAME)) throw new Error('DB_NAME은 영어 소문자, 숫자, _ 로 써주세요.');
    // Render 바깥 주소로 붙을 때만 암호 연결을 켠다. Neon 주소에는 sslmode가 이미 적혀 있다
    const ssl = /\.render\.com/.test(URL_) && !/sslmode=/.test(URL_) ? { ssl: true } : {};
    if (DB_NAME && !pool) {
      const c = new Client({ connectionString: URL_, connectionTimeoutMillis: 15000, ...ssl }); c.on('error', () => {});
      try { await c.connect(); if (!(await c.query('SELECT 1 FROM pg_database WHERE datname=$1', [DB_NAME])).rowCount) await c.query(`CREATE DATABASE "${DB_NAME}"`).catch(e => { if (e.code !== '42P04' && e.code !== '23505') throw e; }); } finally { await c.end().catch(() => {}); }
    }
    const own = () => { const u = new URL(URL_); u.pathname = '/' + DB_NAME; return u.href; };
    pool ??= new Pool({ connectionString: DB_NAME ? own() : URL_, max: 5, idleTimeoutMillis: 20000, connectionTimeoutMillis: 15000, ...ssl });
    pool.on('error', e => console.error('DB 연결이 끊겼어요:', e.message));
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY, login text UNIQUE NOT NULL, pass text NOT NULL, nick text UNIQUE NOT NULL, made timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS sessions(token text PRIMARY KEY, uid text NOT NULL REFERENCES users(id) ON DELETE CASCADE, ends timestamptz NOT NULL);
      CREATE TABLE IF NOT EXISTS docs(col text NOT NULL, uid text NOT NULL REFERENCES users(id) ON DELETE CASCADE, data jsonb NOT NULL, rev bigint NOT NULL DEFAULT 1, PRIMARY KEY(col, uid));
      CREATE TABLE IF NOT EXISTS files(id text PRIMARY KEY, uid text NOT NULL REFERENCES users(id) ON DELETE CASCADE, type text NOT NULL, size int NOT NULL, data bytea NOT NULL, used boolean NOT NULL DEFAULT false, made timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS smite(uid text NOT NULL REFERENCES users(id) ON DELETE CASCADE, lv text NOT NULL, w int NOT NULL DEFAULT 0, l int NOT NULL DEFAULT 0, s int NOT NULL DEFAULT 0, bs int NOT NULL DEFAULT 0, b int, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(uid,lv));
      ALTER TABLE users ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS fresh boolean NOT NULL DEFAULT false;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS banned timestamptz;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS fav jsonb;
      CREATE TABLE IF NOT EXISTS ogc(k text PRIMARY KEY, v bytea NOT NULL, t bigint NOT NULL);
      DELETE FROM ogc WHERE t < extract(epoch FROM now())*1000 - 259200000 OR k NOT IN (SELECT k FROM ogc ORDER BY t DESC LIMIT 3000);
      CREATE TABLE IF NOT EXISTS reports(target text NOT NULL REFERENCES users(id) ON DELETE CASCADE, who text NOT NULL REFERENCES users(id) ON DELETE CASCADE, why text NOT NULL, done boolean NOT NULL DEFAULT false, made timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(target, who));
      DELETE FROM sessions WHERE ends < now();`);
    await seed();
    console.log('DB에 연결했어요.'); return true;
  })().catch(e => { ready = null; console.error('DB에 연결하지 못했어요:', e.message); throw fail(503, 'DB에 연결하지 못했어요. 잠시 뒤에 다시 해주세요.'); });
}

// ---------- 비밀번호 (scrypt로 바꿔서 저장. 원래 비밀번호는 저장하지 않는다) ----------
let chain = Promise.resolve();
const slow = f => { const p = chain.then(f, f); chain = p.catch(() => {}); return p; };   // 무료 서버가 멈추지 않게 하나씩
const hash = (pw, salt = crypto.randomBytes(16)) => slow(async () => salt.toString('base64') + '.' + (await scrypt(pw.normalize('NFKC'), salt, 32, { N: 16384, r: 8, p: 1 })).toString('base64'));
async function same(pw, saved) { const [s, h] = saved.split('.'), a = Buffer.from((await hash(pw, Buffer.from(s, 'base64'))).split('.')[1], 'base64'), b = Buffer.from(h, 'base64'); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const DUMMY = 'AAAAAAAAAAAAAAAAAAAAAA==.' + Buffer.alloc(32).toString('base64');

// 관리자 계정(아이디 admin)을 한 번 만든다. ADMIN_PW가 없으면 처음 비밀번호를 무작위로 만들어 서버 기록(로그)에만 적는다.
// 이 비밀번호는 새 비밀번호를 정하는 데만 쓸 수 있다. 누구나 아는 admin/admin은 쓰지 않는다
const FIRST = process.env.ADMIN_FIRST_PW || '';
const firstPw = () => { const p = FIRST || crypto.randomBytes(9).toString('base64url'); if (!FIRST) console.log(`관리자(admin) 처음 비밀번호: ${p}  로그인하면 새 비밀번호를 정하게 돼요.`); return p; };
async function seed() {
  const a = (await pool.query(`SELECT id,pass,fresh FROM users WHERE login='admin'`)).rows[0], set = ADMIN_PW.length >= 8;
  if (!a) {
    const uid = 'u' + crypto.randomBytes(9).toString('hex');
    const r = await pool.query(`INSERT INTO users(id,login,pass,nick,admin,fresh) VALUES($1,'admin',$2,'admin',true,$3) ON CONFLICT DO NOTHING`, [uid, await hash(set ? ADMIN_PW : firstPw()), !set]);
    if (r.rowCount) await pool.query(`INSERT INTO docs(col,uid,data) VALUES('prof',$1,$2)`, [uid, { n: 'admin', ic: 'Viego', a: 1, t: Date.now() }]);
  } else if (set && !await same(ADMIN_PW, a.pass)) { await pool.query('UPDATE users SET pass=$1, fresh=false WHERE id=$2', [await hash(ADMIN_PW), a.id]); await pool.query('DELETE FROM sessions WHERE uid=$1', [a.id]); }
  else if (!set && !FIRST && a.fresh && await same('admin', a.pass)) await pool.query('UPDATE users SET pass=$1 WHERE id=$2', [await hash(firstPw()), a.id]);   // 예전에 만든 admin/admin이 그대로면 바꾼다
  // 관리자 표시(a)는 서버만 붙인다. 보낸 값에 있어도 clean이 버린다
  await pool.query(`UPDATE docs SET data=data||'{"a":1}' WHERE col='prof' AND uid IN (SELECT id FROM users WHERE admin) AND NOT data ? 'a'`);
}

const nickOf = v => str(v, 40).trim().replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').replace(/\s+/g, ' ');
const nickKey = n => n.normalize('NFKC').replace(/\s/g, '').toLowerCase();
function nickCheck(v, admin) { const n = nickOf(v); if (n.length > 12 || nickKey(n).length < 2) throw fail(400, '닉네임은 2~12글자로 써주세요.'); if (!admin && /admin|관리자|운영자/.test(nickKey(n))) throw fail(400, '관리자로 보이는 닉네임은 쓸 수 없어요.'); return n; }
// 아이디: 한글, 영어, 숫자, _ 와 띄어쓰기. 대소문자와 띄어쓰기만 다르면 같은 아이디로 본다
const idKey = v => str(v, 60).normalize('NFC').replace(/\s/g, '').toLowerCase();
// 롤 닉네임#태그. 본인에게만 돌려주고 남에게는 보내지 않는다
const riot = v => { const s = str(v, 34).normalize('NFC').trim(); return /^[^#\u0000-\u001f]{1,24}#[^#\s\u0000-\u001f][^#\u0000-\u001f]{0,7}$/.test(s) ? { r: s } : {}; };
const hideR = d => { if (!d || !d.r) return d; const { r, ...o } = d; return o; };
async function newSession(uid) { const t = crypto.randomBytes(32).toString('base64url'); await pool.query(`INSERT INTO sessions VALUES($1,$2,now()+interval '30 days')`, [sha(t), uid]); return t; }

async function signup({ id, pw, nick, ic, r }, champs) {
  await open(); const raw = str(id, 60).normalize('NFC').trim(), login = idKey(id);
  if (raw.length > 14 || !/^[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9_ ]+$/.test(raw) || login.length < 2) throw fail(400, '아이디는 한글, 영어, 숫자로 2~14글자로 써주세요.');
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 100) throw fail(400, '비밀번호는 8글자 이상으로 써주세요.');
  if (idKey(pw) === login) throw fail(400, '비밀번호를 아이디와 다르게 써주세요.');
  const n = nickCheck(nick), h = await hash(pw), uid = 'u' + crypto.randomBytes(9).toString('hex'), c = await pool.connect();
  const data = { n, ic: Object.hasOwn(champs, ic) ? ic : 'Jinx', t: Date.now(), ...riot(r) };
  try {
    await c.query('BEGIN'); await c.query('INSERT INTO users(id,login,pass,nick) VALUES($1,$2,$3,$4)', [uid, login, h, nickKey(n)]);
    await c.query(`INSERT INTO docs(col,uid,data) VALUES('prof',$1,$2)`, [uid, data]); await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); if (e.code === '23505') throw fail(409, /nick/.test(e.constraint) ? '이미 다른 사람이 쓰는 닉네임이에요.' : '이미 있는 아이디예요.'); throw e; }
  finally { c.release(); }
  return { token: await newSession(uid), me: uid, own: false, change: { k: 'prof', id: uid, data, rev: 1 } };
}
const tries = new Map();
async function login({ id, pw, npw }) {
  await open(); const l = idKey(id), t = tries.get(l);
  if (t && t.until < Date.now()) tries.delete(l); else if (t?.n >= 10) throw fail(429, '비밀번호를 너무 많이 틀렸어요. 15분 뒤에 다시 해주세요.');
  const u = (await pool.query('SELECT id,pass,admin,fresh,banned FROM users WHERE login=$1', [l])).rows[0], ok = await same(typeof pw === 'string' ? pw.slice(0, 100) : '', u?.pass || DUMMY);
  if (!u || !ok) { if (tries.size > 5000) tries.clear(); tries.set(l, { n: (tries.get(l)?.n || 0) + 1, until: Date.now() + 9e5 }); throw fail(401, '아이디나 비밀번호가 맞지 않아요.'); }
  tries.delete(l); if (u.banned) throw fail(403, '신고를 받아 이용이 정지된 계정이에요. 관리자에게 문의해 주세요.');
  if (u.fresh) {
    if (typeof npw !== 'string' || !npw) throw fail(428, '앞으로 쓸 새 비밀번호를 정해 주세요.');
    if (npw.length < 8 || npw.length > 100) throw fail(400, '새 비밀번호는 8글자 이상으로 써주세요.'); if (npw === pw) throw fail(400, '지금 쓴 비밀번호와 다르게 정해 주세요.');
    const r = await pool.query('UPDATE users SET pass=$1, fresh=false WHERE id=$2 AND fresh', [await hash(npw), u.id]); if (!r.rowCount) throw fail(409, '이미 비밀번호가 정해졌어요. 다시 로그인해 주세요.');
  }
  return { token: await newSession(u.id), me: u.id, own: u.admin };
}
async function who(token) {
  if (!URL_ || !token) return null; await open();
  const u = (await pool.query('SELECT u.id,u.admin FROM sessions s JOIN users u ON u.id=s.uid WHERE s.token=$1 AND s.ends>now() AND u.banned IS NULL', [sha(token)])).rows[0];
  return u ? { id: u.id, own: u.admin } : null;
}
const logout = async token => { if (URL_ && token) { await open(); await pool.query('DELETE FROM sessions WHERE token=$1', [sha(token)]); } };
async function leave(uid, pw) {
  const u = (await pool.query('SELECT pass FROM users WHERE id=$1', [uid])).rows[0];
  if (!u || !await same(typeof pw === 'string' ? pw.slice(0, 100) : '', u.pass)) throw fail(403, '비밀번호가 맞지 않아요.');
  if (!(await pool.query('DELETE FROM users WHERE id=$1 AND NOT admin', [uid])).rowCount) throw fail(403, '관리자 계정은 탈퇴할 수 없어요.');
}

// ---------- 신고와 정지 ----------
const lockUser = async (c, uid) => { const t = (await c.query('SELECT id,admin,banned FROM users WHERE id=$1 FOR UPDATE', [uid])).rows[0]; if (!t) throw fail(404, '없는 회원이에요.'); if (t.admin) throw fail(403, '관리자는 신고하거나 정지할 수 없어요.'); return t; };
async function tx(f) { const c = await pool.connect(); try { await c.query('BEGIN'); const r = await f(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); } }
const stop = async (c, uid) => { await c.query('UPDATE users SET banned=now() WHERE id=$1', [uid]); await c.query('DELETE FROM sessions WHERE uid=$1', [uid]); };
// 한 사람은 같은 회원을 한 번만 신고할 수 있다. 관리자가 해제하면 7일 뒤에 다시 신고할 수 있다
const report = (user, uid, why) => tx(async c => {
  if (uid === user.id) throw fail(400, '나를 신고할 수는 없어요.'); const t = await lockUser(c, uid); if (t.banned) throw fail(409, '이미 정지된 회원이에요.');
  const r = await c.query(`INSERT INTO reports(target,who,why) VALUES($1,$2,$3) ON CONFLICT(target,who) DO UPDATE SET why=$3, done=false, made=now() WHERE reports.done AND reports.made < now()-interval '7 days'`, [uid, user.id, WHY.includes(why) ? why : '기타']);
  if (!r.rowCount) throw fail(409, '이미 신고한 회원이에요.');
  const n = +(await c.query('SELECT count(*) FROM reports WHERE target=$1 AND NOT done', [uid])).rows[0].count, ban = n >= BAN_AT; if (ban) await stop(c, uid); return { ban };
});
const ban = uid => tx(async c => { await lockUser(c, uid); await stop(c, uid); });
const unban = uid => tx(async c => { await lockUser(c, uid); await c.query('UPDATE users SET banned=NULL WHERE id=$1', [uid]); await c.query('UPDATE reports SET done=true, made=now() WHERE target=$1 AND NOT done', [uid]); });
// 비밀번호를 잊은 회원에게 줄 임시 비밀번호. 한 번 로그인하면 새 비밀번호를 정해야 하고, 원래 비밀번호와 로그인은 모두 끊긴다
async function reset(uid) {
  const A = 'abcdefghjkmnpqrstuvwxyz23456789', temp = Array.from({ length: 10 }, () => A[crypto.randomInt(A.length)]).join(''), h = await hash(temp);
  const login = await tx(async c => { const u = (await c.query('SELECT login,admin FROM users WHERE id=$1 FOR UPDATE', [uid])).rows[0]; if (!u) throw fail(404, '없는 회원이에요.'); if (u.admin) throw fail(403, '관리자 비밀번호는 여기서 바꿀 수 없어요.'); await c.query('UPDATE users SET pass=$1, fresh=true WHERE id=$2', [h, uid]); await c.query('DELETE FROM sessions WHERE uid=$1', [uid]); return u.login; });
  tries.delete(login); return { login, pw: temp };
}
// 강타 싸움 기록. win: 이김, false: 짐, null: 무승부. d: 1400까지 남은 차이(강타로 이겼을 때만)
async function smSave(uid, lv, win, d) {
  const old = (await pool.query('SELECT b FROM smite WHERE uid=$1 AND lv=$2', [uid, lv])).rows[0];
  await pool.query(`INSERT INTO smite AS x(uid,lv,w,l,s,bs,b) VALUES($1,$2,$3,$4,$3,$3,$5) ON CONFLICT(uid,lv) DO UPDATE SET w=x.w+$3, l=x.l+$4, s=CASE WHEN $4=1 THEN 0 ELSE x.s+$3 END, bs=greatest(x.bs,x.s+$3), b=least(x.b,$5), at=CASE WHEN x.s+$3>x.bs THEN now() ELSE x.at END`, [uid, lv, win === true ? 1 : 0, win === false ? 1 : 0, d]);
  return d != null && (old?.b == null || d < old.b);
}
async function smRank(lv, uid) {
  const q = `SELECT m.uid AS u, p.data->>'n' AS n, m.w, m.l, m.s, m.bs, m.b, row_number() OVER (ORDER BY m.bs DESC, m.b ASC NULLS LAST, m.at)::int AS rank FROM smite m JOIN users u ON u.id=m.uid AND u.banned IS NULL LEFT JOIN docs p ON p.col='prof' AND p.uid=m.uid WHERE m.lv=$1`;
  const rows = (await pool.query(`SELECT * FROM (${q} AND m.bs>0) t ORDER BY rank LIMIT 20`, [lv])).rows, me = uid ? (await pool.query(`SELECT * FROM (${q}) t WHERE u=$2`, [lv, uid])).rows[0] || null : null; return { rows, me };
}
// OP.GG 답을 압축해서 저장해 둔다. 서버가 쉬었다 켜져도 다시 쓰고, OP.GG가 멈췄을 때 예전 자료로 쓴다(3일, 3000개까지)
const zl = require('zlib'), gz = promisify(zl.gzip), ungz = promisify(zl.gunzip);
async function ogGet(k) { await open(); const r = (await pool.query('SELECT v,t FROM ogc WHERE k=$1', [k])).rows[0]; return r ? { v: (await ungz(r.v)).toString('utf8'), t: +r.t } : null; }
async function ogPut(k, v, t) { await open(); await pool.query('INSERT INTO ogc VALUES($1,$2,$3) ON CONFLICT(k) DO UPDATE SET v=$2, t=$3', [k, await gz(v), t]); }
// 좋아하는 대회 팀 (본인만 본다)
const fav = async uid => (await pool.query('SELECT fav FROM users WHERE id=$1', [uid])).rows[0]?.fav ?? null;
async function favSet(uid, l) {
  const s = (v, n) => typeof v === 'string' && v.length <= n && !/[\u0000-\u001f]/.test(v);
  if (!Array.isArray(l) || l.length > 5 || l.some(t => !t || !/^\d{1,9}$/.test(t.id) || typeof t.id !== 'string' || !s(t.name, 40) || !t.name || !s(t.acronym, 12) || !s(t.image_url, 200)) || new Set(l.map(t => t.id)).size !== l.length) throw fail(400, '요청이 잘못됐어요.');
  const v = l.map(t => ({ id: t.id, name: t.name, acronym: t.acronym, image_url: t.image_url })); await pool.query('UPDATE users SET fav=$1 WHERE id=$2', [JSON.stringify(v), uid]); return v;
}
const smDel = (lv, uid) => pool.query('DELETE FROM smite WHERE uid=$1 AND lv=$2', [uid, lv]);
async function members() {
  return (await pool.query(`SELECT u.id, u.login, d.data->>'n' AS n, d.data->>'ic' AS ic, u.made, u.banned, coalesce(r.n,0)::int AS cnt, r.why FROM users u LEFT JOIN docs d ON d.col='prof' AND d.uid=u.id
    LEFT JOIN (SELECT target, count(*) AS n, array_agg(why ORDER BY made) AS why FROM reports WHERE NOT done GROUP BY target) r ON r.target=u.id
    WHERE NOT u.admin ORDER BY (u.banned IS NOT NULL OR coalesce(r.n,0)>0) DESC, coalesce(r.n,0) DESC, u.made DESC LIMIT 1000`)).rows;
}

// ---------- 글, 댓글, 대화 ----------
const OPEN = ['likes', 'ccmts', 'prof'], LOCK = ['posts', 'cmts', 'dm'], COLS = [...OPEN, ...LOCK], PRIV = ['chat', 'seen'];   // LOCK은 로그인한 사람만 읽는다
// 사진: DB에 둔다. 무료 DB가 가득 차지 않게 한 장, 한 사람, 전체 크기를 정해 둔다
const FMAX = 10 * 1048576 + 64, FALL = (+process.env.FILE_MB || 380) * 1048576, FUSER = Math.min(100 * 1048576, FALL), FID = /^[0-9a-f]{32}$/;
const pics = v => { const f = arr(v, 4).filter(g => g && FID.test(g.i) && g.w > 0 && g.h > 0 && g.w <= 20000 && g.h <= 20000).map(g => ({ i: String(g.i), w: Math.round(g.w), h: Math.round(g.h) })); return f.length ? { f } : {}; };
const picIds = d => new Set(arr(d?.items, 400).flatMap(x => Array.isArray(x?.f) ? x.f.map(g => g.i) : x?.f ? [x.f] : []));
function sniff(b) { const s = b.toString('latin1', 0, 12); return s.startsWith('GIF8') ? 'image/gif' : s.startsWith('\x89PNG') ? 'image/png' : s.startsWith('\xff\xd8\xff') ? 'image/jpeg' : s.startsWith('RIFF') && s.slice(8) === 'WEBP' ? 'image/webp' : ''; }
async function putFile(uid, b, dm) {
  const type = dm ? 'bin' : sniff(b); if (!type || b.length < 20) throw fail(400, '사진이나 GIF만 올릴 수 있어요.');
  await pool.query(`DELETE FROM files WHERE NOT used AND made<now()-interval '2 hours'`);
  const s = (await pool.query('SELECT coalesce(sum(size),0)::bigint AS a, coalesce(sum(size) FILTER (WHERE uid=$1),0)::bigint AS u FROM files', [uid])).rows[0];
  if (+s.u + b.length > FUSER) throw fail(400, `한 사람이 올릴 수 있는 사진은 모두 합쳐 ${Math.round(FUSER / 1048576)}MB까지예요. 예전 사진을 지워 주세요.`);
  if (+s.a + b.length > FALL) throw fail(400, '사이트의 사진 저장 공간이 가득 찼어요. 관리자에게 알려 주세요.');
  const id = crypto.randomBytes(16).toString('hex'); await pool.query('INSERT INTO files(id,uid,type,size,data) VALUES($1,$2,$3,$4,$5)', [id, uid, type, b.length, b]); return id;
}
async function getFile(id) { return FID.test(id) ? (await pool.query('SELECT f.type,f.data FROM files f JOIN users u ON u.id=f.uid WHERE f.id=$1 AND u.banned IS NULL', [id])).rows[0] : null; }
const ROLE = ['TOP', 'JUNGLE', 'MID', 'ADC', 'SUP'];
// 보낸 값에서 아는 항목만 골라 담는다
function clean(col, d, champs, admin) {
  const a = (n, f) => ({ items: arr(d.items, n).filter(x => x && typeof x === 'object' && str(x.id ?? x.i, 40)).map(f) });
  if (col === 'posts') return a(40, x => ({ id: str(x.id, 40), t: num(x.t), ...(x.e ? { e: num(x.e) } : {}), k: str(x.k, 4), h: str(x.h, 60), b: str(x.b, 1500), n: str(x.n, 12), ...(admin && x.pin === 1 ? { pin: 1 } : {}), ...pics(x.f), ...(x.q && ROLE.includes(x.q.m) && (x.q.w === 'ANY' || ROLE.includes(x.q.w)) && Object.hasOwn(champs, x.q.c) ? { q: { m: x.q.m, w: x.q.w, c: x.q.c, g: str(x.q.g, 22), ...(x.q.d === 1 ? { d: 1 } : {}) } } : {}) }));
  if (col === 'cmts') return a(150, x => ({ id: str(x.id, 40), p: str(x.p, 40), t: num(x.t), b: str(x.b, 300), n: str(x.n, 12), ...pics(x.f) }));
  if (col === 'ccmts') return a(300, x => ({ id: str(x.id, 40), c: str(x.c, 30), t: num(x.t), b: str(x.b, 300), n: str(x.n, 12) }));
  if (col === 'dm') return a(400, x => ({ i: str(x.i, 40), t: num(x.t), k: str(x.k, 40), v: str(x.v, 40), c: str(x.c, 3000), ...(FID.test(x.f) ? { f: String(x.f) } : {}) }));
  if (col === 'likes') return { ids: arr(d.ids, 400).map(x => str(x, 40)).filter(Boolean) };
  if (col === 'prof') { const pk = str(d.pk, 120); return { n: nickCheck(d.n, admin), ic: Object.hasOwn(champs, d.ic) ? d.ic : 'Jinx', t: num(d.t), ...riot(d.r), ...(admin ? { a: 1 } : {}), ...(/^[\w-]{40,50}\.[\w-]{40,50}$/.test(pk) ? { pk } : {}) }; }
  if (col === 'seen') return { ids: arr(d.ids, 2000).map(x => str(x, 40)).filter(Boolean) };   // 이미 본 댓글 번호
  // chat: 나만 읽는 대화 열쇠와 읽음, 차단 표시
  const m = o => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, v]) => /^u[0-9a-f]{18}$/.test(k) && ['number', 'boolean'].includes(typeof v)).slice(0, 2000)), j = d.jwk || {};
  return { jwk: { kty: 'EC', crv: 'P-256', x: str(j.x, 60), y: str(j.y, 60), d: str(j.d, 60) }, read: m(d.read), block: m(d.block) };
}
async function all(user) {
  await open(); const cols = user ? COLS : OPEN, o = Object.fromEntries(COLS.map(c => [c, {}]));
  for (const r of (await pool.query('SELECT d.col,d.uid,d.data,d.rev FROM docs d JOIN users u ON u.id=d.uid WHERE d.col = ANY($1) AND u.banned IS NULL', [cols])).rows) o[r.col][r.uid] = [r.col === 'prof' && r.uid !== user?.id ? hideR(r.data) : r.data, +r.rev];
  return o;
}
const canRead = (user, col, uid) => PRIV.includes(col) ? user?.id === uid : OPEN.includes(col) || LOCK.includes(col) && !!user;
async function get(user, col, uid) {
  if (!canRead(user, col, uid)) throw fail(user ? 403 : 401, '로그인이 필요해요.');
  const r = (await pool.query('SELECT data,rev FROM docs WHERE col=$1 AND uid=$2', [col, uid])).rows[0]; return { data: (col === 'prof' && uid !== user?.id ? hideR(r?.data) : r?.data) ?? null, rev: +(r?.rev || 0) };
}
async function set(user, col, uid, { data, rev, merge }, champs) {
  if (!user) throw fail(401, '로그인이 풀렸어요. 다시 로그인해 주세요.');
  if (!COLS.includes(col) && !PRIV.includes(col) || !data || typeof data !== 'object') throw fail(400, '요청이 잘못됐어요.');
  const mine = user.id === uid; if (!mine && !(user.own && ['posts', 'cmts', 'ccmts'].includes(col))) throw fail(403, '내 글만 바꿀 수 있어요.');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [col + '/' + uid]);
    const old = (await c.query('SELECT data,rev FROM docs WHERE col=$1 AND uid=$2', [col, uid])).rows[0], now = +(old?.rev || 0);
    if (!merge && now !== rev) throw fail(409, '다른 곳에서 먼저 바뀌었어요. 다시 해주세요.');
    let d = merge ? { ...old?.data, ...Object.fromEntries(['read', 'block'].map(k => [k, { ...old?.data?.[k], ...data[k] }])) } : data;
    // 관리자는 남의 글을 지울 수만 있고 고칠 수는 없다
    if (!mine) { const keep = new Set(arr(d.items, 400).map(x => x?.id)); d = { items: arr(old?.data?.items, 400).filter(x => keep.has(x.id)) }; }
    d = clean(col, d, champs, user.own);
    if (col === 'prof') await c.query('UPDATE users SET nick=$1 WHERE id=$2', [nickKey(d.n), uid]);
    await c.query('INSERT INTO docs(col,uid,data,rev) VALUES($1,$2,$3,$4) ON CONFLICT(col,uid) DO UPDATE SET data=$3, rev=$4', [col, uid, d, now + 1]);
    // 글에서 빠진 사진은 지우고, 쓰인 사진은 남긴다
    if (LOCK.includes(col)) { const a = picIds(old?.data), z = picIds(d), del = [...a].filter(i => !z.has(i)), add = [...z].filter(i => !a.has(i)); if (del.length) await c.query('DELETE FROM files WHERE uid=$1 AND id=ANY($2)', [uid, del]); if (add.length) await c.query('UPDATE files SET used=true WHERE uid=$1 AND id=ANY($2)', [uid, add]); }
    await c.query('COMMIT'); return { data: d, rev: now + 1 };
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); if (e.code === '23505') throw fail(409, '이미 다른 사람이 쓰는 닉네임이에요.'); throw e; }
  finally { c.release(); }
}
module.exports = { on: !!URL_, open, signup, login, who, logout, leave, all, get, set, report, ban, unban, reset, members, putFile, getFile, hideR, smSave, smRank, smDel, fav, favSet, ogGet, ogPut, FMAX, OPEN, LOCK, PRIV };
