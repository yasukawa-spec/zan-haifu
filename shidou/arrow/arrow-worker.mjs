// arrow.mjs を module の Worker の中で動かす（1判断に 0.2 秒以上かかるので、ページを止めないため）。
//
// ページの側：
//   const worker = new Worker(new URL('./arrow-worker.mjs', import.meta.url), { type: 'module' });
//   worker.postMessage({ id: 1, type: 'init', opts: {} });                         // opts は initArrow と同じ（fetch は渡せない）
//   worker.postMessage({ id: 2, type: 'decide', request: line, role: 'seat' });    // role は 'seat' か 'teacher'
//   worker.onmessage = ({ data }) => { … };
//
// 返事：{ id, ok: true, result } か { id, ok: false, error: { name, message } }。
//   init の result は initArrow の返り値、decide の result は arrowDecide の返り値（JSON の文字列）。
// 受けた順に1つずつ処理する（init の後に続けて decide を送ってよい）。
// Arrow が答えられない要求は ok: false で返し、Worker はそのまま次の要求を受ける（答えは要求だけで決まり、前の要求を覚えない）。

import { initArrow, arrowDecide } from './arrow.mjs';

let queue = Promise.resolve();

self.addEventListener('message', (event) => {
  const message = event.data ?? {};
  queue = queue.then(() => handle(message));
});

async function handle(message) {
  const { id, type } = message;
  try {
    let result;
    if (type === 'init') result = await initArrow(message.opts ?? {});
    else if (type === 'decide') result = arrowDecide(message.request, message.role);
    else throw new Error(`知らない種類の頼みです：${JSON.stringify(type)}（init か decide）`);
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: { name: error?.name ?? 'Error', message: String(error?.message ?? error) },
    });
  }
}
