#!/usr/bin/env node
import assert from "node:assert/strict";

const SOURCE={
  weeklyWagePerOverall:24, startingPlayers:18, startingRosterOverallTotal:1024,
  matchPrize:{win:2500,draw:1250,loss:500},
  facilities:{training_ground:18000,medical_center:22000,scouting_network:26000,stadium:30000},
  freeAgentAppearanceWages:{base:[120,419],prospect:[400,949],elite:[900,2099],expectedAveragePerAppearance:719.5},
  localLeague:{matchCoins:{win:20,draw:15,loss:10},finalCoins:{first:175,second:100,thirdFourth:65,other:25}},
};
const A={
  balance:100000,payrollFactor:0.45,upkeepRate:0.0015,trainingCost:4,matchCost:400,
  localMatchesPer90d:7,localSeasonsPer90d:1,trainingProgressPerDay:0.16,
  levels:[1,10,30,60,100],matches:[0,2,5,7],rosters:[18,23],
  staff:{ordinary:{minClubLevel:1,weeklyWages:[500]},mixed:{minClubLevel:3,weeklyWages:[500,1500,1500]},premium:{minClubLevel:5,weeklyWages:[500,1500,3000,3000,3000]}},
  facilityGates:{training_ground:{requiredClubLevel:1,upgradeLevelStep:1},medical_center:{requiredClubLevel:2,upgradeLevelStep:1},stadium:{requiredClubLevel:2,upgradeLevelStep:2},scouting_network:{requiredClubLevel:3,upgradeLevelStep:2}},
  facilities:{
    none:{},essentials:{training_ground:1,medical_center:1},
    balanced:{training_ground:1,medical_center:1,scouting_network:1,stadium:1},
    maxed:{training_ground:5,medical_center:5,scouting_network:5,stadium:5},
  },
};
const round=n=>Math.round(n*100)/100;
function dailyOperatingCosts({weeklyPlayerWages,rosterSize,facilityBaseValue}){
 return {
  playerPayroll:Math.ceil(weeklyPlayerWages*A.payrollFactor/7),
  training:rosterSize*A.trainingCost,
  facilityUpkeep:Math.ceil(facilityBaseValue*A.upkeepRate),
 };
}
function settleOperatingArrears(balance,outstanding,due){
 const nextOutstanding=outstanding+due;
 const paid=Math.min(balance,nextOutstanding);
 return {balance:balance-paid,outstanding:nextOutstanding-paid,paid};
}
assert.deepEqual(settleOperatingArrears(100,50,400),{balance:0,outstanding:350,paid:100});
assert.deepEqual(settleOperatingArrears(500,350,0),{balance:150,outstanding:0,paid:350});
const startingOperatingCosts=dailyOperatingCosts({weeklyPlayerWages:24576,rosterSize:18,facilityBaseValue:0});
assert.equal(startingOperatingCosts.playerPayroll,1580);
assert.equal(startingOperatingCosts.training,72);
assert.equal(startingOperatingCosts.facilityUpkeep,0);
assert.equal(startingOperatingCosts.playerPayroll+startingOperatingCosts.training,1652);

const trainingPlanBase={recovery:0.08,balanced:0.12,development:0.18};
const maxTrainingProgressPerDay=0.25;
function trainingDaysForGap(gap,plan,growthBonus=0){
 const rate=Math.min(maxTrainingProgressPerDay,trainingPlanBase[plan]+Math.min(0.07,Math.max(0,growthBonus)));
 let progress=0,days=0,points=0;
 while(points<gap&&days<1000){
  progress+=rate;
  const gained=Math.min(gap-points,Math.floor(progress));
  points+=gained;progress-=gained;days++;
 }
 return days;
}
for(const [plan,rate] of Object.entries(trainingPlanBase)){
 assert.equal(trainingDaysForGap(1,plan),Math.ceil(1/rate));
 assert.ok(trainingDaysForGap(8,plan)<=trainingDaysForGap(21,plan));
}
assert.equal(trainingDaysForGap(1,"development",0.07),4);
assert.equal(trainingDaysForGap(1,"development",0.2),4);
const avg=a=>a.reduce((x,y)=>x+y,0)/a.length;
const currentSponsor=(l,r)=>Math.min(100000,1500+250*l+2*r);
const candidateSponsor=(l,r)=>1500+450*Math.sqrt(l)+8000*r/(r+3000);
const value=p=>Object.entries(p).reduce((s,[k,l])=>s+SOURCE.facilities[k]*l,0);
const capex=p=>Object.entries(p).reduce((s,[k,l])=>s+SOURCE.facilities[k]*l*(l+1)/2,0);
function availableFacilityPortfolios(clubLevel){
 const unique=new Map();
 for(const [name,target] of Object.entries(A.facilities)){
  const portfolio={};
  for(const [key,targetLevel] of Object.entries(target)){
   const gate=A.facilityGates[key];
   const maxAllowed=clubLevel<gate.requiredClubLevel?0:Math.min(5,1+Math.floor((clubLevel-gate.requiredClubLevel)/gate.upgradeLevelStep));
   const level=Math.min(targetLevel,maxAllowed);
   if(level>0)portfolio[key]=level;
  }
  const signature=JSON.stringify(portfolio);
  if(!unique.has(signature))unique.set(signature,{name,portfolio});
 }
 return [...unique.values()];
}
function availableStaffProfiles(clubLevel){return Object.entries(A.staff).filter(([,profile])=>clubLevel>=profile.minClubLevel).map(([name])=>name); }
const matchPrize=avg(Object.values(SOURCE.matchPrize));
const localFinalAverage=avg([175,100,65,65,25,25,25,25]);

function build({level,matches,staff,facilities,roster,appearancePlayersUsedPerMatch,localLeague}){
  const rep=(level-1)*100,p=facilities.portfolio;
  const staffWeekly=A.staff[staff].weeklyWages.reduce((x,y)=>x+y,0);
  const overall=Math.min(90,SOURCE.startingRosterOverallTotal/SOURCE.startingPlayers+0.35*(level-1));
  const contractedWeeklyPlayers=SOURCE.startingPlayers;
  const playerWeekly=contractedWeeklyPlayers*overall*SOURCE.weeklyWagePerOverall;
  const appearanceWagesPerMatch=appearancePlayersUsedPerMatch*SOURCE.freeAgentAppearanceWages.expectedAveragePerAppearance;
  const staffDaily=staffWeekly/7,payrollDaily=playerWeekly*A.payrollFactor/7;
  const upkeepDaily=value(p)*A.upkeepRate,trainingDaily=roster*A.trainingCost;
  const matchRate=matches/7,stadiumBonus=1+0.06*(p.stadium??0);
  const matchIncome=matchRate*matchPrize*stadiumBonus,matchOps=matchRate*A.matchCost;
  const appearanceWagesDaily=appearanceWagesPerMatch*matchRate;
  const localMatch=localLeague?A.localMatchesPer90d/90*avg(Object.values(SOURCE.localLeague.matchCoins)):0;
  const localFinal=localLeague?localFinalAverage/90:0;
  const sponsor=candidateSponsor(level,rep),income=sponsor+matchIncome+localMatch+localFinal;
  const expense=staffDaily+payrollDaily+upkeepDaily+trainingDaily+matchOps+appearanceWagesDaily,net=income-expense;
  const horizons=[30,90,180].map(days=>({days,endBalance:round(A.balance+net*days),solvent:A.balance+net*days>=0}));
  const shares=[sponsor,matchIncome,localMatch+localFinal].filter(x=>x>0);
  return {
    level,reputation:rep,matchesPerWeek:matches,staff,facilities:facilities.name,facilityLevels:p,rosterSize:roster,appearancePlayersUsedPerMatch,localLeague,
    weeklyPlayerWages:round(playerWeekly),currentSponsorDaily:round(currentSponsor(level,rep)),
    candidateSponsorDaily:round(sponsor),currentSponsorModelNetDaily:round(net+currentSponsor(level,rep)-sponsor),
    candidate:{
      incomeDaily:round(income),expenseDaily:round(expense),netDaily:round(net),
      expenseBreakdown:{staff:round(staffDaily),playerPayroll:round(payrollDaily),facilityUpkeep:round(upkeepDaily),training:round(trainingDaily),matchOperations:round(matchOps),appearanceWages:round(appearanceWagesDaily)},
      incomeBreakdown:{sponsorship:round(sponsor),competitionMatches:round(matchIncome),localLeague:round(localMatch+localFinal)},
      horizons,bankruptcyDays:net<0?round(A.balance/-net):null,
      largestIncomeSourceShare:round(Math.max(...shares)/shares.reduce((x,y)=>x+y,0)),
    },
    facilityCapex:round(capex(p)),
  };
}

const all=[];
for(const level of A.levels)for(const matches of A.matches)
 for(const staff of availableStaffProfiles(level))for(const facilities of availableFacilityPortfolios(level))
  for(const roster of A.rosters)for(const appearancePlayersUsedPerMatch of (roster===18?[0]:[0,2,5]))for(const localLeague of [false,true])
   all.push(build({level,matches,staff,facilities,roster,appearancePlayersUsedPerMatch,localLeague}));

assert.equal(all.length,1600);
assert.ok(all.every(s=>Number.isFinite(s.candidate.netDaily)&&s.candidate.expenseDaily>=0));
assert.ok(all.some(s=>s.candidate.bankruptcyDays!==null)&&all.some(s=>s.candidate.netDaily>0));
assert.equal(round(SOURCE.startingRosterOverallTotal*SOURCE.weeklyWagePerOverall),24576);
assert.equal(localFinalAverage,63.125);

const sponsorCurve=A.levels.map(level=>{
 const reputation=(level-1)*100;
 return {level,reputation,currentDaily:round(currentSponsor(level,reputation)),candidateDaily:round(candidateSponsor(level,reputation))};
});
const summaries=A.levels.map(level=>{
 const rows=all.filter(s=>s.level===level),nets=rows.map(s=>s.candidate.netDaily).sort((x,y)=>x-y);
 const currentNets=rows.map(s=>s.currentSponsorModelNetDaily).sort((x,y)=>x-y);
 const p10=nets[Math.floor((nets.length-1)*0.1)],p50=nets[Math.floor((nets.length-1)*0.5)],p90=nets[Math.floor((nets.length-1)*0.9)];
 const currentMedian=currentNets[Math.floor((currentNets.length-1)*0.5)];
 return {level,scenarioCount:rows.length,candidateSponsorDaily:round(candidateSponsor(level,(level-1)*100)),candidateDailyNetP10:round(p10),candidateDailyNetMedian:round(p50),candidateDailyNetP90:round(p90),currentSponsorModelDailyNetMedian:round(currentMedian),
  candidateSolventAt90Days:rows.filter(s=>s.candidate.horizons[1].solvent).length,
  candidateScenariosWithNegativeDailyNet:rows.filter(s=>s.candidate.bankruptcyDays!==null).length};
});
const result={
 model:"yazdah-economy-stress-test-v2",status:"calibration_only_no_production_values_changed",
 sourceGroundedValues:SOURCE,
 assumptions:{
  openingBalance:A.balance,payrollFactor:A.payrollFactor,facilityUpkeepDailyRate:A.upkeepRate,
  trainingCostPerPlayerDaily:A.trainingCost,competitiveMatchOperatingCost:A.matchCost,
  levels:A.levels,matchesPerWeek:A.matches,rosterSizes:A.rosters,appearancePlayersUsedPerMatch:[0,2,5],staffProfiles:A.staff,facilityGates:A.facilityGates,facilityPortfolios:A.facilities,
  levelAverageOverall:"level 1 exact weighted starting-roster average; above level 1 adds 0.35 overall/level as synthetic proxy",
  staffWages:"staff profiles are gated to ordinary level 1, mixed level 3, premium level 5; only 500/week initial staff wage is source-confirmed",
  facilityGates:"training ground 1/step 1; medical center 2/step 1; stadium 2/step 2; scouting network 3/step 2; locked levels are excluded",
  rosterSizes:"18 club-contract starters; 23-player stress test adds five appearance-contract market players",
  appearanceWages:"0/2/5 appearance-contract players used per match; expected fee 719.5/player/appearance from the generated free-agent tier mix",
  facilityCapex:"owned facilities assumed already purchased; capex is reported but not deducted from opening balance",
  localLeague:"one seven-match season per 90 days; eight-team rank distribution",
  sponsor:"candidate curve = 1500 + 450×sqrt(level) + 8000×reputation/(reputation+3000); excludes commercial-facility bonus; current curve is pre-commercial multiplier",
  outcomes:"equal win/draw/loss probabilities for expected prize; neutral assumption only",
 },
 scenarioCount:all.length,sponsorCurve,summaries,
 worstCandidateScenarios:[...all].sort((a,b)=>a.candidate.netDaily-b.candidate.netDaily).slice(0,12),
 strongestCandidateScenarios:[...all].sort((a,b)=>b.candidate.netDaily-a.candidate.netDaily).slice(0,12),
 progressionStressTest:{
  currentDaysForInitialPotentialGap:[8,21],
  candidatePlanBaseProgressPerDay:trainingPlanBase,
  candidatePlanDaysPerOverallPoint:Object.fromEntries(Object.keys(trainingPlanBase).map(plan=>[plan,trainingDaysForGap(1,plan)])),
  candidatePlanDaysForInitialPotentialGap:Object.fromEntries(Object.keys(trainingPlanBase).map(plan=>[plan,[trainingDaysForGap(8,plan),trainingDaysForGap(21,plan)]])),
  maximumDailyProgress:maxTrainingProgressPerDay,
  maximumBonusFromStaffFacilitiesAndItems:0.07,
  currentModelDaysForInitialPotentialGap:[8,21],
 },
 marketAndRewards:{
  transferNetCoinsCreated:0,academyMonthlyIntakeDirectClubCoinDebit:0,
  localLeagueMatchClubCoins:SOURCE.localLeague.matchCoins,localLeagueFinalCoinsByRank:SOURCE.localLeague.finalCoins,
  expectedLocalLeagueFinalCoinsEightTeamRankMix:localFinalAverage,
  specialTournamentPlayerAwards:"non-cash entitlement",
  groupWalletAndGroupTreasury:"excluded from club treasury",
 },
 notes:[
  "Player payroll applies only to club-contract players in this model; appearance-contract free agents are modeled separately by per-match appearance fee. Facility upkeep, training operations and match operations remain candidate sinks.",
  "45% payroll factor is a calibration variable, not an approved contract rule.",
  "High-level player overall and non-starter staff wages are explicit synthetic assumptions; query live distributions before production use.",
  "Transfers are zero-sum between buyer and seller; academy intake has no direct coin debit in the inspected monthly function.",
  "Local league club-coin bonuses are small; group currency is not included in club treasury totals.",
  "Tournament cash prize schedules remain unmodeled until all prize-pool creation and settlement paths are inventoried.",
  "Negative balances are bankruptcy warnings in the model, not an implemented debt or liquidation rule.",
 ],
};
console.log(JSON.stringify(result,null,2));
