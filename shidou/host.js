// 閲覧ソフトの指導対局：始めの画面と、対局の画面（サーバーと同じ shidou_page.html を iframe に入れた物）と、worker.mjs のつなぎ（12/27）。
//
// 対局の画面は、サーバーの時と同じく fetch で /api/state（長く待つ読み）と POST /api/… を呼ぶ。ここでは fetch だけを差し替え、
// サーバーの Handler と同じ返事を worker（Python）から作る。画面の HTML・動きは替えない。
// - POST /api/… は worker の api で受け、受けた様子をすぐ画面へ返す。「次へ」（/api/next・/api/continue）の後は worker の step で
//   人の答えが要る所まで進め、その間の卓（frames）を、サーバーの Board.sync と同じく、ほかの人が打った後だけ ma 秒ずつ見せる
// - 牌譜（/haifu）は新しいタブ（開けない時はこの画面の上）に出す。「はじめの画面へ」（/_lobby/）はこの始めの画面に戻る
const $ = (id) => document.getElementById(id);
const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
let seq = 0;
const waits = new Map();
let progressText = '';

worker.onmessage = (ev) => {
  const m = ev.data || {};
  if ('progress' in m) { progressText = m.progress; if (!booted) msg(m.progress ? m.progress + '…' : ''); return; }
  const w = waits.get(m.id);
  if (!w) return;
  waits.delete(m.id);
  if (m.ok) w.ok(m.result); else w.ng(new Error(m.error));
};
worker.onerror = (e) => {
  bootError = '読み込めませんでした（' + (e.message || 'Worker が止まった') + '）。画面を読み直して下さい';
  msg(bootError, true);
  for (const w of waits.values()) w.ng(new Error(bootError));
  waits.clear();
};

function call(op, arg = {}) {
  return new Promise((ok, ng) => {
    const id = ++seq;
    waits.set(id, { ok, ng });
    worker.postMessage({ id, op, ...arg });
  });
}

function msg(t, ng) { $('msg').textContent = t || ''; $('msg').className = ng ? 'ng' : ''; }
function emsg(t, ng) { $('emsg').textContent = t || ''; $('emsg').className = ng ? 'ng' : ''; }
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// ---------------------------------------------------------------- 起動
let booted = null;
let bootError = '';
const boot = call('boot').then((b) => {
  booted = b;
  $('ver').textContent = `版 ${String(b.commit).slice(0, 7)}${b.dirty ? '（試し）' : ''}・Pyodide ${b.pyodide}`
    + (b.persist ? '' : '・この閲覧ソフトでは、記録はこの画面を閉じるまでだけ残ります');
  if (!G) msg('');
  return b;
}, (e) => { bootError = '読み込めませんでした：' + e.message; msg(bootError, true); throw e; });

const NAME_KEY = 'zanleague-shidou-name';
const PERSON_KEY = 'zanleague-shidou-person';
function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } return v; }
function person() {
  let p = store(PERSON_KEY);
  if (!/^g[0-9a-f]{6}$/.test(p || '')) {
    const b = crypto.getRandomValues(new Uint8Array(3));
    p = 'g' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    store(PERSON_KEY, p);
  }
  return p;
}
$('name').value = store(NAME_KEY) || '';

// ---------------------------------------------------------------- 対局の画面に渡す様子
// G：今の対局。disp は画面に渡す様子（サーバーの Board.public と同じ形。v はここで数え直す）
let G = null;

function setDisp(s) {
  G.hv += 1;
  G.disp = { ...s, v: G.hv };
  if (s.phase === 'stopped' || s.phase === 'error') G.over = true;
  for (const f of G.waiters.splice(0)) f();
}

function waitChange(g, since, ms) {
  if (since !== g.hv) return Promise.resolve();
  return new Promise((ok) => {
    const done = () => { clearTimeout(t); const i = g.waiters.indexOf(done); if (i >= 0) g.waiters.splice(i, 1); ok(); };
    const t = setTimeout(done, ms);
    g.waiters.push(done);
  });
}

async function play(res, my) {
  const g = G;
  const base = res.state;
  for (const f of res.frames) {
    if (g !== G || g.cancel || my !== g.stepNo) return;
    setDisp({ ...base, phase: 'wait', dec: null, end: null, gend: null, view: f.view });
    if (f.wait && res.ma > 0) await sleep(res.ma * 1000);
  }
  if (g !== G || g.cancel || my !== g.stepNo) return;
  setDisp(base);
  if (base.phase === 'decide' && base.dec) call('shown', { did: base.dec.id, t: Date.now() / 1000 }).catch(() => {});
}

async function runStep() {
  const g = G;
  const my = ++g.stepNo;
  let res;
  try {
    res = await call('step');
  } catch (e) {
    if (g === G) setDisp({ ...g.disp, phase: 'error', note: '止まりました（' + e.message + '）' });
    return;
  }
  if (g === G) await play(res, my);
}

const jres = (code, obj) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

// 対局の画面（iframe）の fetch の行き先（サーバーの Handler.do_GET・do_POST と同じ返事）
window.__shidouFetch = async (url, opts) => {
  const g = G;
  if (!g) return jres(409, { ok: false, error: '対局が無い' });
  const u = new URL(url, 'https://shidou.invalid/');
  const method = String(opts.method || 'GET').toUpperCase();
  if (method === 'GET' && u.pathname === '/api/state') {
    const since = parseInt(u.searchParams.get('v') ?? '-1', 10);
    await waitChange(g, Number.isNaN(since) ? -1 : since, 20000);
    return jres(200, g.disp);
  }
  if (method === 'POST') {
    const raw = typeof opts.body === 'string' ? opts.body : '';
    if (raw.length > 100000) return jres(413, { ok: false, error: '大きすぎる' });
    let body;
    try { body = JSON.parse(raw || '{}'); } catch (e) { return jres(400, { ok: false, error: 'JSON でない' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return jres(400, { ok: false, error: 'JSON の形が違う' });
    let r;
    try {
      r = await call('api', { path: u.pathname, body, t: Date.now() / 1000 });
    } catch (e) {
      return jres(500, { ok: false, error: '受けられなかった（' + e.message + '）' });
    }
    if (g === G && r.code === 200) {
      if (u.pathname === '/api/stop') {
        g.cancel = true;
        setDisp(r.state);
      } else {
        setDisp(r.state);
        if (u.pathname === '/api/next' || u.pathname === '/api/continue') runStep();
      }
    }
    return jres(r.code, r.code === 200 ? { ok: true } : { ok: false, error: r.msg });
  }
  return jres(404, { ok: false, error: 'ない' });
};

// 牌譜（/haifu）と「はじめの画面へ」（/_lobby/）
window.__shidouLink = (href) => {
  if (href === '/_lobby/') { backToStart(); return; }
  const u = new URL(href, 'https://shidou.invalid/');
  const q = { gid: u.searchParams.get('gid'), k: u.searchParams.get('k'), me: u.searchParams.get('me') };
  const w = window.open('', '_blank');
  if (w) { try { w.document.title = '牌譜'; w.document.body.textContent = '牌譜を作っています…'; } catch (e) { /* 開いた窓に書けない */ } }
  call('haifu', { q }).then((html) => {
    if (w && !w.closed) {
      w.location.replace(URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' })));
    } else {
      $('overframe').srcdoc = html;
      $('over').className = 'on';
    }
  }, (e) => { if (w) w.close(); alert('牌譜を作れない：' + e.message); });
};
$('overclose').onclick = () => { $('over').className = ''; $('overframe').srcdoc = ''; };

// 対局の画面に足す物（fetch とリンクの行き先だけ。画面の動きは替えない）
const SHIM = '<script>'
  + 'window.fetch=(u,o)=>parent.__shidouFetch(String(u),o||{});'
  + 'document.addEventListener("click",e=>{const a=e.target.closest&&e.target.closest("a[href]");if(!a)return;'
  + 'const h=a.getAttribute("href")||"";if(h==="/_lobby/"||h.startsWith("/haifu")){e.preventDefault();e.stopPropagation();parent.__shidouLink(h)}},true);'
  + '<\/script>';

function backToStart() {
  if (G && !G.over && !confirm('対局を止めずに、はじめの画面へ戻りますか？（打っている半荘はそこで終わります）')) return;
  if (G) { G.cancel = true; for (const f of G.waiters.splice(0)) f(); }
  G = null;
  $('game').srcdoc = '';
  document.body.classList.remove('playing');
  $('start').disabled = false;
  msg('');
}

window.addEventListener('beforeunload', (e) => {
  if (G && !G.over) { e.preventDefault(); e.returnValue = ''; }
});

// ---------------------------------------------------------------- 始める・書き出す
$('start').onclick = async () => {
  const name = $('name').value.trim();
  if (!name) { msg('名前を書いて下さい', true); $('name').focus(); return; }
  $('start').disabled = true;
  msg(booted ? '始めています…' : (progressText ? progressText + '…' : '読み込んでいます…'));
  try {
    const b = await boot;
    msg('始めています…');
    const r = await call('new', {
      cfg: { name, person: person() },
      buildInfo: { commit: b.commit, made: b.made, dirty: b.dirty, pyodide: b.pyodide, ua: navigator.userAgent },
    });
    store(NAME_KEY, name);
    const page = r.page;
    if (page.split('<head>').length !== 2) throw new Error('画面の HTML に <head> が1つでない');
    G = { hv: 0, disp: null, waiters: [], stepNo: 0, cancel: false, over: false };
    play(r.out, G.stepNo);           // 最初の様子（frames が無ければ、ここで disp が入る）
    if (!G.disp) setDisp(r.out.state);
    $('game').srcdoc = page.replace('<head>', '<head>' + SHIM);
    document.body.classList.add('playing');
    msg('');
  } catch (e) {
    msg(bootError || ('始められませんでした：' + e.message), true);
    $('start').disabled = false;
  }
};

$('export').onclick = async () => {
  $('export').disabled = true;
  emsg('書き出しています…');
  try {
    await boot;
    const r = await call('export');
    if (!r.n) { emsg('まだ記録がありません'); return; }
    const a = document.createElement('a');
    const d = new Date();
    const p2 = (x) => String(x).padStart(2, '0');
    a.download = `zanleague-shidou-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.zip`;
    a.href = URL.createObjectURL(new Blob([r.bytes], { type: 'application/zip' }));
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    emsg(`${r.n} 個のファイルを書き出しました`);
  } catch (e) {
    emsg('書き出せませんでした：' + e.message, true);
  } finally {
    $('export').disabled = false;
  }
};
