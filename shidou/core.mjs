// 閲覧ソフトの指導対局：Worker（worker.mjs）と、Node での試し（check_pyodide.mjs）が共に使う所（12/27）。
//
// - 束（py.zip）を Pyodide の置き場 /app に開き、shidou_web.Host を作る
// - Python が node を呼んでいた所（haifu.py の牌譜の照らし・kiroku.py の点数表）を、同じ命令のまま JS の中で動かす（nodeRun）
//   命令は node -e <命令> <引数…>。require('fs') は Pyodide の置き場を読み書きし、require(<道>) は Pyodide の置き場の
//   CommonJS の部品（haifu_core.js）を読む。import('…/rules.mjs') は先に読み込んだ rules.mjs を、待たずに返す
//   （Python は局の途中で待てないので、then をその場で呼ぶ形にする）
export const APP = '/app';
export const SHIDOU_WEB = '/app/zanleague/shidou-web';

export function makeNodeRun(FS, mods) {
  return function nodeRun(argsJson) {
    const args = JSON.parse(argsJson);
    if (args[0] !== 'node' || args[1] !== '-e' || typeof args[2] !== 'string') {
      return JSON.stringify({ returncode: 2, stdout: '', stderr: `この閲覧ソフトでは動かせない命令：${args.slice(0, 2).join(' ')}` });
    }
    let stdout = '';
    const proc = { argv: ['node', ...args.slice(3)], stdout: { write: (s) => { stdout += String(s); return true; } } };
    const fs = {
      readFileSync: (p) => FS.readFile(String(p), { encoding: 'utf8' }),
      writeFileSync: (p, s) => { FS.writeFile(String(p), String(s)); },
    };
    const cache = new Map();
    const req = (name) => {
      if (name === 'fs') return fs;
      const p = String(name);
      if (!cache.has(p)) {
        const src = FS.readFile(p, { encoding: 'utf8' });
        const module = { exports: {} };
        new Function('module', 'exports', 'require', src).call(undefined, module, module.exports, req);
        cache.set(p, module.exports);
      }
      return cache.get(p);
    };
    const imp = (url) => {
      if (!/\/rules\.mjs$/.test(String(url))) throw new Error(`読み込めない部品：${url}`);
      return { then: (ok) => ok(mods.rules) };
    };
    try {
      const code = args[2].replace(/\bimport\(/g, '__import__(');
      new Function('require', 'process', '__import__', code)(req, proc, imp);
      return JSON.stringify({ returncode: 0, stdout, stderr: '' });
    } catch (e) {
      return JSON.stringify({ returncode: 1, stdout, stderr: String((e && e.stack) || e) });
    }
  };
}

// 束を開き、numpy を読み込み、shidou_web を読み込む。→ shidou_web の部品（PyProxy）
export async function bootPython(pyodide, zipBytes, progress = () => {}) {
  progress('部品を開いています');
  pyodide.FS.mkdirTree(APP);
  pyodide.unpackArchive(zipBytes, 'zip', { extractDir: APP });
  progress('numpy を読み込んでいます');
  const errs = [];
  await pyodide.loadPackage('numpy', { messageCallback: () => {}, errorCallback: (m) => errs.push(String(m)) });
  if (errs.length) throw new Error('numpy を読み込めない：' + errs.join(' / '));
  progress('卓と AI を読み込んでいます');
  pyodide.runPython(`import sys\nif ${JSON.stringify(SHIDOU_WEB)} not in sys.path:\n    sys.path.insert(0, ${JSON.stringify(SHIDOU_WEB)})`);
  return pyodide.pyimport('shidou_web');
}

// 対局の口（shidou_web.Host）を作る。arrowCall(要求, role) → 返事（どちらも JSON の文字列）
export function makeHost(pyodide, W, cfg, { bridge, arrowCall, rules }) {
  const nodeRun = makeNodeRun(pyodide.FS, { rules });
  return W.Host(JSON.stringify(cfg), (line) => bridge.call(line), arrowCall, nodeRun);
}
