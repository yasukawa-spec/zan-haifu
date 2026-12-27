/**
 * ザンリーグ チップ精算
 *
 * この団体の成績は素点ではなくチップ（第37条）。
 * チップは素点そのものではなく「万点台の段」で決まるため、目的関数が階段になる。
 * 49,000点と50,000点は1,000点差だが、2着ならチップ2枚の差になる。
 */

import {
  CHIP_TIERS, chipTierIndex, TOTAL_POINTS, PLAYERS,
} from './rules.mjs';

/**
 * 半荘終了時の順位とチップを確定する。
 *
 * 第38条 同一得点は起親から順に上位。席0を起親とする。
 * 第36条ハ 素点合計が150,000点を超える場合、順位決定後にトップから超過分を差し引く。
 * 第36条ロ 150,000点に満たない場合はそのまま有効。
 *
 * @param {number[]} points 席順の素点
 * @returns {{rows:Array, total:number, excess:number, chipSum:number}}
 */
export function settleChips(points) {
  if (points.length !== PLAYERS) {
    throw new RangeError(`素点は${PLAYERS}人分必要: ${points.length}`);
  }

  const total = points.reduce((a, b) => a + b, 0);
  const excess = total > TOTAL_POINTS ? total - TOTAL_POINTS : 0;

  // 同点は席番号の小さい方（起親に近い方）を上位に
  const order = points
    .map((p, seat) => ({ seat, points: p }))
    .sort((a, b) => (b.points - a.points) || (a.seat - b.seat));

  const rows = order.map((o, i) => {
    const adjusted = o.points - (i === 0 ? excess : 0);
    const tierIndex = chipTierIndex(adjusted);
    return {
      seat: o.seat,
      rank: i + 1,
      points: o.points,
      adjusted,
      tierIndex,
      tier: CHIP_TIERS[tierIndex].label,
      chips: 0,
    };
  });

  const t2 = CHIP_TIERS[rows[1].tierIndex].rank2;
  const t3 = CHIP_TIERS[rows[2].tierIndex].rank3;

  if (t3 === null) {
    // 素点合計150,000点では起こらない（3着が6万点以上）。異常入力の合図。
    throw new RangeError(
      `3着が${rows[2].adjusted}点。チップ換算表に該当する段がない（3着は5万点台が上限）`
    );
  }

  rows[1].chips = t2;
  rows[2].chips = t3;
  rows[0].chips = -(t2 + t3);   // 1着は2着と3着の支払い合計を受け取る

  return {
    rows,
    total,
    excess,
    chipSum: rows.reduce((a, r) => a + r.chips, 0),   // 0 になる（ゼロサム）
  };
}

/**
 * 段の境目までの距離。配信で出す「あと何点でチップ2枚」の元になる。
 *
 * @param {{rows:Array}} settlement settleChips の戻り
 * @returns {Array} rows と同じ順（1着→3着）
 */
export function chipSensitivity(settlement) {
  const { rows } = settlement;
  return rows.map((row, i) => {
    const key = row.rank === 2 ? 'rank2' : row.rank === 3 ? 'rank3' : null;
    const tier = CHIP_TIERS[row.tierIndex];

    let toTierUp = null;
    let toTierDown = null;

    if (key) {
      const up = CHIP_TIERS[row.tierIndex - 1];
      if (up && up[key] !== null) {
        toTierUp = {
          points: up.min - row.adjusted,
          tier: up.label,
          chipGain: up[key] - tier[key],
        };
      }
      const down = CHIP_TIERS[row.tierIndex + 1];
      if (down) {
        toTierDown = {
          points: row.adjusted - tier.min + 1,
          tier: down.label,
          chipLoss: tier[key] - down[key],
        };
      }
    }

    // 直上の相手を抜くまでの点差（着順が動けばチップは大きく動く）
    const above = i > 0 ? rows[i - 1] : null;
    const toPassAbove = above
      ? { seat: above.seat, points: above.adjusted - row.adjusted + 1 }
      : null;

    return { seat: row.seat, rank: row.rank, toTierUp, toTierDown, toPassAbove };
  });
}
