# Yazdah Economy Balance Audit — Phase 2

**Scope:** source-level audit plus deterministic 90/180-day stress tests across club progression, staff mixes, facility portfolios, and match activity.  
**Status:** calibration and simulator only. No live economy values, SQL functions, or database rows have been changed.

## Executive findings

1. The previous CI and staging workflows passed for commit `abaab4d0b51d1a4023b31e0537677c4803236205`.
2. The current Worker schedules staff payroll, sponsorship, and training. It does not schedule player payroll, facility upkeep, or training-operation debits.
3. Player wages are stored for the 18-player starting roster at `overall × 24` per week. A 20,000-sample deterministic simulation gives a median starting payroll close to 24,576 coins/week.
4. Sponsorship is currently linear in both club level and reputation, despite level being derived from reputation. The level-100 case therefore grows much faster than the candidate saturating curve.
5. Facility costs and benefits are uneven: training can accelerate player progression substantially, medical recovery has a threshold effect, scouting raises academy potential, and stadium boosts match rewards. There is no recurring facility upkeep.
6. Match prizes are currently 2,500 / 1,250 / 500 coins for win / draw / loss. The neutral mean is 1,416.67 coins per club per competitive match before facility multipliers.
7. Transfers and academy purchases settle buyer debit against seller credit; these are redistribution, not aggregate coin creation. Cash tournament rewards remain an open inventory item and must not be tuned from assumptions.
8. The GPS tracker response/storage mismatch identified in Phase 1 remains a separate correctness issue: the stored effect is 0.20 while the use response reports 0.03.

## Stress-test methodology

The simulator now evaluates **240 combinations**:
- Club levels: 1, 10, 30, 60, 100.
- Staff wage mixes: ordinary (1×), professional (2.5×), legendary (5×) relative to the current 500/week starter staff baseline.
- All four core facilities at levels: 0, 1, 3, 5.
- Competitive matches: 0, 2, 5, 7 per week.

The starting-roster payroll distribution is sampled deterministically 20,000 times from the current roster generation ranges. For advanced clubs, the simulator applies explicit synthetic roster-wage stress factors from 1.00× at level 1 to 2.20× at level 100. These are **not claimed to be live distributions**; the real player mix and weekly wages must be queried before production calibration.

The simulator compares:
- Current cash flow: current sponsorship + expected match prizes − staff wages.
- Candidate cash flow: saturating sponsorship + expected match prizes − candidate player payroll − staff payroll − facility upkeep − training operations − match operations.

The equal win/draw/loss probability assumption is a neutral test input, not a measured match-result distribution. Candidate upkeep is 0.15% of owned facility base value per level per day. Candidate payroll is 45% of the stored weekly player wages, charged daily. Candidate training operations are 4 coins per contracted player per day. Candidate match operations are 400 coins per competitive match.

## Candidate parameters — not approved production values

- Sponsorship: `1500 + 250 × sqrt(level) + 1500 × reputation / (reputation + 3000)`.
- Player payroll: 45% of the stored weekly wages, divided into daily debits.
- Facility upkeep: 0.15% of base price × facility level per day.
- Training operations: 4 coins per contracted player per day.
- Match operations: 400 coins per competitive match.
- Player progression: 0.16 training progress per player/day, awarding one overall point per full progress unit.

The candidate sponsor curve preserves 1,750 coins/day for a level-1 club and grows to approximately 5,150 coins/day at level 100 / 9,900 reputation, before any future commercial-facility adjustment. The current formula reaches 46,300 coins/day at that same level/reputation point.

## Facility stress test

| Facility | Base price | Level-5 cumulative purchase cost |
|---|---:|---:|
| Training ground | 18,000 | 270,000 |
| Medical center | 22,000 | 330,000 |
| Scouting network | 26,000 | 390,000 |
| Stadium | 30,000 | 450,000 |

With all four facilities owned at level 5, the candidate upkeep rule charges **720 coins/day**. The current stadium bonus reaches 30% at level 5 under the audited effect profile. The simulator reports upkeep and stadium multipliers by level so the trade-off is visible.

## Player progression

The current daily training routine grants at least +1 overall point per eligible player per day until potential. Initial potential gaps of 8–21 points can therefore close in roughly 8–21 days before other bonuses. At 0.16 progress/day, the candidate model awards one point about every 6.25 days and fills an 8–21 point gap in about 50–131 days.

This progression change requires a persisted fractional progress field and careful handling of player transfers, training boosts, potential caps, and replayed daily jobs. It is not implemented in production.

## Market and tournament accounting

- Player and academy transfers are modeled as zero-sum between buyer and seller. If transfer fees or taxes exist in a given path, they must be accounted for separately.
- Tournament cash rewards are deliberately not assigned assumed values. Before tuning them, inventory the tournament creation, prize-pool configuration, final standings, reward settlement, and idempotency keys from the actual migrations/functions.
- Special-player and equipment rewards should be tracked at their replacement value, but not counted as cash issuance.

## Production implementation gate

Do not deploy the candidate values directly from this audit. Before a single coordinated migration is prepared:
1. Query real player wage distributions by club level, including free-agent contracts, academy signings, and special-player acquisition paths.
2. Inventory all staff contract tiers and current wage distributions.
3. Inventory all tournament reward schedules and reward-settlement functions.
4. Verify whether clubs can go negative and what happens to payroll, training, purchases, and match participation when they do.
5. Add idempotent daily player payroll, facility upkeep, and training operations to the existing game-job / ledger architecture.
6. Replace linear sponsorship and facility stacking with bounded formulas in the same migration.
7. Add persisted fractional training progress with deterministic, replay-safe daily processing.
8. Expose actual 7-day / 30-day ledger breakdowns in the finance UI, and show each facility's price, upkeep, marginal benefit, and estimated payback.

The expanded simulator is a calibration tool. It does not query production data and does not change any live balance.
