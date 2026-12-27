// 閲覧ソフトの指導対局：Python（Pyodide）・卓の決まり（bridge_web.mjs）・Arrow を動かす Worker（12/27）。
// 画面（host.js）とは {id, op, …} → {id, ok, result | error} でやり取りする。読み込みの途中は {progress} を送る。
//
// op
//   new    {cfg}            対局を作り、最初の判断か局の終わりまで進める → {page, out: {state, frames, ma}}
//   api    {path, body, t}  サーバーの POST /api/… と同じ（受けるだけ）→ {code, msg, state}
//   step   {}               受けた答え・「次へ」の後、人の答えが要る所まで進める → {state, frames, ma}
//   shown  {did, t}         画面が判断を見せた時刻（考えた時間の始め）
//   haifu  {q}              牌譜の HTML（サーバーの GET /haifu と同じ）
//   export {}               記録の置き場（/rec の下の全部）の zip → {bytes, n}
import { loadPyodide } from './pyodide/pyodide.mjs';
import { bootPython, makeHost } from './core.mjs';
import * as bridge from './zl/sim/bridge_web.mjs';
import * as rules from './zl/rules.mjs';

const REC = '/rec';
let py = null;
let W = null;
let host = null;
let arrowCall = null;
let persist = false;           // /rec を IndexedDB に残せる時 true
let ready = null;

const progress = (text) => postMessage({ progress: text });

async function boot() {
  const base = new URL('./', import.meta.url);
  progress('置き場の中身を読んでいます');
  const build = await (await fetch(new URL('build.json', base), { cache: 'no-cache' })).json();
  progress('Python を読み込んでいます');
  py = await loadPyodide({ indexURL: new URL('pyodide/', base).href, stdout: (s) => console.log(s), stderr: (s) => console.warn(s) });
  const zip = new Uint8Array(await (await fetch(new URL('py.zip', base))).arrayBuffer());
  W = await bootPython(py, zip, progress);
  // 記録の置き場：IndexedDB に残す（使えない閲覧ソフト・内緒の窓では、この窓を閉じるまでだけ残る）
  py.FS.mkdirTree(REC);
  try {
    py.FS.mount(py.FS.filesystems.IDBFS, {}, REC);
    await syncfs(true);
    persist = true;
  } catch (e) {
    console.warn('記録を IndexedDB に残せない：', e);
  }
  if (build.arrow) {
    progress('Arrow を読み込んでいます');
    const A = await import(new URL('arrow/arrow.mjs', base).href);
    await A.initArrow({ base: new URL('arrow/', base).href, ...(build.arrow.opts || {}) });
    arrowCall = (line, role) => A.arrowDecide(line, role);
  } else {
    arrowCall = () => { throw new Error('この置き場には Arrow が入っていない'); };
  }
  progress('');
  return { pyodide: build.pyodide, commit: build.commit, made: build.made, dirty: build.dirty, arrow: !!build.arrow, persist };
}

function syncfs(populate) {
  return new Promise((ok, ng) => py.FS.syncfs(populate, (e) => (e ? ng(e) : ok())));
}

let saving = Promise.resolve();
function save() {
  if (!persist) return saving;
  saving = saving.then(() => syncfs(false)).catch((e) => console.warn('記録を IndexedDB に書けない：', e));
  return saving;
}

const J = (s) => JSON.parse(s);

const OPS = {
  async new({ cfg, buildInfo }) {
    if (host) { try { host.destroy(); } catch (e) { console.warn('前の対局の口を閉じられない：', e); } host = null; }
    const c = { ...cfg, root: REC, build: buildInfo };
    host = makeHost(py, W, c, { bridge, arrowCall, rules });
    const page = host.page();
    const out = J(host.start());
    await save();
    return { page, out };
  },
  async api({ path, body, t }) {
    const r = J(host.api(path, JSON.stringify(body ?? {}), t));
    if (path === '/api/stop') await save();
    return r;
  },
  async step() {
    const r = J(host.step());
    await save();
    return r;
  },
  async shown({ did, t }) { return host.shown(did, t); },
  async haifu({ q }) { return host.haifu(JSON.stringify(q || {})); },
  async export() {
    const p = '/tmp/zanleague-shidou.zip';
    const n = W.export_zip_to(REC, p);
    const bytes = py.FS.readFile(p);
    py.FS.unlink(p);
    return { bytes, n };
  },
  async info() { return host ? J(host.info()) : null; },
};

// 頼みは1つずつ順に（Python は1本の糸。卓を進めている間に来た頼みは、その後で受ける）
let chain = Promise.resolve();
onmessage = (ev) => {
  const { id, op, ...arg } = ev.data || {};
  chain = chain.then(async () => {
    try {
      if (op === 'boot') {
        ready = ready || boot();
        postMessage({ id, ok: true, result: await ready });
        return;
      }
      await ready;
      if (!OPS[op]) throw new Error(`知らない頼み：${op}`);
      if (!['new', 'export'].includes(op) && !host) throw new Error('対局が始まっていない');
      const result = await OPS[op](arg);
      const transfer = result && result.bytes instanceof Uint8Array ? [result.bytes.buffer] : [];
      postMessage({ id, ok: true, result }, transfer);
    } catch (e) {
      postMessage({ id, ok: false, error: String((e && e.message) || e) });
    }
  });
};
