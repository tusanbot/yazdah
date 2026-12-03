# Yazdah Economy Balance Audit — Phase 1

**Scope:** source-level audit of the current economy and an initial-club 90-day cash-flow model.  
**Status:** audit and calibration model only. No live economy values or database functions have been changed by this document.

## Executive findings

The economy already has a central, idempotent club ledger. The issue is not absence of accounting primitives; it is that several game systems are not yet connected to a complete operating-cost model.

1. New clubs start with **100,000 coins** and the current creation function generates **18 contracted players** with a total expected weekly wage of about **24,576 coins**.
2. The scheduled Worker charges **staff wages** daily (weekly wage divided by 7), but it does not currently enqueue or process a player-payroll job. Player weekly wages are stored, but are not a recurring ledger debit in the Worker.
3. Daily sponsorship starts at **1,750 coins** for a level-1 club with zero reputation. The current formula grows linearly with both club level and reputation; level itself is derived from reputation, so the same progression signal is effectively counted twice. Commercial facility effects can then multiply that amount.
4. Facility purchase prices are charged, but there is no recurring facility-maintenance debit. Facilities can affect training, academy intake, sponsorship, and match rewards.
5. Training is scheduled daily. It improves every contracted player by at least one overall point until potential, while reducing fitness; the operation has no direct coin cost.
6. Competitive match prizes are currently 2,500 / 1,250 / 500 coins for a win / draw / loss. A facility-based match-income multiplier can add up to 50%.
7. Transfers between clubs are ledger-settled on both sides, so player sales are redistribution between clubs rather than a new source of coins. Special-player awards are non-cash rewards. Group-shop currency is a separate wallet and should not be mixed into club-coin inflation analysis.
8. The equipment effect flow is connected to training and match resolution. One response mismatch remains: using gps_tracker stores a training-growth effect of 0.20, while the returned result reports 0.03. This should be aligned so the UI accurately describes the applied effect.

## Evidence from the current implementation

| Area | Current behavior | Balance implication |
|---|---|---|
| Starting treasury | 100,000 coins | A meaningful reserve, but it can hide a structural deficit for weeks |
| Starting squad | 18 contracted players; weekly wage = overall × 24 | Expected total payroll ≈ 24,576 coins/week |
| Staff payroll | Daily Worker job debits each active staff member at weekly wage / 7 | Staff costs are accounted for |
| Player payroll | No player-payroll job in apps/worker/src/worker.ts | Player wages currently do not drain the treasury |
| Sponsorship | 1,500 + 250 × level + 2 × reputation, with caps and commercial-facility multiplier | Progression and reputation both raise a recurring source |
| Facilities | Upfront purchase/upgrade cost; effects feed several systems | Strong benefits without a recurring ownership cost |
| Daily training | +1 overall minimum, plus bounded staff/facility/item bonus; fitness falls by at least 1 | Fast progression without a direct coin sink |
| Match prizes | 2,500 / 1,250 / 500 before stadium/facility bonus | Flat rewards do not distinguish competition tier or opponent strength |
| Transfers | Buyer debit and seller credit are equal | Zero-sum between clubs |
| Academy market | Buyer debit and seller credit are equal | Zero-sum between clubs |

### Relevant source files

- supabase/migrations/202611210001_initial_game_schema.sql — club treasury, player and staff wage fields, ledger tables.
- supabase/migrations/202611210002_gameplay_infrastructure.sql — atomic ledger posting and daily state.
- supabase/migrations/202611210011_match_prizes.sql — original match prize settlement.
- supabase/migrations/202611210017_club_economy_operations.sql — sponsorship.
- supabase/migrations/202611290002_club_store_system.sql — shop catalogue, facility prices, purchases.
- supabase/migrations/20261130131508_club_progression_and_asset_gates.sql — current training, sponsorship, facility effects, equipment and match settlement behavior.
- supabase/migrations/20261130131850_align_equipment_effect_profiles.sql — equipment effect profile corrections.
- supabase/migrations/20261202170000_repair_roster_positions_and_local_league_cycles.sql — current 18-player starting roster and wage formula.
- apps/worker/src/worker.ts — scheduled jobs and payroll execution.

## Initial-club 90-day model

The simulator uses the exact current starting-roster structure (8 base, 8 prospect, 2 elite; 18 players total) and wage formula from the latest club-creation migration. The current match prize expectation uses equal win/draw/loss probabilities; this is a neutral modeling assumption, not an observed result distribution.

### Current implementation baseline

The current baseline includes daily sponsorship, staff payroll and competition match prizes. It does **not** debit player wages, facility maintenance, training operations, or per-match operating costs because those sinks are not currently present in the scheduled flow.

### Candidate calibration used for comparison only

These are test parameters, not approved production values:

- Player payroll: 45% of the current weekly wage field, charged daily.
- Facility maintenance: 0.15% of the combined base purchase value per day for owned facilities, scaled by level.
- Training operations: 4 coins per contracted player per day.
- Competition operating cost: 400 coins per competitive match.
- Starting club owns four level-1 facilities for the maintenance stress test: training ground, medical center, scouting network and stadium.

| Matches per week | Current daily net | Candidate daily net | Candidate balance after 90 days (starting at 100,000) |
|---:|---:|---:|---:|
| 0 | +1,679 | −117 | 89,442 |
| 2 | +2,083 | +173 | 115,585 |
| 5 | +2,690 | +609 | 154,799 |
| 7 | +3,095 | +899 | 180,942 |

Interpretation:
- The current model accumulates coins rapidly because the starting squad's wages are not debited and facilities have no maintenance cost.
- The candidate model makes low-activity clubs gradually use their reserve, while regular activity is approximately self-sustaining and competitive activity provides growth.
- These results only calibrate a new club. They do not yet certify level 10–100 clubs, clubs with legendary staff, special-player-heavy squads, high-level facilities, or tournament finalists.

Run the model with:

~~~
pnpm economy:simulate
~~~

## Target economic architecture

### Income

- **Sponsorship:** replace the linear level-plus-reputation curve with a saturating curve. Reputation should not be counted twice through both reputation and level. Commercial facilities should add a bounded, diminishing bonus.
- **Competition rewards:** set a base pool by competition tier, then adjust by result, opponent strength and season placement. Avoid making a low-tier match as profitable as a high-tier fixture.
- **Stadium/commercial facilities:** preserve a useful income benefit, but make the marginal return decline at higher levels and charge upkeep.
- **Academy and transfers:** keep player-to-player settlement zero-sum. Use sale proceeds as occasional liquidity, not as guaranteed recurring income.
- **Tournament rewards:** use a visible prize budget with cash and non-cash awards. Special cards and equipment should remain meaningful without creating uncontrolled coin inflation.

### Expenses

- Add a recurring player-payroll settlement that respects player contract type and is idempotent per player and day or per match, according to the final contract rules.
- Add facility upkeep based on asset value and level, with a transparent breakdown before purchase.
- Add a modest training/medical operations cost. Recovery and training facilities should reduce a specific cost or improve a specific outcome rather than simply stacking unlimited bonuses.
- Add competition travel/operations costs and, where appropriate, tiered entry fees.
- Keep staff payroll, staff signing fees and staff promotion costs in the same ledger.

### Preventing one dominant strategy

- Apply diminishing returns to repeated facility levels and commercial bonuses.
- Cap the total benefit from one effect family (training, recovery, match tactics, commercial income).
- Do not let one facility reduce total operating costs by more than a defined share.
- Make all product cards show purchase price, recurring cost, expected benefit, level requirement and estimated payback period.
- Track each income and expense category over rolling 7-day and 30-day windows. Flag any single repeatable source that persistently dominates an active club's cash flow.
- Test clubs with low, regular and high activity; do not tune only for the average player.

## Next implementation gate

Before a production migration is written, extend the simulator to:
1. Level 1, 10, 30, 60 and 100 clubs.
2. Ordinary, professional and legendary staff mixes.
3. Multiple facility portfolios and upgrade levels.
4. Competition tiers, tournament finals and group-league rewards.
5. Transfer-heavy and academy-heavy strategies.
6. 30/90/180-day cash balance, bankruptcy rate, source concentration, facility payback and player progression.

Only after these tests pass should the payroll, maintenance, sponsorship and reward functions be changed together in one migration. This avoids applying a payroll debit without its matching income and operating-cost calibration.
