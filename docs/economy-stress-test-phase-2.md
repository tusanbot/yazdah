# Economy stress test — Phase 2

**Model:** \`yazdah-economy-stress-test-v2\`  
**Status:** simulation and calibration only. No live balances, payroll rules, sponsor functions, rewards, or database schema were changed.

## Coverage

The simulator evaluates **1,920 combinations**:
- Club levels: 1, 10, 30, 60, 100
- Competitive matches per week: 0, 2, 5, 7
- Staff profiles: ordinary, mixed, premium
- Facility portfolios: none, essentials, balanced, maxed
- Squad profiles: 18 weekly-contract starters, or 23 players including five appearance-contract market players; for the expanded squad, 0, 2 or 5 appearance-contract players are tested as match participants
- Local league participation: on/off

Each combination reports cash flow, income/expense breakdown, 30/90/180-day balances, bankruptcy-warning horizon, income-source concentration, and facility capital expenditure. The script runs through the root test command.

## Values grounded in source code

- Starting squad: 18 players, distributed as 8 base, 8 prospect and 2 elite.
- Weekly player wage: `max(100, overall × 24)` for club-contract players; source-derived expected starting payroll is 24,576 coins/week.
- Generated free agents use appearance contracts with weekly wage 0 and per-match wages: base 120–419, prospect 400–949, elite 900–2,099. The generated market mix (5 base, 2 prospect, 3 elite) averages 719.5 coins per appearance.
- Competitive match prizes: win 2,500; draw 1,250; loss 500.
- Facility base prices: training ground 18,000; medical center 22,000; scouting network 26,000; stadium 30,000.
- Local-league club-coin match bonus: win 20; draw 15; loss 10.
- Local-league final club-coin rewards: first 175; second 100; third/fourth 65; other positions 25.
- Transfer purchase and sale entries are equal and opposite; they redistribute coins rather than creating aggregate club currency.
- The inspected monthly academy intake function has no direct club-coin debit.
- Special tournament player awards are non-cash entitlements. Group-shop currency and group treasury are separate from club treasury.

## Explicit candidate assumptions

- Player payroll: 45% of stored weekly wages for club-contract players, charged daily.
- Appearance-contract players: charged per match appearance, not daily; the expanded-squad stress test uses 0, 2 or 5 appearance players per match at the source-derived expected average of 719.5 coins each.
- Facility upkeep: 0.15% daily of the sum of base facility value × owned level.
- Training operations: 4 coins per contracted player per day.
- Match operations: 400 coins per competitive match.
- Level-1 player average is grounded in the starting tier mix. Above level 1, average overall rises by 0.35 per level as a synthetic stress-test proxy.
- Only the initial staff wage of 500 coins/week is source-confirmed. Other staff-profile wages are explicit test inputs.
- The 23-player squad is an expanded-roster stress test, not a claim about the current squad limit.
- Owned facilities are treated as already purchased; capital expenditure is reported separately, not deducted from the opening 100,000-coin balance.
- The candidate sponsorship curve excludes a separate commercial-facility bonus. Match outcomes use equal win/draw/loss probability as a neutral assumption.

## Results

| Club level | P10 daily net | Median daily net | P90 daily net | Positive balance after 90 days |
|---:|---:|---:|---:|---:|
| 1 | −1,473.31 | −229.26 | 728.35 | 304 / 384 |
| 10 | −674.07 | 569.99 | 1,527.60 | 376 / 384 |
| 30 | 101.40 | 1,345.46 | 2,303.07 | 384 / 384 |
| 60 | 634.08 | 1,878.14 | 2,835.75 | 384 / 384 |
| 100 | 1,008.31 | 2,252.36 | 3,209.97 | 384 / 384 |

These are distributions across modeled scenarios, not predictions for every club. The expanded squad is not charged a second full weekly payroll: the original 18 club-contract players retain weekly wages, while up to five additional appearance-contract players incur per-match fees only when selected. Low-activity level-1 clubs with expensive staff and maxed facilities are most fragile. High activity improves liquidity, but it should not be required just to keep a club solvent. The appearance-fee stress tests also show why contract type and actual match participation must be respected before any payroll change.

## Balance implications

1. Do not introduce a full player-wage debit before redesigning income and contract rules. Even the 45% test factor creates negative-cash-flow cases among low-activity starting clubs.
2. Facility ownership becomes a recurring strategic choice once upkeep is charged. The shop must disclose purchase price, daily upkeep, marginal benefit and estimated payback.
3. Match operations should be charged only for competitive fixtures; friendlies must remain excluded.
4. Transfers should not be treated as recurring income. Academy growth is currently a progression system with no direct coin debit in the inspected monthly intake path.
5. Tournament player awards and group currencies must remain outside the club-coin inflation model.
6. The candidate sponsor curve reduces high-level sponsorship sharply compared with the current linear formula. It is an anti-inflation candidate, not an approved production value; calibrate it against actual level- and wage-distributions first.

## Remaining production gates

Before changing production economics:
- query player wage distributions by source (starting squad, free agents, academy promotion, special packs, transfers, loans and swaps);
- inventory actual staff wages by role, skill and tier;
- map all commercial-facility multipliers and their caps;
- inventory every tournament cash-prize pool and settlement path;
- determine existing negative-balance behavior and whether active clubs can tolerate phased payroll;
- implement daily charges through the existing idempotent job/ledger architecture;
- add a ledger-backed 7-day / 30-day finance breakdown to the Mini App.

Run locally with \`pnpm economy:simulate\`.
