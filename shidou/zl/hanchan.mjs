/**
 * ザンリーグ 半荘の進行
 *
 * 牌は扱わない。局の結果（誰が何翻でどう和了ったか／流局のテンパイ）を受け取り、
 * 点棒・積み場・供託・親・祝儀・終了判定を規定どおりに動かす。
 *
 * 牌譜の再生、記録係の入力、モンテカルロの1局分は、すべてここを共通で使う。
 */

import {
  START_POINTS, PLAYERS, ROUND_NAMES, HANDS_PER_ROUND,
  ALLOW_WEST_ROUND, RIICHI_STICK, TIPS, YAKUMAN_HAN, RULE_ID,
} from './rules.mjs';
import { ronPoints, tsumoPoints, notenPenalty } from './score.mjs';
import { settleChips } from './chip.mjs';

const seatsOf = () => Array.from({ length: PLAYERS }, (_, i) => i);

/** 席0が起親。親は反時計回り（第14条）＝席番号の昇順に移動する。 */
export function createHanchan({ names = ['東家', '南家', '西家'] } = {}) {
  return {
    ruleId: RULE_ID,
    names: names.slice(0, PLAYERS),
    points: new Array(PLAYERS).fill(START_POINTS),
    tips: new Array(PLAYERS).fill(0),      // 祝儀の累積（枚）
    chombo: new Array(PLAYERS).fill(0),    // チョンボ回数
    round: 0,        // 0=東, 1=南
    hand: 1,         // 1..3
    honba: 0,
    riichiSticks: 0,
    dealer: 0,
    riichi: new Array(PLAYERS).fill(false),
    finished: false,
    finishReason: null,
    log: [],
  };
}

export function handLabel(state) {
  return `${ROUND_NAMES[state.round]}${state.hand}局${state.honba ? ` ${state.honba}本場` : ''}`;
}

export function isLastHand(state) {
  return state.round === ROUND_NAMES.length - 1 && state.hand === HANDS_PER_ROUND;
}

/** 第31条 リーチ宣言。供託1000点。 */
export function declareRiichi(state, seat) {
  assertLive(state);
  if (state.riichi[seat]) throw new Error(`${state.names[seat]}は既にリーチ済み`);
  state.riichi[seat] = true;
  state.points[seat] -= RIICHI_STICK;
  state.riichiSticks += 1;
  return state;
}

/**
 * ツモ和了。
 * @param {object} state
 * @param {{winner:number, han:number, tips?:object}} r
 */
export function applyTsumo(state, { winner, han, tips = {} }) {
  assertLive(state);
  const isDealer = winner === state.dealer;
  const p = tsumoPoints({ han, isDealer, honba: state.honba });
  const before = state.points.slice();

  for (const s of seatsOf()) {
    if (s === winner) continue;
    const pay = isDealer ? p.each : (s === state.dealer ? p.fromOya : p.fromKo);
    state.points[s] -= pay;
    state.points[winner] += pay;
  }
  takeRiichiSticks(state, winner);
  moveTips(state, { winner, loser: null, han, tips });

  return closeHand(state, {
    type: 'tsumo', winner, han, before,
    renchan: winner === state.dealer,
    clearHonba: winner !== state.dealer,
  });
}

/**
 * ロン和了。
 * @param {{winner:number, loser:number, han:number, tips?:object}} r
 */
export function applyRon(state, { winner, loser, han, tips = {} }) {
  assertLive(state);
  const isDealer = winner === state.dealer;
  const p = ronPoints({ han, isDealer, honba: state.honba });
  const before = state.points.slice();

  state.points[loser] -= p.fromLoser;
  state.points[winner] += p.fromLoser;
  takeRiichiSticks(state, winner);
  moveTips(state, { winner, loser, han, tips });

  return closeHand(state, {
    type: 'ron', winner, loser, han, before,
    renchan: winner === state.dealer,
    clearHonba: winner !== state.dealer,
  });
}

/**
 * ダブロン（第32条ハ アガリ者は一局に最大2人）。
 * 供託・積み棒・親権は上家取り（公式ルールページ）。
 * wins は上家順に並べて渡す。先頭が上家取りの権利を持つ。
 * 親権も先頭の人だけ：先頭が親なら連荘、そうでなければ（もう1人が親でも）親が流れて本場は0
 * （対戦相手の開発者の Match.java に合わせる。2026-12-25 安川さん「向こうの言っているルールに合わせろ」）。
 *
 * @param {{loser:number, wins:Array<{winner:number, han:number, tips?:object}>}} r
 */
export function applyDoubleRon(state, { loser, wins }) {
  assertLive(state);
  if (wins.length !== 2) throw new RangeError('ダブロンは和了者2人で渡す');
  const before = state.points.slice();
  const head = wins[0].winner;   // 上家取り

  wins.forEach((w, i) => {
    const isDealer = w.winner === state.dealer;
    // 積み棒は上家取りの1人だけに加算する
    const p = ronPoints({ han: w.han, isDealer, honba: i === 0 ? state.honba : 0 });
    state.points[loser] -= p.fromLoser;
    state.points[w.winner] += p.fromLoser;
    moveTips(state, { winner: w.winner, loser, han: w.han, tips: w.tips ?? {} });
  });
  takeRiichiSticks(state, head);

  const headIsDealer = head === state.dealer;
  return closeHand(state, {
    type: 'doubleRon', winners: wins.map((w) => w.winner), loser, before,
    renchan: headIsDealer,
    clearHonba: !headIsDealer,
  });
}

/**
 * 流し役満（2026-12-25 対戦相手の開発者の決まり。安川さん「正しいルールで」）。
 * 荒牌の時に成立した人ごとに、役満のツモとして精算する（ノーテン罰符なし）。
 * 2人なら、成立した人どうしの支払いも含めて、それぞれのツモを足す。本場はそれぞれのツモに付く。
 * 供託は親からツモ順で最初の成立者へ。親が成立者なら連荘、そうでなければ親が流れて本場は0。
 * @param {{wins:Array<{winner:number, tips?:object}>}} r 親からツモ順に並べて渡す
 */
export function applyNagashi(state, { wins }) {
  assertLive(state);
  if (!wins.length || wins.length > PLAYERS) throw new RangeError('流し役満は成立者1〜3人で渡す');
  const before = state.points.slice();
  for (const w of wins) {
    const isDealer = w.winner === state.dealer;
    const p = tsumoPoints({ han: 13, isDealer, honba: state.honba });
    for (const s of seatsOf()) {
      if (s === w.winner) continue;
      const pay = isDealer ? p.each : (s === state.dealer ? p.fromOya : p.fromKo);
      state.points[s] -= pay;
      state.points[w.winner] += pay;
    }
    moveTips(state, { winner: w.winner, loser: null, han: 13, tips: w.tips ?? { yakuman: true } });
  }
  takeRiichiSticks(state, wins[0].winner);
  const dealerWon = wins.some((w) => w.winner === state.dealer);
  return closeHand(state, {
    type: 'nagashi', winners: wins.map((w) => w.winner), before,
    renchan: dealerWon,
    clearHonba: !dealerWon,
  });
}

/**
 * 流局（第16条 平局）。途中流局なし。
 * @param {{tenpai:boolean[]}} r 純カラも聴牌扱い
 */
export function applyDraw(state, { tenpai }) {
  assertLive(state);
  const before = state.points.slice();
  const deltas = notenPenalty(tenpai);
  deltas.forEach((d, s) => { state.points[s] += d; });

  return closeHand(state, {
    type: 'draw', tenpai: tenpai.slice(), before,
    renchan: !!tenpai[state.dealer],   // 親が聴牌なら連荘
    clearHonba: false,                 // 流局は積み場が増える
  });
}

/**
 * チョンボ（第49条）。その局はノーゲームでやり直し。積み棒は増えない。
 * 点棒は動かず、半荘終了時にチップ10枚を没収する。
 */
export function applyChombo(state, { player }) {
  assertLive(state);
  state.chombo[player] += 1;
  state.log.push({
    hand: handLabel(state), type: 'chombo', player,
    note: 'ノーゲーム。その局をやり直し（積み棒は増えない）',
  });
  state.riichi = new Array(PLAYERS).fill(false);
  return state;
}

/* ============================================================
 * 内部処理
 * ========================================================== */

function assertLive(state) {
  if (state.finished) throw new Error(`半荘は終了している（${state.finishReason}）`);
}

function takeRiichiSticks(state, winner) {
  if (!state.riichiSticks) return;
  state.points[winner] += state.riichiSticks * RIICHI_STICK;
  state.riichiSticks = 0;
}

/**
 * 祝儀の授受。
 * 単発の祝儀（一発・裏ドラ・白ポッチツモ）はロンなら放銃者から、ツモなら他家が各1枚。
 * 役満祝儀はロン10枚（放銃者から）／ツモ5枚オール。華4和了は役満祝儀。数え役満は付かない。
 * 自然役満と華4が同じ和了で重なれば、役満祝儀は2回分（ロン20枚／ツモ10枚オール）。点棒は役満1回分のまま。
 * （ザンリーグ公式に確認済み、と対戦相手の開発者から 2026-12-25。安川さん「直して」2026-12-25）
 * 数え役満と華4が重なった時は、華4の分（1回分）だけ付ける（対戦相手の開発者の Scoring.java に合わせる。
 * 2026-12-25 安川さん「向こうの言っているルールに合わせろ」）。
 * ⚠ 単発祝儀の授受の向きは規定に明記がない。NOTES.md 参照。
 */
function moveTips(state, { winner, loser, han, tips }) {
  const isTsumo = loser === null;
  let unit = 0;   // 1人あたりの枚数（単発分）
  if (tips.ippatsu) unit += TIPS.ippatsu;
  if (tips.ura) unit += TIPS.uraDoraPerTile * tips.ura;
  if (tips.shiroPochiTsumo) unit += TIPS.shiroPochiTsumo;

  // 役満祝儀（数え役満は除く）。自然役満と華4は別々に数え、重なれば2回分。華4は数え役満でも付く。
  let yakumanTimes = 0;
  if (tips.yakuman && !tips.kazoeYakuman) yakumanTimes += 1;
  if (tips.hana4) yakumanTimes += 1;
  const yakumanUnit = yakumanTimes * (isTsumo ? TIPS.yakumanTsumoEach : TIPS.yakumanRon);

  if (isTsumo) {
    const each = unit + yakumanUnit;
    if (!each) return;
    for (const s of seatsOf()) {
      if (s === winner) continue;
      state.tips[s] -= each;
      state.tips[winner] += each;
    }
  } else {
    const total = unit + yakumanUnit;
    if (!total) return;
    state.tips[loser] -= total;
    state.tips[winner] += total;
  }
}

/** 飛び賞（第32条ホ⑥）。飛んだ者から2枚。加点者が2名または不在なら分ける。 */
function awardTobi(state, before) {
  const tobi = seatsOf().filter((s) => state.points[s] <= 0);
  if (!tobi.length) return tobi;

  let gainers = seatsOf().filter(
    (s) => state.points[s] > before[s] && state.points[s] > 0
  );
  // 加点した者がいない場合は、飛んでいない者で分ける
  if (!gainers.length) {
    gainers = seatsOf().filter((s) => state.points[s] > 0);
  }
  if (!gainers.length) return tobi;

  for (const t of tobi) {
    const share = TIPS.tobi / gainers.length;
    state.tips[t] -= TIPS.tobi;
    for (const g of gainers) state.tips[g] += share;
  }
  return tobi;
}

/**
 * 局を閉じる。点棒移動が終わった後に呼ぶ。
 * オーラスのトップ目の親が和了やめ・聴牌やめを選ぶ場合は state._stop が立っている。
 * @param {{renchan:boolean, clearHonba:boolean}} outcome
 */
function closeHand(state, outcome) {
  const opts = { stop: !!state._stop };
  state.log.push({
    hand: handLabel(state),
    dealer: state.dealer,
    ...outcome,
    after: state.points.slice(),
  });
  state.riichi = new Array(PLAYERS).fill(false);

  const tobi = awardTobi(state, outcome.before);

  // 第12条二 局終了時に0点以下 → 半荘終了
  if (tobi.length) {
    return finish(state, `トビ終了（${tobi.map((s) => state.names[s]).join('・')}）`);
  }

  const last = isLastHand(state);
  const dealerIsTop = topSeat(state) === state.dealer;

  if (outcome.renchan) {
    // オーラスのトップ目の親のみ、和了やめ・聴牌やめが任意で可
    if (last && dealerIsTop && opts.stop) {
      return finish(state, '和了やめ／聴牌やめ');
    }
    state.honba += 1;
    return state;
  }

  // 輪荘
  if (last) {
    return finish(state, ALLOW_WEST_ROUND ? '規定局数終了' : '南3局終了（西入なし）');
  }
  state.honba = outcome.clearHonba ? 0 : state.honba + 1;
  state.dealer = (state.dealer + 1) % PLAYERS;
  if (state.hand === HANDS_PER_ROUND) { state.round += 1; state.hand = 1; }
  else { state.hand += 1; }
  return state;
}

function topSeat(state) {
  return seatsOf().reduce(
    (best, s) => (state.points[s] > state.points[best] ? s : best), 0
  );
}

function finish(state, reason) {
  state.finished = true;
  state.finishReason = reason;
  return state;
}

/** オーラスのトップ目の親が和了やめ・聴牌やめを選ぶ場合はこちらを使う。 */
export function applyTsumoAndStop(state, r) {
  return withStop(state, () => applyTsumo(state, r));
}
export function applyRonAndStop(state, r) {
  return withStop(state, () => applyRon(state, r));
}
export function applyDrawAndStop(state, r) {
  return withStop(state, () => applyDraw(state, r));
}
function withStop(state, fn) {
  state._stop = true;
  try { return fn(); } finally { delete state._stop; }
}

/**
 * 半荘の最終精算。順位チップ＋祝儀＋チョンボ没収。
 * @returns {{rows:Array, total:number, excess:number}}
 */
export function finishHanchan(state) {
  const settled = settleChips(state.points);
  const rows = settled.rows.map((r) => {
    const forfeit = state.chombo[r.seat] * TIPS.chomboForfeit;
    return {
      ...r,
      name: state.names[r.seat],
      rankChips: r.chips,
      tipChips: state.tips[r.seat],
      chomboForfeit: -forfeit,
      totalChips: r.chips + state.tips[r.seat] - forfeit,
    };
  });
  return { ...settled, rows, finishReason: state.finishReason };
}
