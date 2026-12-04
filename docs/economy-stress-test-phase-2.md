# Economy stress test — Phase 2

**Model:** \`yazdah-economy-stress-test-v2\`  
**Status:** simulation and calibration only. No live balances, payroll rules, sponsor functions, rewards, or database schema were changed.

## Coverage

The simulator evaluates **1,600 valid combinations** after enforcing staff-tier and facility-level unlock requirements.:
- Club levels: 1, 10, 30, 60, 100
- Competitive matches per week: 0, 2, 5, 7
- Staff profiles: ordinary (level 1+), mixed (level 3+), premium (level 5+)
- Facility portfolios: none, essentials, balanced, maxed, with each portfolio clipped to the actual facility unlock and upgrade-level gates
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
- Facility levels are constrained by the real shop-catalog gates: training ground 1/step 1, medical center 2/step 1, stadium 2/step 2, scouting network 3/step 2. Owned facilities are treated as already purchased; capital expenditure is reported separately, not deducted from the opening 100,000-coin balance.
- Candidate sponsorship curve: `1,500 + 450 × sqrt(level) + 8,000 × reputation / (reputation + 3,000)`. It excludes the separate commercial-facility bonus. Match outcomes use equal win/draw/loss probability as a neutral assumption.

## Results

| Club level | Candidate sponsor/day | Candidate net P10 | Candidate net median | Current-sponsor model median net | Positive balance after 90 days |
|---:|---:|---:|---:|---:|---:|
| 1 | 1,950 | −1,636.77 | 201.55 | 1.55 | 56 / 64 |
| 10 | 4,769 | 583.16 | 2,242.59 | 3,273.41 | 376 / 384 |
| 30 | 7,897 | 3,516.53 | 5,143.39 | 12,046.44 | 384 / 384 |
| 60 | 10,289 | 5,617.03 | 7,243.89 | 25,254.83 | 384 / 384 |
| 100 | 12,140 | 7,121.45 | 8,748.31 | 42,908.78 | 384 / 384 |

These are distributions across 1,600 valid modeled scenarios, not predictions for every club. The current-sponsor comparison applies the same candidate expenses but retains the current linear sponsorship base before the commercial multiplier; it is not current live cash flow, because player payroll and upkeep are not yet charged in production. The expanded squad is not charged a second full weekly payroll: the original 18 club-contract players retain weekly wages, while up to five additional appearance-contract players incur per-match fees only when selected. Low-activity level-1 clubs that use several appearance-contract players every match are most fragile. The model no longer allows level-1 clubs to hire professional/legendary staff or own locked high-level facilities. High activity improves liquidity, but it should not be required just to keep a club solvent. The appearance-fee stress tests also show why contract type and actual match participation must be respected before any payroll change.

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


## Production operating-cost rollout prepared

Migration: `20261204120000_daily_club_operating_costs.sql`

- Daily contracted-player payroll: 45% of weekly contracted wages, divided by seven and rounded up. Appearance-contract free agents are excluded from weekly payroll.
- Daily training operations: 4 coins per active club-contract player.
- Daily facility upkeep: 0.15% of original base price × facility level, rounded up.
- Competitive-match operations: 400 coins per club per competition match, charged after the match prize is credited. Friendly matches are excluded.
- Unpaid daily operating costs and match-operation charges accumulate in `club_operating_arrears`; the balance is never allowed to go negative. Later income pays down arrears automatically.
- The daily expenses RPC is protected by a `club_daily_state.expenses_applied` lock and a ledger idempotency key.
- Worker schedules sponsorship before staff payroll and club expenses, then training. Existing staff payroll remains unchanged and separately idempotent.

For a new 18-player club with 24,576 weekly player wages and no facilities, modeled daily player payroll is 1,580 coins and training operations are 72 coins. Facility and match costs are additional and depend on owned assets and actual competitive fixtures.

The SQL migration has been committed but **has not been applied** to the hosted Supabase project. Supabase MCP still denies database write/read actions; apply it only after review in the Yazdah project's SQL Editor.
