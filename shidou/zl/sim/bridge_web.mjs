/**
 * シミュレータ（Python）と半荘の進行（hanchan.mjs）をつなぐ。
 *
 * 点棒・積み場・供託・親・祝儀・チップは、成績読み取りと同じ hanchan.mjs だけで計算する。
 * Python 側に点数表・チップ表を書き写さない（rules.mjs を直せばシミュレータも同じに変わる）。
 *
 * 1行1つの JSON を受け、1行1つの JSON を返す。
 *   {"cmd":"new"}
 *   {"cmd":"new","points":[席0,席1,席2],"round":0|1,"hand":1..3}
 *       持ち点（合計15万点）・局を置いて始める。親は hand−1 の席。渡さなければ東1局・全員5万点
 *   {"cmd":"hand","riichi":[席…],"result":{…},"stop":true|false}
 *       result は hanchan.mjs の applyTsumo／applyRon／applyDoubleRon／applyDraw／applyNagashi に渡す形
 *   {"cmd":"finish"}
 *   {"cmd":"whatif","riichi":[席…],"result":{…}}
 *       今の半荘を動かさずに、写しの上でリーチと結果を当て、そこで半荘が終わったとしたときの
 *       席ごとの持ち点・祝儀・チップ（順位のチップ＋それまでの祝儀）を返す。オーラスの条件の計算と先読みに使う
 */
import {
  createHanchan, declareRiichi, applyTsumo, applyRon, applyDoubleRon, applyDraw, applyNagashi,
  finishHanchan, handLabel, isLastHand,
} from '../hanchan.mjs';
import {
  RULE_ID, START_POINTS, TOTAL_POINTS, RIICHI_STICK, ROUND_NAMES, HANDS_PER_ROUND,
} from '../rules.mjs';

let st = null;

const view = () => ({
  label: handLabel(st),
  points: st.points.slice(),
  tips: st.tips.slice(),
  dealer: st.dealer,
  round: st.round,
  hand: st.hand,
  honba: st.honba,
  riichiSticks: st.riichiSticks,
  finished: st.finished,
  finishReason: st.finishReason,
  last: isLastHand(st),
});

function apply(r) {
  if (r.type === 'tsumo') return applyTsumo(st, r);
  if (r.type === 'ron') return applyRon(st, r);
  if (r.type === 'doubleRon') return applyDoubleRon(st, r);
  if (r.type === 'draw') return applyDraw(st, r);
  if (r.type === 'nagashi') return applyNagashi(st, r);
  throw new Error(`知らない結果: ${r.type}`);
}

function handle(m) {
  if (m.cmd === 'new') {
    st = createHanchan();
    // 局面を置いて始める（12/23 とびの打ち比べ）。points・round・hand を渡したときだけ。渡さなければ今までと同じ東1局・全員5万点
    if (m.points !== undefined) {
      const ok = Array.isArray(m.points) && m.points.length === st.points.length
        && m.points.every((v) => Number.isInteger(v) && v > 0)
        && m.points.reduce((a, b) => a + b, 0) === TOTAL_POINTS;
      if (!ok) throw new Error(`持ち点が不正（席の数・1点以上の整数・合計 ${TOTAL_POINTS}）: ${JSON.stringify(m.points)}`);
      st.points = m.points.slice();
    }
    if (m.round !== undefined || m.hand !== undefined) {
      const round = m.round ?? 0;
      const hand = m.hand ?? 1;
      if (!(Number.isInteger(round) && round >= 0 && round < ROUND_NAMES.length
        && Number.isInteger(hand) && hand >= 1 && hand <= HANDS_PER_ROUND)) {
        throw new Error(`局が不正: round=${round} hand=${hand}`);
      }
      st.round = round;
      st.hand = hand;
      st.dealer = hand - 1;          // 席0が起親。親は局ごとに席番号の昇順に移る
    }
    return { rule: RULE_ID, startPoints: START_POINTS, totalPoints: TOTAL_POINTS,
      riichiStick: RIICHI_STICK, state: view() };
  }
  if (m.cmd === 'hand') {
    for (const s of m.riichi) declareRiichi(st, s);
    // オーラスのトップ目の親の和了やめ・聴牌やめ（hanchan.mjs の applyXAndStop と同じ印）
    if (m.stop) st._stop = true;
    try { apply(m.result); } finally { delete st._stop; }
    return { state: view() };
  }
  if (m.cmd === 'whatif') {
    const keep = st;
    st = structuredClone(keep);
    try {
      for (const s of m.riichi) declareRiichi(st, s);
      // stop は 'hand' と同じ印（オーラスのトップ目の親の和了やめ・聴牌やめ）。付けなければ今までと同じ
      if (m.stop) st._stop = true;
      try { apply(m.result); } finally { delete st._stop; }
      const after = view();
      const chips = new Array(st.points.length).fill(0);
      for (const r of finishHanchan(st).rows) chips[r.seat] = r.totalChips;
      // state：この結果を当てた後の半荘の様子（続くなら次の局の親・本場・供託。PRISM の局末の値に使う）
      return { points: st.points.slice(), tips: st.tips.slice(), chips, state: after };
    } finally {
      st = keep;
    }
  }
  if (m.cmd === 'finish') {
    return { final: finishHanchan(st) };
  }
  throw new Error(`知らない命令: ${m.cmd}`);
}

// 閲覧ソフト：上の readline の1行の読み書きの代わりに、1行を受けて1行を返す（build.py が bridge.mjs から作る。ほかは bridge.mjs のまま）
export function call(line) {
  let out;
  try {
    out = { ok: true, ...handle(JSON.parse(line)) };
  } catch (e) {
    out = { ok: false, error: String(e && e.stack || e) };
  }
  return JSON.stringify(out);
}
