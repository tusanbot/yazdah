# Fractional player progression

## Production change prepared

Migration: `20261204100000_fractional_player_training_progress.sql`

The current production function grants at least +1 overall to every player below potential each day. This migration replaces that inflationary behavior with persistent fractional progress while preserving the existing daily idempotency lock, staff/facility/item modifiers, fitness and morale effects, and training-plan selection.

| Training plan | Base progress/day | Expected time per overall point |
|---|---:|---:|
| Recovery | 0.08 | 12.5 days |
| Balanced | 0.12 | 8.3 days |
| Development | 0.18 | 5.6 days |

Active staff, facilities and consumable training effects can add up to 0.07 progress/day. The final rate is capped at 0.25, so even the strongest setup cannot exceed one overall point every four days. Progress is reset when a player reaches potential.

Recovery plan restores fitness by 5 plus the existing recovery bonus and still grants slower development. Development plan consumes more fitness; balanced retains the existing moderate fitness cost.

## Safety and rollout

- Existing players receive `training_progress = 0`; no overall, potential, wage, balance, or ownership data is rewritten by the migration.
- The existing `club_daily_state` row lock and `training_applied` flag continue to prevent duplicate daily application.
- The Worker contract does not change; it still calls `apply_daily_training(club_id, state_date)`.
- The migration has **not** been applied to the hosted Supabase project. Apply it in the Yazdah Supabase project's SQL Editor only after reviewing the SQL.
- After applying, test one club on each training plan and call the daily RPC twice with the same date; the second call must return zero and must not change progress, fitness, or overall again.

## Progression horizon

For an initial potential gap of 8–21 points, the base plan rates imply approximately 45–263 days before staff/facility bonuses. At the maximum supported rate, the same gap takes 32–84 days. The CI simulator asserts the three plan rates, their day-rounded progression intervals, and the 0.25 cap. This is intentionally slower than the current 8–21-day baseline.
