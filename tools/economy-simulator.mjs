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
  facilities: [
    { key: "training_ground", basePrice: 18_000 },
    { key: "medical_center", basePrice: 22_000 },
    { key: "scouting_network", basePrice: 26_000 },
    { key: "stadium", basePrice: 30_000 },
  ],
  candidate: {
    playerPayrollFactor: 0.45,
    facilityUpkeepDailyRate: 0.0015,
    trainingCostPerPlayerDaily: 4,
    competitionOperatingCostPerMatch: 400,
    trainingProgressPerDay: 0.16,
  },
  levels: [1, 10, 30, 60, 100],
  matchesPerWeek: [0, 2, 5, 7],
  staffMixes: [
    { key: "ordinary", weeklyWageFactor: 1 },
    { key: "professional", weeklyWageFactor: 2.5 },
    { key: "legendary", weeklyWageFactor: 5 },
  ],
  facilityLevels: [0, 1, 3, 5],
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
function round(value) { return Math.round(value * 100) / 100; }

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

function currentSponsor(level, reputation) {
  return Math.min(100_000, 1_500 + 250 * level + 2 * reputation);
}
function candidateSponsor(level, reputation) {
  return 1_500 + 250 * Math.sqrt(level) + 1_500 * reputation / (reputation + 3_000);
}
function averageMatchPrize() {
  return (CONFIG.matchPrizes.win + CONFIG.matchPrizes.draw + CONFIG.matchPrizes.loss) / 3;
}
function facilityPortfolio(level) {
  return CONFIG.facilities.reduce((total, facility) => total + facility.basePrice * level, 0);
}
function modelScenario({ level, matchesPerWeek, staffMix, facilityLevel, weeklyPayroll }) {
  // Reputation-derived level is the current progression rule: 100 reputation per level.
  const reputation = (level - 1) * 100;
  // Higher-level wage factors are stress-test assumptions, not observed live wage distributions.
  const rosterWageFactor = 1 + 1.2 * Math.sqrt((level - 1) / 99);
  const clubWeeklyPayroll = weeklyPayroll * rosterWageFactor;
  const staffWeekly = CONFIG.initialStaffWeeklyWage * staffMix.weeklyWageFactor;
  const staffDaily = staffWeekly / 7;
  const matchRate = matchesPerWeek / 7;
  const prizeMultiplier = 1 + Math.min(0.30, facilityLevel * 0.06);
  const currentIncomeDaily = currentSponsor(level, reputation) + averageMatchPrize() * matchRate * prizeMultiplier;
  const candidateIncomeDaily = candidateSponsor(level, reputation) + averageMatchPrize() * matchRate * prizeMultiplier;

  const facilityValue = facilityPortfolio(facilityLevel);
  const facilityUpkeepDaily = facilityValue * CONFIG.candidate.facilityUpkeepDailyRate;
  const playerPayrollDaily = clubWeeklyPayroll * CONFIG.candidate.playerPayrollFactor / 7;
  const trainingDaily = CONFIG.startingPlayers.length * CONFIG.candidate.trainingCostPerPlayerDaily;
  const matchOperationsDaily = matchesPerWeek * CONFIG.candidate.competitionOperatingCostPerMatch / 7;
  const candidateExpenseDaily = playerPayrollDaily + staffDaily + facilityUpkeepDaily + trainingDaily + matchOperationsDaily;
  const currentExpenseDaily = staffDaily;

  return {
    level, matchesPerWeek, staffMix: staffMix.key, facilityLevel,
    rosterWageFactor: round(rosterWageFactor),
    currentDailyNet: round(currentIncomeDaily - currentExpenseDaily),
    candidateDailyNet: round(candidateIncomeDaily - candidateExpenseDaily),
    candidate90dBalance: round(CONFIG.startBalance + (candidateIncomeDaily - candidateExpenseDaily) * 90),
    candidate180dBalance: round(CONFIG.startBalance + (candidateIncomeDaily - candidateExpenseDaily) * 180),
    candidateIncomeDaily: round(candidateIncomeDaily),
    candidateExpenseDaily: round(candidateExpenseDaily),
    playerPayrollDaily: round(playerPayrollDaily),
    staffPayrollDaily: round(staffDaily),
    facilityUpkeepDaily: round(facilityUpkeepDaily),
    trainingOperationsDaily: round(trainingDaily),
    matchOperationsDaily: round(matchOperationsDaily),
    sponsorShare: round(candidateIncomeDaily === 0 ? 0 : candidateSponsor(level, reputation) / candidateIncomeDaily),
  };
}

const payroll = sampleStartingWeeklyPayroll();
const baselineScenarios = [0, 2, 5, 7].map((matchesPerWeek) =>
  modelScenario({
    level: 1, matchesPerWeek, staffMix: CONFIG.staffMixes[0],
    facilityLevel: 1, weeklyPayroll: payroll.median,
  }),
);

const levelStressTest = [];
for (const level of CONFIG.levels) {
  for (const staffMix of CONFIG.staffMixes) {
    for (const facilityLevel of CONFIG.facilityLevels) {
      for (const matchesPerWeek of CONFIG.matchesPerWeek) {
        levelStressTest.push(modelScenario({
          level, matchesPerWeek, staffMix, facilityLevel, weeklyPayroll: payroll.median,
        }));
      }
    }
  }
}

const sponsorCurve = CONFIG.levels.map((level) => {
  const reputation = (level - 1) * 100;
  return {
    level, reputation,
    currentDaily: currentSponsor(level, reputation),
    candidateDaily: round(candidateSponsor(level, reputation)),
  };
});

const facilityStressTest = {
  upgradeCostRule: "base price × (1 + 2 + 3 + 4 + 5) for level 5",
  levelFive: CONFIG.facilities.map((facility) => ({
    ...facility, cumulativeCost: facility.basePrice * 15,
  })),
  allFacilitiesUpkeepDaily: CONFIG.facilityLevels.map((level) => ({
    level, dailyUpkeep: round(facilityPortfolio(level) * CONFIG.candidate.facilityUpkeepDailyRate),
  })),
  stadiumPrizeMultiplier: CONFIG.facilityLevels.map((level) => ({
    level, multiplier: round(1 + Math.min(0.30, level * 0.06)),
  })),
};

const progressionStressTest = {
  current: { baseDaysForInitialPotentialGap: [8, 21], daysWithMaximumCurrentTrainingBonus: [4, 11] },
  candidate: {
    dailyProgress: CONFIG.candidate.trainingProgressPerDay,
    daysPerOverallPoint: round(1 / CONFIG.candidate.trainingProgressPerDay),
    daysForInitialPotentialGap: [round(8 / CONFIG.candidate.trainingProgressPerDay), round(21 / CONFIG.candidate.trainingProgressPerDay)],
  },
};

const summary = CONFIG.levels.map((level) => {
  const rows = levelStressTest.filter((row) => row.level === level);
  const worst = rows.reduce((a, b) => a.candidateDailyNet < b.candidateDailyNet ? a : b);
  const best = rows.reduce((a, b) => a.candidateDailyNet > b.candidateDailyNet ? a : b);
  const bankruptAt90 = rows.filter((row) => row.candidate90dBalance < 0).length;
  const bankruptAt180 = rows.filter((row) => row.candidate180dBalance < 0).length;
  return { level, scenarios: rows.length, worstDailyNet: worst.candidateDailyNet, worstCase: {
    matchesPerWeek: worst.matchesPerWeek, staffMix: worst.staffMix, facilityLevel: worst.facilityLevel,
  }, bestDailyNet: best.candidateDailyNet, bestCase: {
    matchesPerWeek: best.matchesPerWeek, staffMix: best.staffMix, facilityLevel: best.facilityLevel,
  }, bankruptScenarios90d: bankruptAt90, bankruptScenarios180d: bankruptAt180 };
});

// Transfers and academy sales are modeled as zero-sum settlements: they redistribute coins,
// and therefore are deliberately excluded from aggregate coin creation in this simulator.
const marketFlowStressTest = {
  transferNetCoinsCreated: 0,
  academyTransferNetCoinsCreated: 0,
  note: "Buyer debits and seller credits are equal; only fees/taxes, if implemented, change aggregate club currency.",
};

for (const row of levelStressTest) {
  assert.ok(Number.isFinite(row.candidateDailyNet), "scenario cash flow must be finite");
  assert.ok(row.candidateExpenseDaily >= 0, "scenario expenses cannot be negative");
}
assert.ok(payroll.median > 20_000 && payroll.median < 30_000, "starting payroll should match current roster wage scale");
assert.equal(levelStressTest.length, 5 * 3 * 4 * 4, "all requested level/staff/facility/activity combinations must run");
assert.ok(sponsorCurve[0].candidateDaily === 1_750, "candidate sponsor must preserve level-one starting sponsorship");
assert.ok(facilityStressTest.levelFive.every((item) => item.cumulativeCost === item.basePrice * 15));

const result = {
  model: "yazdah-economy-stress-test-v2",
  status: "calibration_only_no_production_values_changed",
  assumptions: {
    startingBalance: CONFIG.startBalance,
    initialRoster: "18 players; 8 base, 8 prospect, 2 elite",
    weeklyPayroll: payroll,
    candidate: CONFIG.candidate,
    levels: CONFIG.levels,
    matchesPerWeek: CONFIG.matchesPerWeek,
    staffMixMultipliers: CONFIG.staffMixes,
    facilityLevels: CONFIG.facilityLevels,
    highLevelRosterWageFactors: "synthetic stress factors: 1.00x at level 1 to 2.20x at level 100; replace with observed roster distributions before production calibration",
    matchOutcomeDistribution: "equal win/draw/loss probabilities; neutral assumption, not observed data",
    facilityUpkeepBasis: "all four core facilities; base price × owned level × 0.15% daily",
    tournamentCashRewards: "not simulated until prize schedules and settlement code are inventoried from source",
  },
  roster: {
    contractedPlayers: CONFIG.startingPlayers.length,
    weeklyPayroll: payroll,
    currentPlayerPayrollDebit: 0,
    currentStaffDailyDebit: round(CONFIG.initialStaffWeeklyWage / 7),
  },
  baselineScenarios,
  sponsorCurve,
  facilityStressTest,
  progressionStressTest,
  levelStressSummary: summary,
  levelStressScenarios: levelStressTest,
  marketFlowStressTest,
};
console.log(JSON.stringify(result, null, 2));
