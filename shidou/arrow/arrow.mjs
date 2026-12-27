// いとさんの AI（Arrow）を、閲覧ソフト（ページ・module の Worker）と Node で動かす入り口。
//
// build.mjs が作る束（build/dist/）の中で使う。同じ置き場に次がある前提：
//   arrow-core.mjs      TeaVM が Arrow の Java（GPL-3.0）から作った JS
//   arrow-manifest.mjs  模型の3つのファイルの道・バイト数・SHA-256（build.mjs が配布物の SHA256SUMS.txt と照らして書く）
//   model/              weights.bin・model.json・arrow-policy.txt（Arrow の配布物のまま）
//
// 使い方：
//   import { initArrow, arrowDecide } from './arrow.mjs';
//   await initArrow();                              // 模型を読む（1回だけ。2回目からは同じ Promise を返す）
//   const line = arrowDecide(requestLine, 'seat');  // arrow.cmd --no-open-reach が返す1行と同じ JSON の文字列
//   const line2 = arrowDecide(requestLine, 'teacher'); // score.cmd（TaisenScore）が返す1行と同じ JSON の文字列
//
// 1判断は同期で、Node（このパソコン）で 0.2〜0.3 秒かかる。ページの中で呼ぶとその間ページが止まるので、
// ページからは arrow-worker.mjs（module の Worker）を通して呼ぶ。
//
// 答えは要求だけで決まる（芯は要求ごとに席を作り直し、前の要求を覚えない）。
// 本物（arrow.cmd・score.cmd）が {"type":"error"} を返す要求では、ArrowError を投げる。
//
// この束は Arrow の GPL-3.0 の Java を書き換えて JS にした物なので、GPL-3.0 で配る（LICENSE・NOTICE.txt・README.md）。

import * as core from './arrow-core.mjs';
import { ARROW, MODEL_FILES } from './arrow-manifest.mjs';

/** Arrow が答えられない時・模型を読めない時に投げる。元の誤り（TeaVM が Java の例外から作った Error）は cause に入る。 */
export class ArrowError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'ArrowError';
  }
}

const ROLES = new Set(['seat', 'teacher']);
const KEYS = Object.keys(MODEL_FILES);

let loading = null;
let loaded = null;

/**
 * 模型を読む。読み終わるまで arrowDecide は使えない。
 *
 * @param {object} [opts]
 * @param {string|URL} [opts.base] model/ がある置き場。既定は arrow.mjs と同じ置き場。道は arrow.mjs の置き場から見る。
 * @param {{weights: BufferSource, modelJson: BufferSource, policy: BufferSource}} [opts.model]
 *   模型の3つのファイルのバイトをじかに渡す時（読みに行かない）。3つとも要る。
 * @param {typeof fetch} [opts.fetch] 読みに行く時に使う fetch（既定は globalThis.fetch。file: の道は Node の fs で読む）。
 * @returns {Promise<{version: string, policy: string, bytes: number, verified: 'sha256'|'size', ms: number}>}
 *   verified：SHA-256 まで照らしたか（crypto.subtle が無い所＝https でも localhost でもないページでは、バイト数だけを照らす）。
 */
export function initArrow(opts = {}) {
  if (!loading) {
    loading = load(opts).catch((error) => {
      loading = null; // 読めなかった時は、もう一度呼べるようにする
      throw error;
    });
  }
  return loading;
}

/**
 * 1つの要求に答える（同期）。
 *
 * @param {string|object} request 卓が arrow.cmd・score.cmd の標準入力に書く1行（JSON の文字列）。物を渡した時は JSON.stringify する。
 * @param {'seat'|'teacher'} role seat：arrow.cmd --no-open-reach と同じ手。teacher：score.cmd と同じ手と候補ごとの点。
 * @returns {string} 本物が標準出力に書く1行と同じ JSON の文字列
 *   seat：{"type":"response","game_id":…,"request_id":…,"choice":…}
 *   teacher：上に "scores" を足した物。scores は候補（candidates）と同じ長さの配列で、点の無い候補は null。
 *   点を付ける場面でない時（和了・華を抜く前の見送りなど）は "scores":null。
 */
export function arrowDecide(request, role) {
  if (!loaded) throw new ArrowError('Arrow はまだ模型を読んでいません。await initArrow() の後に呼んでください。');
  if (!ROLES.has(role)) throw new ArrowError(`role は "seat" か "teacher"（受けた値：${JSON.stringify(role)}）`);
  const line = typeof request === 'string' ? request : JSON.stringify(request);
  if (typeof line !== 'string') throw new ArrowError('要求が JSON の文字列でも物でもありません。');
  try {
    return core.decide(line, role);
  } catch (error) {
    throw new ArrowError(`Arrow が答えられません（${role}）：${messageOf(error)}`, { cause: error });
  }
}

/** arrowDecide の別名（頼み主の呼び名）。 */
export const arrowCall = arrowDecide;

/** 模型を読み終えていれば true。 */
export function arrowReady() {
  return loaded !== null && core.ready();
}

/** 束の版（arrow-manifest.mjs の ARROW）。 */
export const ARROW_INFO = ARROW;

async function load(opts) {
  const started = performance.now();
  const base = new URL(opts.base ?? '.', import.meta.url);
  const given = opts.model;
  if (given != null && KEYS.some((key) => given[key] == null)) {
    throw new ArrowError(`opts.model には ${KEYS.join('・')} の3つが要ります。`);
  }
  const bytes = {};
  for (const key of KEYS) {
    const file = MODEL_FILES[key];
    const data = given != null ? given[key] : await read(urlOf(file, base), opts.fetch);
    bytes[key] = int8(data, file.path);
  }
  const verified = await verify(bytes);
  try {
    core.init(bytes.weights, bytes.modelJson, bytes.policy);
  } catch (error) {
    throw new ArrowError(`Arrow の模型を読めません：${messageOf(error)}`, { cause: error });
  }
  if (!core.ready()) throw new ArrowError('Arrow の模型を読んだのに、使える形になっていません。');
  let total = 0;
  for (const key of KEYS) total += bytes[key].byteLength;
  loaded = {
    version: ARROW.version,
    policy: ARROW.policy,
    bytes: total,
    verified,
    ms: Math.round(performance.now() - started),
  };
  return loaded;
}

/** 読みに行く道。file: でない時は、中身が替わった時に古い写し（閲覧ソフトのキャッシュ）を使わないよう、SHA-256 の頭を付ける。 */
function urlOf(file, base) {
  const url = new URL(file.path, base);
  if (url.protocol !== 'file:') url.searchParams.set('sha256', file.sha256.slice(0, 16));
  return url;
}

async function read(url, fetchImpl) {
  if (url.protocol === 'file:') {
    // Node だけが通る道（閲覧ソフトは file: の道を fetch で読めない）
    const { readFile } = await import('node:fs/promises');
    return readFile(url);
  }
  const doFetch = fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') throw new ArrowError(`${url.href} を読む fetch がありません。`);
  let response;
  try {
    response = await doFetch(url);
  } catch (error) {
    throw new ArrowError(`${url.href} を読めません：${messageOf(error)}`, { cause: error });
  }
  if (!response.ok) throw new ArrowError(`${url.href} を読めません（HTTP ${response.status}）。`);
  return response.arrayBuffer();
}

/** ArrayBuffer・型付きの配列・Node の Buffer を、写さずに Int8Array として見る。 */
function int8(data, name) {
  if (data instanceof ArrayBuffer) return new Int8Array(data);
  if (ArrayBuffer.isView(data)) return new Int8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new ArrowError(`${name} のバイトが ArrayBuffer でも型付きの配列でもありません。`);
}

/** 配布物と同じファイルかを照らす。バイト数はいつも、SHA-256 は crypto.subtle がある所で照らす。 */
async function verify(bytes) {
  for (const key of KEYS) {
    const file = MODEL_FILES[key];
    if (bytes[key].byteLength !== file.bytes) {
      throw new ArrowError(`${file.path} が配布物と違います（${bytes[key].byteLength} バイト、配布物は ${file.bytes} バイト）。`);
    }
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return 'size';
  for (const key of KEYS) {
    const file = MODEL_FILES[key];
    const digest = new Uint8Array(await subtle.digest('SHA-256', bytes[key]));
    let hex = '';
    for (const byte of digest) hex += byte.toString(16).padStart(2, '0');
    if (hex !== file.sha256) {
      throw new ArrowError(`${file.path} が配布物と違います（SHA-256 ${hex}、配布物は ${file.sha256}）。`);
    }
  }
  return 'sha256';
}

function messageOf(error) {
  if (error && typeof error.message === 'string' && error.message !== '') return error.message;
  return String(error);
}
