// 강타 싸움 규칙. 페이지와 서버가 같은 파일을 쓴다: 서버는 판(딜 순서)을 만들고, 끝나면 누른 시각으로 똑같이 다시 계산해서 기록한다. 시간은 모두 정수 ms
const SmCore = (() => {
  const MAX = 9000, DMG = 1400, GAP = 170, LV = { easy: ['쉬움', 520, 110, .25], mid: ['보통', 340, 70, .12], hard: ['어려움', 215, 40, .04] };
  function make(lv) {
    const rnd = (a, b) => Math.round(a + Math.random() * (b - a)), [, m, s, e] = LV[lv], ds = []; let t = 200, sum = 0;
    // 작은 딜이 계속 들어오다가 가끔 큰 딜이 터진다
    while (sum < MAX) { const d = Math.random() < .09 ? rnd(300, 620) : rnd(45, 150); ds.push([t, d]); sum += d; t += rnd(90, 210); }
    // delay: 1400 이하가 된 뒤 상대가 누르기까지. early: 상대가 너무 일찍 누르는 체력(0이면 안 그런다)
    const g = s * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(6.283185 * Math.random());
    return { lv, ds, delay: Math.max(120, Math.round(m + g)), early: Math.random() < e ? DMG + rnd(30, 260) : 0, atk: Array.from({ length: 40 }, () => rnd(80, 110)) };
  }
  const start = g => ({ g, hp: MAX, i: 0, ai: Infinity, aiUsed: false, low: 0, used: false, miss: 0, last: -1e9, n: 0, res: null, ev: [] });
  const end = (s, w, h, t) => { s.res = { w, h, d: DMG - h, t, late: w === 'me' && s.ai < Infinity ? s.ai - t : null, early: s.miss, react: w === 'foe' ? t - s.low : null }; };
  function hit(s, d, t) { s.hp = Math.max(0, s.hp - d); if (!s.aiUsed && s.hp > 0 && s.hp <= DMG && s.ai === Infinity) { s.low = t; s.ai = t + s.g.delay; } }
  function step(s, t) {
    while (!s.res) {
      const nx = s.i < s.g.ds.length ? s.g.ds[s.i][0] : Infinity, m = Math.min(nx, s.ai); if (m > t) return; if (m === Infinity) { end(s, 'none', 0, t); return; }
      if (m === s.ai) { end(s, 'foe', s.hp, m); return; }
      const d = s.g.ds[s.i++][1]; hit(s, d, m); if (d >= 300) s.ev.push(['big', d]); if (!s.hp) { end(s, 'none', 0, m); return; }
      if (s.g.early && !s.aiUsed && s.hp <= s.g.early && s.hp > DMG) { s.aiUsed = true; s.ev.push(['foeMiss', s.hp]); hit(s, DMG, m); if (!s.hp) { end(s, 'none', 0, m); return; } }
    }
  }
  function attack(s, t) { step(s, t); if (s.res || t - s.last < GAP) return false; s.last = t; const d = s.g.atk[s.n++ % s.g.atk.length]; hit(s, d, t); s.ev.push(['atk', d]); if (!s.hp) end(s, 'last', 0, t); return true; }
  function smite(s, t) { step(s, t); if (s.res || s.used) return false; s.used = true; if (s.hp <= DMG) { end(s, 'me', s.hp, t); return true; } s.miss = s.hp; s.ev.push(['miss', s.hp]); hit(s, DMG, t); return true; }
  // 누른 기록 [시각, 1이면 강타]로 처음부터 다시 계산한다
  function replay(g, acts) { const s = start(g); for (const [t, k] of acts) { if (s.res) break; k ? smite(s, t) : attack(s, t); } step(s, 1e7); return s.res; }
  return { MAX, DMG, GAP, LV, make, start, step, attack, smite, replay };
})();
if (typeof module !== 'undefined') module.exports = SmCore;
