#!/usr/bin/env node
import assert from "node:assert/strict";

const CONFIG = {
  iterations: 20_000,
  seed: 20_261_204,
  startBalance: 100_000,
  startingPlayers: [
    ...Array(8).fill({ tier: "base", min: 45, span: 12 }),
    ...Array(8).fill({ tier: "prospect", min: 55, span: 11 }),
    ...Array(2).fill({ tier: "elite", min: 66, span: 9 }),
  ],
  weeklyWagePerOverall: 24,
  initialStaffWeeklyWage: 500,
  initialSponsorshipDaily: 1_750,
  matchPrizes: { win: 2_500, draw: 1_250, loss: 500 },
  candidate: {
    playerPayrollFactor: 0.45,
    facilityUpkeepDailyRate: 0.0015,
    trainingCostPerPlayerDaily: 4,
    competitionOperatingCostPerMatch: 400,
    levelOneFacilityBaseValue: 18_000 + 22_000 + 26_000 + 30_000,
  },
};

function mulberry32(seed) {
  return function next() {
    let t = (seed += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted, fraction) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * fraction)));
  return sorted[index];
}

function sampleStartingWeeklyPayroll() {
  const random = mulberry32(CONFIG.seed);
  const samples = [];
  for (let iteration = 0; iteration < CONFIG.iterations; iteration += 1) {
    let weekly = 0;
    for (const player of CONFIG.startingPlayers) {
      const overall = player.min + Math.floor(random() * player.span);
      weekly += Math.max(100, overall * CONFIG.weeklyWagePerOverall);
    }
    samples.push(weekly);
  }
  samples.sort((a, b) => a - b);
  return {
    mean: samples.reduce((sum, value) => sum + value, 0) / samples.length,
    p10: percentile(samples, 0.1),
    median: percentile(samples, 0.5),
    p90: percentile(samples, 0.9),
  };
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function modelScenario(matchesPerWeek, weeklyPlayerPayroll, facilityValue) {
  const matchRate = matchesPerWeek / 7;
  const averageMatchPrize = (
    CONFIG.matchPrizes.win + CONFIG.matchPrizes.draw + CONFIG.matchPrizes.loss
  ) / 3;
  const staffDaily = CONFIG.initialStaffWeeklyWage / 7;
  const incomeDaily = CONFIG.initialSponsorshipDaily + averageMatchPrize * matchRate;
  const currentNetDaily = incomeDaily - staffDaily;

  const candidatePlayerPayrollDaily =
    (weeklyPlayerPayroll * CONFIG.candidate.playerPayrollFactor) / 7;
  const facilityUpkeepDaily =
    facilityValue * CONFIG.candidate.facilityUpkeepDailyRate;
  const trainingDaily =
    CONFIG.startingPlayers.length * CONFIG.candidate.trainingCostPerPlayerDaily;
  const matchOperationsDaily =
    matchesPerWeek * CONFIG.candidate.competitionOperatingCostPerMatch / 7;
  const candidateExpenseDaily =
    candidatePlayerPayrollDaily + staffDaily + facilityUpkeepDaily +
    trainingDaily + matchOperationsDaily;
  const candidateNetDaily = incomeDaily - candidateExpenseDaily;

  return {
    matchesPerWeek,
    incomeDaily: round(incomeDaily),
    currentExpenseDaily: round(staffDaily),
    currentNetDaily: round(currentNetDaily),
    candidateExpenseDaily: round(candidateExpenseDaily),
    candidateNetDaily: round(candidateNetDaily),
    currentBalance90d: round(CONFIG.startBalance + currentNetDaily * 90),
    candidateBalance90d: round(CONFIG.startBalance + candidateNetDaily * 90),
  };
}

const payroll = sampleStartingWeeklyPayroll();
const scenarios = [0, 2, 5, 7].map((matches) =>
  modelScenario(matches, payroll.median, CONFIG.candidate.levelOneFacilityBaseValue),
);

for (const scenario of scenarios) {
  assert.ok(scenario.candidateBalance90d >= 0, "candidate model must not bankrupt a new club in 90 days");
}
assert.ok(payroll.median > 20_000 && payroll.median < 30_000, "starting payroll should match the current roster wage scale");

const result = {
  model: "yazdah-initial-club-economy-v1",
  note: "Candidate parameters are calibration inputs only; this script does not change production data.",
  roster: {
    contractedPlayers: CONFIG.startingPlayers.length,
    weeklyPayroll: payroll,
    currentPlayerPayrollDebit: 0,
    currentStaffDailyDebit: round(CONFIG.initialStaffWeeklyWage / 7),
  },
  assumptions: {
    startingBalance: CONFIG.startBalance,
    initialSponsorshipDaily: CONFIG.initialSponsorshipDaily,
    averageMatchPrize: round((CONFIG.matchPrizes.win + CONFIG.matchPrizes.draw + CONFIG.matchPrizes.loss) / 3),
    candidate: CONFIG.candidate,
    facilityPortfolio: "training_ground + medical_center + scouting_network + stadium, level 1",
  },
  scenarios,
};

console.log(JSON.stringify(result, null, 2));
