/**
 * ザンリーグ 点数計算
 *
 * 座席を持たない純粋な金額計算だけを置く。誰が誰に払うかは hanchan.mjs が組む。
 * ツモ損なしなので、ロンの点数とツモの支払い合計は原則一致する。
 * ただし低い手は切り上げの結果ツモの方が高くなる段がある（子1翻・親2翻）。
 */

import {
  scoreRow, HONBA_RON, HONBA_TSUMO_EACH,
  NOTEN_PENALTY_TOTAL, PLAYERS,
} from './rules.mjs';

/**
 * ロンの受取と支払い。
 * @returns {{win:number, fromLoser:number, base:number, honbaBonus:number}}
 */
export function ronPoints({ han, isDealer, honba = 0 }) {
  const base = scoreRow(han, isDealer).ron;
  const honbaBonus = HONBA_RON * honba;
  const total = base + honbaBonus;
  return { win: total, fromLoser: total, base, honbaBonus };
}

/**
 * ツモの受取と支払い。
 * 親: 子2人が each ずつ払う。
 * 子: 子1人が fromKo、親が fromOya を払う。
 * @returns {{win:number, each?:number, fromKo?:number, fromOya?:number, base:number, honbaBonus:number}}
 */
export function tsumoPoints({ han, isDealer, honba = 0 }) {
  const row = scoreRow(han, isDealer);
  const honbaEach = HONBA_TSUMO_EACH * honba;

  if (isDealer) {
    const each = row.tsumo + honbaEach;
    return {
      win: each * (PLAYERS - 1),
      each,
      base: row.tsumo * (PLAYERS - 1),
      honbaBonus: honbaEach * (PLAYERS - 1),
    };
  }

  const [ko, oya] = row.tsumo;
  const fromKo = ko + honbaEach;
  const fromOya = oya + honbaEach;
  return {
    win: fromKo + fromOya,
    fromKo,
    fromOya,
    base: ko + oya,
    honbaBonus: honbaEach * (PLAYERS - 1),
  };
}

/**
 * 第17条ホ ノーテン罰符。場に2,000点。
 * テンパイ1人 → ノーテン2人が1000ずつ払う
 * テンパイ2人 → ノーテン1人が2000払い、テンパイ2人が1000ずつ受け取る
 * 全員テンパイ／全員ノーテン → 移動なし
 *
 * 純カラも聴牌扱い（公式ルールページ。安川さん確認済 2026-09-07）。
 * 競技規定 第17条ロは逆のことを書いているが、ルールページを採る。
 *
 * @param {boolean[]} tenpai 席順のテンパイ宣言
 * @returns {number[]} 席順の増減
 */
export function notenPenalty(tenpai) {
  if (tenpai.length !== PLAYERS) {
    throw new RangeError(`テンパイ宣言は${PLAYERS}人分必要: ${tenpai.length}`);
  }
  const deltas = new Array(PLAYERS).fill(0);
  const n = tenpai.filter(Boolean).length;
  if (n === 0 || n === PLAYERS) return deltas;

  const noten = PLAYERS - n;
  const perTenpai = NOTEN_PENALTY_TOTAL / n;
  const perNoten = NOTEN_PENALTY_TOTAL / noten;
  tenpai.forEach((t, i) => { deltas[i] = t ? perTenpai : -perNoten; });
  return deltas;
}
