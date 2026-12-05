"use client";

import { useEffect, useRef, useState } from "react";
import type { Application, Container, Graphics } from "pixi.js";

type MatchLineupPlayer = { id: string; name: string; position: string; overall: number; slotNo: number };
type MatchLineups = { home: MatchLineupPlayer[]; away: MatchLineupPlayer[]; homeFormation?: string; awayFormation?: string };
type Props = {
  homeName: string;
  awayName: string;
  eventIndex: number;
  eventType: string;
  eventTeamName?: string;
  eventTeamSide?: number;
  eventPlayerId?: string | null;
  receiverPlayerId?: string | null;
  keeperPlayerId?: string | null;
  receiverX?: number;
  receiverY?: number;
  lineups?: MatchLineups;
  eventX?: number;
  eventY?: number;
  ballPath?: Array<{ x: number; y: number }>;
  minute: number;
};

type PlayerActor = {
  id: string;
  root: Container;
  visual: Container;
  highlight: Graphics;
  shadow: Graphics;
  leftLeg: Container;
  rightLeg: Container;
  leftArm: Container;
  rightArm: Container;
  home: boolean;
  role: "keeper" | "defender" | "midfielder" | "attacker";
  baseX: number;
  baseY: number;
  targetX: number;
  targetY: number;
  targetRotation: number;
  velocityX: number;
  velocityY: number;
  sprintFactor: number;
  aerialHeight: number;
  aerialElapsed: number;
  poseType: "idle" | "receive" | "dribble" | "shoot" | "header" | "claim" | "punch" | "tackle" | "contact" | "stumble" | "recover" | "dive";
  poseElapsed: number;
};

type Scene = {
  app: Application;
  ball: Graphics;
  ballShadow: Graphics;
  players: PlayerActor[];
  ballFromX: number;
  ballFromY: number;
  ballTargetX: number;
  ballTargetY: number;
  ballWaypoints: Array<{ x: number; y: number }>;
  ballProgress: number;
  ballDuration: number;
  ballArc: number;
  eventType: string;
  eventPlayerId: string | null;
  receiverPlayerId: string | null;
  keeperPlayerId: string | null;
  receiveControlProgress: number;
  celebration: Graphics;
  celebrationProgress: number;
  impact: Graphics;
  impactProgress: number;
  crowdLights: Graphics;
};

const WIDTH = 900;
const HEIGHT = 506;
const HOME = 0x37a7ff;
const AWAY = 0xff6b62;
const KEEPER = 0xf2c75c;
const FIELD = 0x176b45;
const HOME_FORMATION = [
  [78, 253], [205, 91], [205, 190], [205, 316], [205, 415],
  [365, 143], [365, 253], [365, 363],
  [565, 143], [565, 253], [565, 363],
] as const;

function getPlayerRole(position: string): PlayerActor["role"] {
  if (position === "GK") return "keeper";
  if (["LB", "CB", "RB"].includes(position)) return "defender";
  if (["DM", "CM", "AM"].includes(position)) return "midfielder";
  return "attacker";
}

function getPlayerFormationPoint(position: string, index: number, count: number, formation?: string) {
  const role = getPlayerRole(position);
  if (role === "keeper") return { x: 78, y: HEIGHT / 2 };

  const parsed = (formation ?? "4-3-3").split("-").map(Number);
  const parts = parsed.length >= 3 && parsed.every((part) => Number.isInteger(part) && part > 0) && parsed.reduce((sum, part) => sum + part, 0) === 10
    ? parsed
    : [4, 3, 3];
  const midfieldLines = parts.slice(1, -1);
  let x = role === "defender" ? 205 : 565;

  if (role === "midfielder") {
    let lineIndex = 0;
    if (midfieldLines.length > 1) {
      if (position === "DM") {
        lineIndex = 0;
      } else if (position === "AM") {
        lineIndex = midfieldLines.length - 1;
      } else {
        let remaining = index;
        for (let line = 0; line < midfieldLines.length; line += 1) {
          const lineQuota = midfieldLines[line] ?? 0;
          if (remaining < lineQuota) {
            lineIndex = line;
            break;
          }
          remaining -= lineQuota;
          lineIndex = Math.min(line + 1, midfieldLines.length - 1);
        }
      }
    }
    x = 205 + ((lineIndex + 1) / (midfieldLines.length + 1)) * 360;
  }

  const spread = role === "defender" ? 112 : role === "midfielder" ? 104 : 110;
  const y = HEIGHT / 2 + (index - (count - 1) / 2) * spread;
  return { x, y: Math.max(70, Math.min(HEIGHT - 70, y)) };
}

function getEventSide(teamName: string | undefined, homeName: string, awayName: string, explicitSide?: number) {
  if (explicitSide === 1 || explicitSide === -1) return explicitSide;
  if (teamName && teamName === homeName) return 1;
  if (teamName && teamName === awayName) return -1;
  return 0;
}

function normalizeAngle(angle: number) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function approachAngle(current: number, target: number, amount: number) {
  return current + normalizeAngle(target - current) * Math.max(0, Math.min(1, amount));
}

function getFacingRotation(fromX: number, fromY: number, toX: number, toY: number) {
  // Player sprites face upward at rotation 0; add 90° so their chest points along travel.
  return Math.atan2(toY - fromY, toX - fromX) + Math.PI / 2;
}

function getEventTarget(index: number, type: string, side: number, eventX?: number, eventY?: number) {
  if (type === "kickoff" || type === "halftime" || type === "fulltime" || side === 0) {
    return { x: WIDTH / 2, y: HEIGHT / 2, arc: 0, duration: 520 };
  }
  const direction = side > 0 ? 1 : -1;
  const lane = 253 + Math.sin(index * 1.31) * (type === "shot" || type === "goal" ? 62 : 105);
  if (Number.isFinite(eventX) && Number.isFinite(eventY)) {
    return { x: 18 + Math.max(0, Math.min(1, eventX as number)) * (WIDTH - 36), y: 18 + Math.max(0, Math.min(1, eventY as number)) * (HEIGHT - 36), arc: type === "cross" ? 76 : type === "header" ? 42 : type === "keeper_punch" ? 52 : type === "rebound" || type === "second_ball" ? 26 : type === "ground_duel" ? 8 : type === "pass_interception" ? 12 : type === "shot_block" ? 18 : type === "shot" || type === "goal" ? 30 : type === "pass" ? 10 : 0, duration: type === "cross" ? 1400 : type === "header" ? 1250 : type === "keeper_claim" || type === "keeper_punch" ? 1250 : type === "rebound" || type === "second_ball" ? 1050 : type === "ground_duel" ? 900 : type === "pass_interception" ? 900 : type === "shot_block" ? 850 : type === "shot" || type === "goal" || type === "save" ? 1150 : 950 };
  }
  if (type === "cross") return { x: direction > 0 ? 748 : 152, y: lane, arc: 76, duration: 1400 };
  if (type === "goal") return { x: direction > 0 ? 854 : 46, y: 253, arc: 34, duration: 1250 };
  if (type === "shot" || type === "save") return { x: direction > 0 ? 815 : 85, y: lane, arc: 52, duration: 1150 };
  if (type === "pass") return { x: direction > 0 ? 535 : 365, y: lane, arc: 18, duration: 950 };
  if (type === "attack") return { x: direction > 0 ? 650 : 250, y: lane, arc: 10, duration: 1100 };
  return { x: direction > 0 ? 520 : 380, y: lane, arc: 0, duration: 1000 };
}

function movePlayers(scene: Scene, type: string, side: number, targetX: number, targetY: number, eventPlayerId?: string | null, receiverPlayerId?: string | null, receiverX?: number, receiverY?: number, keeperPlayerId?: string | null) {
  const isRestart = type === "kickoff" || type === "halftime" || type === "fulltime";
  const isHeader = type === "header";
  const isClearance = type === "header_clearance";
  const isKeeperClaim = type === "keeper_claim";
  const isKeeperPunch = type === "keeper_punch";
  const isKeeperAerialReaction = type === "header_save" || type === "header_goal" || isKeeperClaim || isKeeperPunch || type === "rebound";
  const isShot = type === "shot" || type === "save" || type === "goal" || isHeader || isKeeperAerialReaction;
  const isCross = type === "cross";
  const isRecovery = type === "recover";
  const isGroundDuel = type === "ground_duel" || type === "pass_interception" || type === "shot_block" || type === "second_ball" || type === "rebound" || type === "save" || type === "keeper_punch";
  const isProgression = isRecovery || type === "attack" || type === "carry" || type === "dribble" || type === "pass" || type === "pass_interception" || type === "second_ball" || type === "rebound" || type === "save" || type === "keeper_punch" || isCross;
  const isCounterTransition = ["recover", "pass_interception", "second_ball", "rebound", "save", "keeper_punch", "shot_block"].includes(type);
  const isStructuredPossession = ["pass", "carry", "dribble", "attack", "cross"].includes(type);
  const defending = scene.players.filter((player) => side !== 0 && ((player.home && side < 0) || (!player.home && side > 0)));
  const pressingPlayers = defending
    .filter((player) => player.role !== "keeper")
    .sort((a, b) => Math.hypot(a.root.x - targetX, a.root.y - targetY) - Math.hypot(b.root.x - targetX, b.root.y - targetY))
    .slice(0, 3);
  const pressingPlayer = pressingPlayers[0];
  const coverPlayer = pressingPlayers[1];
  const balancePlayer = pressingPlayers[2];
  const attackingTeam = scene.players.filter((player) => side !== 0 && ((player.home && side > 0) || (!player.home && side < 0)));
  const attackingForwards = attackingTeam
    .filter((player) => player.role === "attacker" && player.id !== eventPlayerId)
    .sort((a, b) => Math.hypot(a.root.x - targetX, a.root.y - targetY) - Math.hypot(b.root.x - targetX, b.root.y - targetY))
    .slice(0, 2);
  const attackingMidfielder = attackingTeam
    .filter((player) => player.role === "midfielder" && player.id !== eventPlayerId)
    .sort((a, b) => Math.hypot(a.root.x - targetX, a.root.y - targetY) - Math.hypot(b.root.x - targetX, b.root.y - targetY))[0];

  for (const player of scene.players) {
    // Keep the live position as the next event's starting point. Resetting to the
    // original formation here made every event pull all players backwards first.
    player.targetX = player.root.x;
    player.targetY = player.root.y;
    // Preserve the current facing between events; only moving/action players request a new heading.
    player.targetRotation = player.visual.rotation;
    player.sprintFactor = 1;
    player.aerialHeight = 0;
    player.aerialElapsed = 0;
    player.poseType = "idle";
    player.poseElapsed = 0;
    if (side === 0 || isRestart) continue;

    const isAttacking = (player.home && side > 0) || (!player.home && side < 0);
    const direction = player.home ? 1 : -1;
    const ballLane = Math.max(66, Math.min(HEIGHT - 66, targetY));
    const laneOffset = Math.max(-1, Math.min(1, (player.baseY - HEIGHT / 2) / 170));
    const isCarrier = Boolean(eventPlayerId && player.id === eventPlayerId);
    if ((type === "pass" || type === "cross") && receiverPlayerId && player.id === receiverPlayerId) {
      player.poseType = "receive";
    } else if (isCarrier && (type === "carry" || type === "dribble" || type === "attack")) {
      player.poseType = "dribble";
        player.targetRotation = getFacingRotation(player.root.x, player.root.y, targetX, targetY);
    } else if (isCarrier && type === "shot") {
      player.poseType = "shoot";
    } else if (isCarrier && (type === "header" || type === "header_goal" || type === "header_clearance")) {
      player.poseType = "header";
    } else if (isGroundDuel && isCarrier && (type === "pass_interception" || type === "shot_block")) {
      // These event types identify a disrupted carrier; show a brief stumble without changing match state.
      player.poseType = "stumble";
    } else if (isGroundDuel && (isCarrier || player === pressingPlayer)) {
      // Both participants brace for contact; this is a visual collision cue, not a result/possession decision.
      player.poseType = "contact";
    } else if (isRecovery && isCarrier) {
      player.poseType = "recover";
    }
    if ((isHeader && isAttacking && isCarrier) || (isClearance && isCarrier)) player.aerialHeight = 32;
    else if ((isHeader || isClearance) && !isAttacking && player === pressingPlayer) player.aerialHeight = 22;
    // Goal celebration: the scoring side reacts together instead of leaving the scorer isolated.
    else if (type === "goal" && isAttacking && (player.role === "attacker" || player.role === "midfielder")) {
      player.aerialHeight = player.role === "attacker" ? 19 : 12;
      const scorer = eventPlayerId ? scene.players.find((actor) => actor.id === eventPlayerId) : undefined;
      if (scorer && player.id !== scorer.id) {
        const celebrationLane = player.baseY < scorer.baseY ? -1 : 1;
        player.targetX = scorer.baseX - direction * (player.role === "attacker" ? 24 : 42);
        player.targetY = scorer.baseY + celebrationLane * (player.role === "attacker" ? 26 : 44);
        player.targetRotation = Math.atan2(scorer.baseX - player.baseX, -(scorer.baseY - player.baseY));
      }
    }

    if (isAttacking) {
      if (player.role === "attacker") {
        const forwardRank = attackingForwards.findIndex((actor) => actor.id === player.id);
        const supportRun = forwardRank === 0 ? 34 : forwardRank === 1 ? 8 : 0;
        const runDepth = (isCross ? 178 : isHeader ? 94 : isRecovery ? 68 : isShot ? 54 : type === "goal" ? 72 : isProgression ? 42 : 18) + supportRun;
        player.targetX += direction * runDepth;
        // During a cross, forwards attack near-post, central and far-post channels.
        const supportLane = isCross
          ? (laneOffset < -0.25 ? -66 : laneOffset > 0.25 ? 66 : 0)
          : laneOffset * (isShot ? 30 : 48);
        player.targetY = isCross
          ? Math.max(105, Math.min(HEIGHT - 105, ballLane + supportLane))
          : ballLane + supportLane;
        if (forwardRank === 0) {
          // First forward attacks the channel behind the defensive line.
          player.targetY = Math.max(82, Math.min(HEIGHT - 82, ballLane + (player.baseY < ballLane ? -48 : 48)));
        } else if (forwardRank === 1) {
          // Second forward stays a little deeper as a short passing option.
          player.targetX -= direction * 24;
          player.targetY = ballLane + (player.baseY < ballLane ? -18 : 18);
        }
      } else if (player.role === "midfielder") {
        player.targetX += direction * (isCross ? 112 : isRecovery ? 34 : isProgression ? 30 : 16);
        player.targetY += (ballLane - player.baseY) * (isCross ? 0.48 : isShot ? 0.2 : 0.32);
        if (player === attackingMidfielder && isProgression) {
          // A central midfielder offers a diagonal outlet behind the first line of pressure.
          player.targetX = targetX - direction * 48;
          player.targetY = ballLane + (player.baseY < ballLane ? -38 : 38);
        }
      } else if (player.role === "defender") {
        const isWideDefender = player.baseY < 150 || player.baseY > HEIGHT - 150;
        player.targetX += direction * (isWideDefender && isProgression ? (isRecovery ? 30 : 24) : isRecovery ? 12 : 5);
        player.targetY += (ballLane - player.baseY) * (isWideDefender ? 0.12 : 0.04);
      }

      if ((type === "pass" || type === "cross") && receiverPlayerId && player.id === receiverPlayerId) {
        const receiveX = Number.isFinite(receiverX) ? 18 + Math.max(0, Math.min(1, receiverX as number)) * (WIDTH - 36) : targetX;
        const receiveY = Number.isFinite(receiverY) ? 18 + Math.max(0, Math.min(1, receiverY as number)) * (HEIGHT - 36) : ballLane;
        player.targetX = receiveX - direction * 8;
        player.targetY = receiveY;
      } else if (isCarrier) {
        player.targetX = targetX - direction * (isHeader ? 28 : type === "shot" ? 5 : 15);
        player.targetY = ballLane;
        player.targetRotation = getFacingRotation(player.root.x, player.root.y, player.targetX, player.targetY);
      } else if ((type === "carry" || type === "dribble") && player.role === "attacker") {
        // One forward attacks the space behind the defence while the other stays available for a return pass.
        player.targetX += direction * (laneOffset > 0 ? 58 : 26);
      }
    } else {
      const compacting = Math.max(0, Math.min(1, 1 - Math.abs(player.baseY - ballLane) / 260));
      if (player.role === "defender") {
        player.targetX += direction * (isCross ? 82 : isShot ? 30 : 18);
        player.targetY += (ballLane - player.baseY) * (isCross ? 0.38 : 0.2);
      } else if (player.role === "midfielder") {
        player.targetX += direction * 13;
        player.targetY += (ballLane - player.baseY) * 0.18;
      } else if (player.role === "attacker") {
        player.targetX -= direction * 12;
        player.targetY += (HEIGHT / 2 - player.baseY) * 0.08;
      }
      if (player === pressingPlayer) {
        if (isGroundDuel) {
          player.targetX = targetX - direction * 16;
          player.targetY = ballLane + (player.baseY < ballLane ? -7 : 7);
          player.targetRotation = getFacingRotation(player.root.x, player.root.y, targetX, targetY);
        } else {
        // The closest opponent attacks the ball carrier immediately after possession changes.
        player.targetX = targetX - direction * (isRecovery ? 8 : 24);
        player.targetY = ballLane + (player.baseY < ballLane ? -18 : 18);
        player.targetRotation = getFacingRotation(player.root.x, player.root.y, targetX, targetY);
        }
      } else if (player === coverPlayer && isProgression) {
        // The second defender screens the central passing lane while the first player presses.
        player.targetX = targetX - direction * 62;
        player.targetY = ballLane + (player.baseY < ballLane ? -58 : 58);
        player.targetRotation = getFacingRotation(player.root.x, player.root.y, targetX, ballLane);
      } else if (player === balancePlayer && isProgression) {
        // The third defender balances the far side instead of joining the same press lane.
        player.targetX = targetX - direction * 104;
        player.targetY = ballLane + (player.baseY < ballLane ? 104 : -104);
        player.targetRotation = getFacingRotation(player.root.x, player.root.y, targetX, ballLane);
      } else {
        player.targetY += (HEIGHT / 2 - player.targetY) * compacting * 0.08;
      }
      if (isGroundDuel && isCarrier) {
        player.targetX = targetX - direction * 8;
        player.targetY = ballLane;
        player.targetRotation = getFacingRotation(player.root.x, player.root.y, targetX, targetY);
      }
    }

    if (!isAttacking && player.role === "defender" && player !== pressingPlayer && player !== coverPlayer && player !== balancePlayer) {
      // Back four shifts as a connected line with the ball while preserving its staggered shape.
      const lineShift = Math.max(-30, Math.min(36, (targetX - WIDTH / 2) * direction * 0.1));
      const lateralShift = Math.max(-24, Math.min(24, (ballLane - player.baseY) * 0.14));
      player.targetX = player.root.x + direction * lineShift;
      player.targetY = player.root.y + lateralShift;
      player.targetRotation = getFacingRotation(player.root.x, player.root.y, targetX, targetY);
    }

    if (isCounterTransition) {
      if (isAttacking) {
        player.sprintFactor = player.role === "attacker" ? 1.42 : player.role === "midfielder" ? 1.24 : 1.08;
        // First seconds after regaining possession: stretch the pitch and attack forward space.
        if (player.role === "attacker" && !isCarrier) {
          const wideChannel = player.baseY < HEIGHT / 2 ? -1 : 1;
          const forwardLane = player === attackingForwards[0] ? wideChannel * 54 : player === attackingForwards[1] ? -wideChannel * 34 : laneOffset * 26;
          player.targetX = player.baseX + direction * (player === attackingForwards[0] ? 112 : 76);
          player.targetY = Math.max(72, Math.min(HEIGHT - 72, ballLane + forwardLane));
        } else if (player.role === "midfielder") {
          // One runner supports beyond the ball; the next remains as a safe outlet.
          const supportRank = attackingTeam.filter((actor) => actor.role === "midfielder")
            .sort((a, b) => Math.hypot(a.root.x - targetX, a.root.y - targetY) - Math.hypot(b.root.x - targetX, b.root.y - targetY))
            .findIndex((actor) => actor.id === player.id);
          player.targetX = targetX - direction * (supportRank === 0 ? 34 : 92);
          player.targetY = ballLane + (player.baseY < ballLane ? -42 : 42);
        } else if (player.role === "defender") {
          // Keep a compact rest-defence platform instead of sending every defender forward.
          const isWideDefender = player.baseY < 150 || player.baseY > HEIGHT - 150;
          player.targetX = player.baseX + direction * (isWideDefender ? 22 : 8);
          player.targetY = player.baseY + (ballLane - player.baseY) * (isWideDefender ? 0.1 : 0.04);
        }
      } else {
        player.sprintFactor = player === pressingPlayer ? 1.32 : player.role === "defender" ? 1.22 : 1.14;
        // On losing possession, recover goal-side first; only the nearest player presses.
        if (player === pressingPlayer) {
          player.targetX = targetX - direction * 18;
          player.targetY = ballLane + (player.baseY < ballLane ? -10 : 10);
          player.targetRotation = getFacingRotation(player.root.x, player.root.y, targetX, targetY);
        } else if (player === coverPlayer) {
          player.targetX = player.baseX - direction * 22;
          player.targetY = HEIGHT / 2 + (player.baseY - HEIGHT / 2) * 0.48;
        } else if (player.role === "defender") {
          const ownGoalX = player.home ? 48 : WIDTH - 48;
          const retreatDepth = player.baseX < WIDTH / 2 ? 18 : 28;
          player.targetX = player.root.x - direction * retreatDepth;
          player.targetY = HEIGHT / 2 + (player.root.y - HEIGHT / 2) * 0.72;
          player.targetX = player.home ? Math.max(ownGoalX + 34, player.targetX) : Math.min(ownGoalX - 34, player.targetX);
        } else if (player.role === "midfielder") {
          player.targetX = player.root.x - direction * 34;
          player.targetY = HEIGHT / 2 + (player.root.y - HEIGHT / 2) * 0.62;
        } else if (player.role === "attacker") {
          // Forwards recover into a compact first screen, not all the way to the back line.
          player.targetX = player.root.x - direction * 18;
          player.targetY = HEIGHT / 2 + (player.root.y - HEIGHT / 2) * 0.78;
        }
      }
    } else if (isStructuredPossession && isAttacking) {
      // In settled possession, stagger midfield support and let only the wide defenders overlap.
      if (player.role === "midfielder") {
        const supportSide = player.baseY < HEIGHT / 2 ? -1 : 1;
        player.targetY = Math.max(68, Math.min(HEIGHT - 68, player.targetY + supportSide * 10));
      }
      if (player.role === "defender" && (player.baseY < 150 || player.baseY > HEIGHT - 150)) {
        player.targetX += direction * 12;
      }
    }

    if (player.role === "keeper" && (isShot || isCross || type === "attack" || isKeeperClaim || isKeeperPunch)) {
      const keeperDefendsHome = isKeeperClaim || isKeeperPunch ? side > 0 : side < 0;
      if (player.home === keeperDefendsHome) {
        const isTargetKeeper = Boolean(keeperPlayerId && player.id === keeperPlayerId);
        if (isShot && !isKeeperAerialReaction && type !== "goal" && (!keeperPlayerId || isTargetKeeper)) {
          player.poseType = "dive";
        }
        if (isKeeperAerialReaction && isTargetKeeper) {
          player.aerialHeight = isKeeperClaim ? 22 : 18;
          if (isKeeperClaim) player.poseType = "claim";
          else if (isKeeperPunch) player.poseType = "punch";
          else if (type === "header_save") player.poseType = "dive";
        }
        player.targetY = Math.max(205, Math.min(301, ballLane));
        // Step off the line to attack an aerial delivery, otherwise hold the goal line.
        player.targetX = isCross
          ? (player.home ? 104 : WIDTH - 104)
          : isKeeperAerialReaction && isTargetKeeper
            ? (player.home ? (isKeeperClaim || isKeeperPunch ? 112 : 64) : WIDTH - (isKeeperClaim || isKeeperPunch ? 112 : 64))
            : (player.home ? 48 : WIDTH - 48);
        // Goalkeepers lean and dive toward the shot lane, with a stronger response to low/high corners.
        const shotLaneOffset = ballLane - HEIGHT / 2;
        player.targetRotation = Math.max(-1.18, Math.min(1.18, shotLaneOffset / 82));
        if (isShot && !isKeeperAerialReaction && type !== "goal") {
          player.targetX += (player.home ? 1 : -1) * (Math.abs(shotLaneOffset) > 24 ? 9 : 3);
        }
      }
    }
    player.targetX = Math.max(38, Math.min(WIDTH - 38, player.targetX));
    player.targetY = Math.max(45, Math.min(HEIGHT - 45, player.targetY));
    // Face the direction of travel unless a duel or goalkeeper action already set a deliberate pose.
    const travelX = player.targetX - player.root.x;
    const travelY = player.targetY - player.root.y;
    if (Math.abs(player.targetRotation) < 0.01 && Math.hypot(travelX, travelY) > 22) {
      player.targetRotation = Math.atan2(travelX, -travelY);
    }
  }

  // Defenders move as a connected unit: gently align their depth while preserving
  // each player's lateral lane, so the back line does not look like isolated runners.
  if (side !== 0) {
    for (const home of [true, false]) {
      const line = scene.players.filter((player) => player.home === home && player.role === "defender");
      if (line.length > 1) {
        const lineDepth = line.reduce((sum, player) => sum + player.targetX, 0) / line.length;
        line.forEach((player) => {
          player.targetX += (lineDepth - player.targetX) * 0.16;
          player.targetY += (targetY - player.targetY) * 0.025;
        });
      }
    }
  }

  // Loose-ball moments trigger a real race: the nearest outfield players from
  // both teams accelerate toward the landing point while teammates hold shape.
  const isLooseBall = ["rebound", "save", "keeper_punch", "shot_block", "pass_interception", "second_ball", "ground_duel"].includes(type);
  if (isLooseBall && side !== 0) {
    for (const home of [true, false]) {
      const chasers = scene.players
        .filter((player) => player.home === home && player.role !== "keeper")
        .sort((a, b) => Math.hypot(a.baseX - targetX, a.baseY - targetY) - Math.hypot(b.baseX - targetX, b.baseY - targetY))
        .slice(0, 2);
      chasers.forEach((player, index) => {
        const lane = index === 0 ? -15 : 15;
        player.targetX = Math.max(38, Math.min(WIDTH - 38, targetX + (home ? -1 : 1) * (index === 0 ? 13 : 31)));
        player.targetY = Math.max(45, Math.min(HEIGHT - 45, targetY + lane));
        player.poseType = "recover";
        player.poseElapsed = 0;
        player.targetRotation = Math.atan2(targetX - player.baseX, -(targetY - player.baseY));
      });
    }
  }
}

function createPlayer(PIXI: typeof import("pixi.js"), home: boolean, number: number, x: number, y: number, role: PlayerActor["role"]) {
  const root = new PIXI.Container();
  const highlight = new PIXI.Graphics();
  highlight.circle(0, 0, 20).stroke({ color: 0xffe58a, width: 3, alpha: 0.98 });
  highlight.circle(0, 0, 25).stroke({ color: 0xffffff, width: 1, alpha: 0.58 });
  highlight.visible = false;
  root.addChild(highlight);
  const color = role === "keeper" ? KEEPER : home ? HOME : AWAY;
  const trim = home ? 0xd9f4ff : 0xffe1dc;
  const shadow = new PIXI.Graphics();
  shadow.ellipse(0, 17, 12, 5).fill({ color: 0x06150f, alpha: 0.48 });
  root.addChild(shadow);

  // Compact top-down footballer silhouette: head, shoulders, shirt, shorts and boots.
  const body = new PIXI.Graphics();
  body.ellipse(0, -12, 5.2, 5.8).fill({ color: 0xe9bd98 }).stroke({ color: 0x432d24, width: 1.1, alpha: 0.85 });
  body.roundRect(-8, -7, 16, 18, 5).fill({ color }).stroke({ color: 0xffffff, width: 1.6, alpha: 0.95 });
  body.roundRect(-2, -6, 4, 16, 1.5).fill({ color: trim, alpha: 0.9 });
  body.moveTo(-7, -3).lineTo(-12, 5).stroke({ color, width: 4, cap: "round" });
  body.moveTo(7, -3).lineTo(12, 5).stroke({ color, width: 4, cap: "round" });
  body.roundRect(-7, 9, 14, 8, 2).fill({ color: 0x14251f }).stroke({ color: 0xffffff, width: 0.8, alpha: 0.55 });
  const leftLeg = new PIXI.Container();
  leftLeg.position.set(-4, 15);
  const leftLimb = new PIXI.Graphics();
  leftLimb.moveTo(0, 0).lineTo(-1, 8).stroke({ color: 0xe7e9e4, width: 3.2, cap: "round" });
  leftLimb.moveTo(-1, 8).lineTo(-4, 10).stroke({ color: 0x17221c, width: 3.2, cap: "round" });
  leftLeg.addChild(leftLimb);
  const rightLeg = new PIXI.Container();
  rightLeg.position.set(4, 15);
  const rightLimb = new PIXI.Graphics();
  rightLimb.moveTo(0, 0).lineTo(1, 8).stroke({ color: 0xe7e9e4, width: 3.2, cap: "round" });
  rightLimb.moveTo(1, 8).lineTo(4, 10).stroke({ color: 0x17221c, width: 3.2, cap: "round" });
  rightLeg.addChild(rightLimb);
  const leftArm = new PIXI.Container();
  leftArm.position.set(-7, -3);
  const leftArmShape = new PIXI.Graphics();
  leftArmShape.moveTo(0, 0).lineTo(-5, 8).stroke({ color, width: 3.4, cap: "round" });
  leftArm.addChild(leftArmShape);
  const rightArm = new PIXI.Container();
  rightArm.position.set(7, -3);
  const rightArmShape = new PIXI.Graphics();
  rightArmShape.moveTo(0, 0).lineTo(5, 8).stroke({ color, width: 3.4, cap: "round" });
  rightArm.addChild(rightArmShape);
  const visual = new PIXI.Container();
  visual.addChild(leftLeg, rightLeg, leftArm, rightArm, body);
  root.addChild(visual);

  const numberText = new PIXI.Text({
    text: String(number),
    style: { fontFamily: "Arial", fontSize: 7, fontWeight: "900", fill: role === "keeper" ? 0x3a2a08 : home ? 0x092b42 : 0x4b1714 },
  });
  numberText.anchor.set(0.5);
  numberText.position.set(0, 1);
  root.addChild(numberText);
  root.position.set(x, y);
  return { root, visual, highlight, shadow, leftLeg, rightLeg, leftArm, rightArm };
}

export default function MatchPitchCanvas({ homeName, awayName, eventIndex, eventType, eventTeamName, eventTeamSide, eventPlayerId, receiverPlayerId, keeperPlayerId, receiverX, receiverY, lineups, eventX, eventY, ballPath, minute }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const latestEventRef = useRef({ homeName, awayName, eventIndex, eventType, eventTeamName, eventTeamSide, eventPlayerId, receiverPlayerId, keeperPlayerId, receiverX, receiverY, lineups, eventX, eventY, ballPath });
  latestEventRef.current = { homeName, awayName, eventIndex, eventType, eventTeamName, eventTeamSide, eventPlayerId, receiverPlayerId, keeperPlayerId, receiverX, receiverY, lineups, eventX, eventY, ballPath };
  const sceneRef = useRef<Scene | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    let app: Application | null = null;

    void import("pixi.js").then(async (PIXI) => {
      if (disposed || !hostRef.current) return;
      app = new PIXI.Application();
      await app.init({
        width: WIDTH,
        height: HEIGHT,
        background: FIELD,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        powerPreference: "low-power",
      });
      if (disposed || !hostRef.current) {
        app.destroy();
        return;
      }

      const stage = app.stage;

      // Night-stadium perimeter and restrained floodlight glow, drawn behind the pitch.
      const stadium = new PIXI.Graphics();
      stadium.rect(0, 0, WIDTH, HEIGHT).fill({ color: 0x071b19 });
      stadium.rect(0, 0, WIDTH, 18).fill({ color: 0x102c29 });
      stadium.rect(0, HEIGHT - 18, WIDTH, 18).fill({ color: 0x102c29 });
      stadium.rect(0, 18, 18, HEIGHT - 36).fill({ color: 0x102c29 });
      stadium.rect(WIDTH - 18, 18, 18, HEIGHT - 36).fill({ color: 0x102c29 });
      for (let i = 0; i < 104; i += 1) {
        const x = 25 + i * 8.25;
        const tint = i % 4 === 0 ? 0xffd98a : i % 3 === 0 ? 0xd8efff : 0x8db8a7;
        stadium.circle(x, 8 + (i % 3) * 2, 1.35).fill({ color: tint, alpha: 0.8 });
        stadium.circle(x, HEIGHT - 8 - (i % 3) * 2, 1.35).fill({ color: tint, alpha: 0.8 });
      }
      for (const x of [30, WIDTH - 30]) {
        stadium.roundRect(x - 9, 20, 18, 4, 2).fill({ color: 0xe7f5ff, alpha: 0.95 });
        stadium.roundRect(x - 9, HEIGHT - 24, 18, 4, 2).fill({ color: 0xe7f5ff, alpha: 0.95 });
        stadium.circle(x, 22, 18).fill({ color: 0xb9e8ff, alpha: 0.055 });
        stadium.circle(x, HEIGHT - 22, 18).fill({ color: 0xb9e8ff, alpha: 0.055 });
      }
      stage.addChild(stadium);
      const crowdLights = new PIXI.Graphics();
      for (let i = 0; i < 52; i += 1) {
        const x = 34 + i * 16.3;
        crowdLights.circle(x, 13 + (i % 2) * 2, 1.5).fill({ color: i % 4 === 0 ? 0xffe6a3 : 0xd8f4e8, alpha: 0.9 });
        crowdLights.circle(x, HEIGHT - 13 - (i % 2) * 2, 1.5).fill({ color: i % 5 === 0 ? 0xffe6a3 : 0xd8f4e8, alpha: 0.85 });
      }
      stage.addChild(crowdLights);

      const turf = new PIXI.Graphics();
      turf.rect(0, 0, WIDTH, HEIGHT).fill({ color: FIELD });
      for (let i = 0; i < 10; i += 1) {
        turf.rect(i * 90, 0, 45, HEIGHT).fill({ color: i % 2 === 0 ? 0x1b754b : FIELD, alpha: 0.55 });
      }
      stage.addChild(turf);

      const lines = new PIXI.Graphics();
      lines.rect(18, 18, WIDTH - 36, HEIGHT - 36).stroke({ color: 0xe9fff2, width: 3, alpha: 0.82 });
      lines.moveTo(WIDTH / 2, 18).lineTo(WIDTH / 2, HEIGHT - 18).stroke({ color: 0xe9fff2, width: 3, alpha: 0.82 });
      lines.circle(WIDTH / 2, HEIGHT / 2, 76).stroke({ color: 0xe9fff2, width: 3, alpha: 0.82 });
      lines.circle(WIDTH / 2, HEIGHT / 2, 4).fill({ color: 0xe9fff2 });
      lines.rect(18, 142, 128, 222).stroke({ color: 0xe9fff2, width: 3, alpha: 0.82 });
      lines.rect(18, 198, 52, 110).stroke({ color: 0xe9fff2, width: 3, alpha: 0.82 });
      lines.rect(WIDTH - 146, 142, 128, 222).stroke({ color: 0xe9fff2, width: 3, alpha: 0.82 });
      lines.rect(WIDTH - 70, 198, 52, 110).stroke({ color: 0xe9fff2, width: 3, alpha: 0.82 });
      lines.circle(112, HEIGHT / 2, 3).fill({ color: 0xe9fff2 });
      lines.circle(WIDTH - 112, HEIGHT / 2, 3).fill({ color: 0xe9fff2 });
      lines.arc(146, HEIGHT / 2, 48, -Math.PI / 2, Math.PI / 2).stroke({ color: 0xe9fff2, width: 2, alpha: 0.75 });
      lines.arc(WIDTH - 146, HEIGHT / 2, 48, Math.PI / 2, -Math.PI / 2).stroke({ color: 0xe9fff2, width: 2, alpha: 0.75 });
      stage.addChild(lines);

      const goals = new PIXI.Graphics();
      goals.rect(3, 211, 16, 84).fill({ color: 0xeaf5ff, alpha: 0.85 });
      goals.rect(WIDTH - 19, 211, 16, 84).fill({ color: 0xeaf5ff, alpha: 0.85 });
      goals.rect(2, 208, 18, 90).stroke({ color: 0xffffff, width: 2, alpha: 0.65 });
      goals.rect(WIDTH - 20, 208, 18, 90).stroke({ color: 0xffffff, width: 2, alpha: 0.65 });
      // Fine net lattice makes both goals read as 3D goal mouths at this camera angle.
      for (let y = 216; y <= 290; y += 12) {
        goals.moveTo(4, y).lineTo(17, y).stroke({ color: 0xffffff, width: 0.8, alpha: 0.42 });
        goals.moveTo(WIDTH - 17, y).lineTo(WIDTH - 4, y).stroke({ color: 0xffffff, width: 0.8, alpha: 0.42 });
      }
      for (let x = 7; x <= 16; x += 5) {
        goals.moveTo(x, 211).lineTo(x, 295).stroke({ color: 0xffffff, width: 0.7, alpha: 0.34 });
        goals.moveTo(WIDTH - x, 211).lineTo(WIDTH - x, 295).stroke({ color: 0xffffff, width: 0.7, alpha: 0.34 });
      }
      stage.addChild(goals);

      const players: PlayerActor[] = [];
      for (const home of [true, false]) {
        const lineup = (home ? latestEventRef.current.lineups?.home : latestEventRef.current.lineups?.away) ?? [];
        if (lineup.length) {
          const ordered = [...lineup].sort((a, b) => a.slotNo - b.slotNo);
          const roleCounts = ordered.reduce<Record<PlayerActor["role"], number>>((counts, player) => {
            const role = getPlayerRole(player.position);
            counts[role] += 1;
            return counts;
          }, { keeper: 0, defender: 0, midfielder: 0, attacker: 0 });
          const roleIndexes: Record<PlayerActor["role"], number> = { keeper: 0, defender: 0, midfielder: 0, attacker: 0 };
          const formation = home
            ? latestEventRef.current.lineups?.homeFormation
            : latestEventRef.current.lineups?.awayFormation;
          ordered.forEach((player, index) => {
            const role = getPlayerRole(player.position);
            const point = getPlayerFormationPoint(player.position, roleIndexes[role], roleCounts[role], formation);
            roleIndexes[role] += 1;
            const x = home ? point.x : WIDTH - point.x;
            const created = createPlayer(PIXI, home, index + 1, x, point.y, role);
            stage.addChild(created.root);
            players.push({ id: player.id, root: created.root, visual: created.visual, highlight: created.highlight, shadow: created.shadow, leftLeg: created.leftLeg, rightLeg: created.rightLeg, leftArm: created.leftArm, rightArm: created.rightArm, home, role, baseX: x, baseY: point.y, targetX: x, targetY: point.y, targetRotation: 0, velocityX: 0, velocityY: 0, sprintFactor: 1, aerialHeight: 0, aerialElapsed: 0, poseType: "idle", poseElapsed: 0 });
          });
        } else {
          HOME_FORMATION.forEach(([baseX, baseY], index) => {
            const x = home ? baseX : WIDTH - baseX;
            const role: PlayerActor["role"] = index === 0 ? "keeper" : index <= 4 ? "defender" : index <= 7 ? "midfielder" : "attacker";
            const created = createPlayer(PIXI, home, index + 1, x, baseY, role);
            stage.addChild(created.root);
            players.push({ id: `${home ? "home" : "away"}-fallback-${index + 1}`, root: created.root, visual: created.visual, highlight: created.highlight, shadow: created.shadow, leftLeg: created.leftLeg, rightLeg: created.rightLeg, leftArm: created.leftArm, rightArm: created.rightArm, home, role, baseX: x, baseY, targetX: x, targetY: baseY, targetRotation: 0, velocityX: 0, velocityY: 0, sprintFactor: 1, aerialHeight: 0, aerialElapsed: 0, poseType: "idle", poseElapsed: 0 });
          });
        }
      }

      const ballShadow = new PIXI.Graphics();
      ballShadow.ellipse(0, 0, 10, 4).fill({ color: 0x07150e, alpha: 0.42 });
      ballShadow.position.set(WIDTH / 2, HEIGHT / 2 + 5);
      stage.addChild(ballShadow);

      const ball = new PIXI.Graphics();
      ball.circle(0, 0, 9).fill({ color: 0xffffff }).stroke({ color: 0x18251e, width: 2 });
      ball.circle(-2, -2, 3).fill({ color: 0x17221c });
      ball.position.set(WIDTH / 2, HEIGHT / 2);
      stage.addChild(ball);

      const impact = new PIXI.Graphics();
      impact.circle(0, 0, 15).stroke({ color: 0xdff7ff, width: 4, alpha: 0.95 });
      impact.circle(0, 0, 28).stroke({ color: 0x8de6bd, width: 2, alpha: 0.75 });
      for (let i = 0; i < 8; i += 1) {
        const angle = (Math.PI * 2 * i) / 8;
        impact.moveTo(Math.cos(angle) * 32, Math.sin(angle) * 32)
          .lineTo(Math.cos(angle) * 45, Math.sin(angle) * 45)
          .stroke({ color: 0xffffff, width: 2, alpha: 0.8 });
      }
      impact.alpha = 0;
      stage.addChild(impact);

      const celebration = new PIXI.Graphics();
      celebration.circle(0, 0, 34).stroke({ color: 0xffe28a, width: 5, alpha: 0.95 });
      celebration.circle(0, 0, 52).stroke({ color: 0xffffff, width: 2, alpha: 0.7 });
      for (let i = 0; i < 12; i += 1) {
        const angle = (Math.PI * 2 * i) / 12;
        const inner = 39;
        const outer = i % 2 === 0 ? 66 : 58;
        celebration.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner)
          .lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer)
          .stroke({ color: i % 2 === 0 ? 0xffe28a : 0xffffff, width: 2.5, alpha: 0.85 });
        celebration.circle(Math.cos(angle) * (outer + 7), Math.sin(angle) * (outer + 7), 2.2)
          .fill({ color: i % 3 === 0 ? 0x8de6bd : 0xffe28a, alpha: 0.95 });
      }
      celebration.alpha = 0;
      stage.addChild(celebration);

      hostRef.current.replaceChildren(app.canvas);
      app.canvas.setAttribute("aria-hidden", "true");
      app.canvas.style.width = "100%";
      app.canvas.style.height = "100%";
      app.canvas.style.display = "block";
      app.canvas.style.borderRadius = "18px";

      const latest = latestEventRef.current;
      const side = getEventSide(latest.eventTeamName, latest.homeName, latest.awayName, latest.eventTeamSide);
      const target = getEventTarget(latest.eventIndex, latest.eventType, side, latest.eventX, latest.eventY);
      const scene: Scene = {
        app, ball, ballShadow, players,
        ballFromX: WIDTH / 2, ballFromY: HEIGHT / 2,
        ballTargetX: target.x, ballTargetY: target.y,
        ballWaypoints: [{ x: target.x, y: target.y }],
        ballProgress: 1, ballDuration: target.duration, ballArc: target.arc,
        eventType: latest.eventType,
        eventPlayerId: latest.eventPlayerId ?? null,
        receiverPlayerId: latest.receiverPlayerId ?? null,
        keeperPlayerId: latest.keeperPlayerId ?? null,
        receiveControlProgress: 0,
        celebration,
        celebrationProgress: 1,
        impact,
        impactProgress: 1,
        crowdLights,
      };
      movePlayers(scene, latest.eventType, side, target.x, target.y, latest.eventPlayerId, latest.receiverPlayerId, latest.receiverX, latest.receiverY, latest.keeperPlayerId);
      players.forEach((player) => { player.highlight.visible = Boolean(latest.eventPlayerId && player.id === latest.eventPlayerId); });
      sceneRef.current = scene;
      setReady(true);

      let elapsed = 0;
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      app.ticker.add((ticker) => {
        elapsed += ticker.deltaMS / 1000;
        const current = sceneRef.current;
        if (!current) return;
        const step = reducedMotion ? 1 : Math.min(1, ticker.deltaMS / 300);
        current.players.forEach((player) => {
          const poseActive = !reducedMotion && player.poseType !== "idle";
          if (poseActive) player.poseElapsed += ticker.deltaMS / 1000;
          const poseDuration = player.poseType === "dive" ? 0.72 : player.poseType === "claim" ? 0.68 : player.poseType === "punch" ? 0.54 : player.poseType === "header" ? 0.62 : player.poseType === "shoot" ? 0.52 : player.poseType === "receive" ? 0.56 : player.poseType === "contact" ? 0.7 : player.poseType === "stumble" ? 0.96 : player.poseType === "recover" ? 0.58 : 0.46;
          const poseProgress = poseActive ? Math.min(1, player.poseElapsed / poseDuration) : 1;
          const posePulse = poseActive ? Math.sin(poseProgress * Math.PI) : 0;
          const diveDirection = player.targetY < HEIGHT / 2 ? -1 : 1;
          const diveReach = player.poseType === "dive" ? posePulse : 0;
          const tackleVectorX = player.targetX - player.baseX;
          const tackleVectorY = player.targetY - player.baseY;
          const tackleVectorLength = Math.max(1, Math.hypot(tackleVectorX, tackleVectorY));
          const tackleLunge = player.poseType === "tackle" ? posePulse * 12 : 0;
          // Brief counter-movement gives both duel participants a readable body-contact reaction.
          const contactRecoil = player.poseType === "contact" ? posePulse * 7 : 0;
          const stumbleDrop = player.poseType === "stumble" ? posePulse * 5 : 0;
          const visualTargetX = player.targetX
            + (player.poseType === "dive" ? (player.home ? 1 : -1) * diveReach * 17 : 0)
            + (tackleVectorX / tackleVectorLength) * (tackleLunge - contactRecoil - stumbleDrop);
          const visualTargetY = player.targetY
            + (player.poseType === "dive" ? diveDirection * diveReach * 8 : 0)
            + (tackleVectorY / tackleVectorLength) * (tackleLunge - contactRecoil + stumbleDrop * 0.35);
          const aerialProgress = player.aerialHeight > 0 && !reducedMotion
            ? Math.min(1, (player.aerialElapsed += ticker.deltaMS / 1000) / 0.72)
            : 1;
          const aerialLift = player.aerialHeight > 0 && !reducedMotion ? Math.sin(aerialProgress * Math.PI) * player.aerialHeight : 0;
          const movementTargetY = visualTargetY - aerialLift;
          const deltaX = visualTargetX - player.root.x;
          const deltaY = movementTargetY - player.root.y;
          const distance = Math.hypot(deltaX, deltaY);
          const movement = Math.min(1, distance / 34);
          const dt = Math.min(0.05, ticker.deltaMS / 1000);
          const maxSpeed = (player.role === "keeper" ? 190 : player.role === "defender" ? 245 : player.role === "midfielder" ? 275 : 300) * player.sprintFactor;
          const acceleration = 920 * player.sprintFactor;
          if (reducedMotion) {
            player.root.x = visualTargetX;
            player.root.y = movementTargetY;
            player.velocityX = 0;
            player.velocityY = 0;
          } else if (distance < 1.5 && Math.hypot(player.velocityX, player.velocityY) < 8) {
            player.root.x = visualTargetX;
            player.root.y = visualTargetY;
            player.velocityX = 0;
            player.velocityY = 0;
          } else {
            // Brake according to stopping distance, then cap the final displacement.
            // This prevents overshoot/reversal jitter when event targets change rapidly.
            const brakingSpeed = Math.sqrt(Math.max(0, 2 * acceleration * distance));
            const desiredSpeed = Math.min(maxSpeed, brakingSpeed);
            const desiredVelocityX = distance > 0.001 ? (deltaX / distance) * desiredSpeed : 0;
            const desiredVelocityY = distance > 0.001 ? (deltaY / distance) * desiredSpeed : 0;
            const velocityDeltaX = desiredVelocityX - player.velocityX;
            const velocityDeltaY = desiredVelocityY - player.velocityY;
            const velocityDelta = Math.hypot(velocityDeltaX, velocityDeltaY);
            const velocityStep = Math.min(1, (acceleration * dt) / Math.max(1, velocityDelta));
            player.velocityX += velocityDeltaX * velocityStep;
            player.velocityY += velocityDeltaY * velocityStep;
            const stepX = player.velocityX * dt;
            const stepY = player.velocityY * dt;
            const stepLength = Math.hypot(stepX, stepY);
            if (stepLength >= distance && distance > 0) {
              player.root.x = visualTargetX;
              player.root.y = movementTargetY;
              player.velocityX = 0;
              player.velocityY = 0;
            } else {
              player.root.x += stepX;
              player.root.y += stepY;
            }
          }
          const diveLean = player.poseType === "dive" ? diveDirection * posePulse * 0.58 : 0;
          const stumbleLean = player.poseType === "stumble" ? Math.sin(poseProgress * Math.PI) * (player.targetX >= player.baseX ? 1 : -1) * 0.62 : 0;
          const stumbleRebalance = player.poseType === "stumble" && poseProgress > 0.58 ? (poseProgress - 0.58) * -0.5 : 0;
          const recoveryLean = player.poseType === "recover" ? -posePulse * 0.16 : 0;
          player.visual.rotation = approachAngle(player.visual.rotation, player.targetRotation + diveLean + stumbleLean + stumbleRebalance + recoveryLean, Math.min(1, step * 1.8));
          // Alternating leg swing follows actual player displacement; idle players keep a natural stance.
          const poseStrideBoost = player.poseType === "dribble" ? 1.55 : player.poseType === "tackle" ? 1.2 : 1;
          const stride = reducedMotion ? 0 : Math.sin(elapsed * (player.role === "keeper" ? 11 : 17) + (player.home ? 0 : Math.PI)) * movement * (player.role === "keeper" ? 0.28 : 0.58) * poseStrideBoost;
          const receiveBrace = player.poseType === "receive" ? posePulse * 0.42 : 0;
          const shootFollowThrough = player.poseType === "shoot" ? posePulse : 0;
          const diveArmReach = player.poseType === "dive" ? diveReach * 0.92 : 0;
          const claimReach = player.poseType === "claim" ? posePulse : 0;
          const punchReach = player.poseType === "punch" ? posePulse : 0;
          const headerReach = player.poseType === "header" ? posePulse : 0;
          const tackleReach = player.poseType === "tackle" ? posePulse * 0.62 : 0;
          const contactBrace = player.poseType === "contact" ? posePulse * 0.58 : 0;
          const stumbleBrace = player.poseType === "stumble" ? posePulse * 0.85 : 0;
          const recoveryReach = player.poseType === "recover" ? posePulse * 0.72 : 0;
          const stumbleArmSpread = player.poseType === "stumble" ? stumbleBrace * 0.82 : 0;
          const recoveryArmDrive = player.poseType === "recover" ? recoveryReach * 0.55 : 0;
          player.leftLeg.rotation += (stride + tackleReach * 0.55 + shootFollowThrough * 0.72 - contactBrace * 0.3 - stumbleBrace * 0.38 - player.leftLeg.rotation) * Math.min(1, step * 2.4);
          player.rightLeg.rotation += (-stride - tackleReach * 0.3 - shootFollowThrough * 0.34 + contactBrace * 0.3 + stumbleBrace * 0.38 - player.rightLeg.rotation) * Math.min(1, step * 2.4);
          player.leftArm.rotation += (-stride * 0.72 - receiveBrace - tackleReach - recoveryReach - contactBrace - stumbleArmSpread - recoveryArmDrive - diveArmReach - claimReach * 0.95 - punchReach * 0.25 - headerReach * 0.5 - player.leftArm.rotation) * Math.min(1, step * 2.1);
          player.rightArm.rotation += (stride * 0.72 + receiveBrace + tackleReach * 0.6 + contactBrace + stumbleArmSpread + recoveryArmDrive + diveArmReach + claimReach * 0.95 + punchReach * 0.9 + headerReach * 0.5 - player.rightArm.rotation) * Math.min(1, step * 2.1);
          const idleSway = !poseActive && !reducedMotion ? Math.sin(elapsed * 2.4 + player.baseX * 0.03 + player.baseY * 0.02) * 0.012 : 0;
          const diveSquash = player.poseType === "dive" ? posePulse : 0;
          const shotFollowThroughSquash = player.poseType === "shoot" ? shootFollowThrough : 0;
          const aerialAction = Math.max(claimReach, punchReach, headerReach);
          const receiveCrouch = player.poseType === "receive" ? posePulse : 0;
          const stumbleSquash = player.poseType === "stumble" ? stumbleBrace : 0;
          player.visual.scale.set(
            (1 + aerialLift / 180) * (1 + idleSway + diveSquash * 0.72 + shotFollowThroughSquash * 0.16 + aerialAction * 0.12 + tackleReach * 0.12 + contactBrace * 0.1 + stumbleSquash * 0.16),
            (1 + aerialLift / 180) * (1 - idleSway + idleSway * 0.35 - diveSquash * 0.58 - shotFollowThroughSquash * 0.12 - aerialAction * 0.08 - receiveCrouch * 0.14 - tackleReach * 0.1 - contactBrace * 0.07 - stumbleSquash * 0.32),
          );
          player.shadow.y = 10 + aerialLift;
          player.shadow.scale.set(Math.max(0.45, 1 - aerialLift / 75), 1);
          if (player.highlight.visible) player.highlight.scale.set(1 + Math.sin(elapsed * 7) * 0.08);
        });
        if (current.ballProgress < 1) {
          current.ballProgress = Math.min(1, current.ballProgress + ticker.deltaMS / current.ballDuration);
          const progress = current.ballProgress;
          const waypoints = current.ballWaypoints.length ? current.ballWaypoints : [{ x: current.ballTargetX, y: current.ballTargetY }];
          const segmentPosition = progress * waypoints.length;
          const segmentIndex = Math.min(waypoints.length - 1, Math.floor(segmentPosition));
          const segmentProgress = segmentIndex === waypoints.length - 1 ? 1 : segmentPosition - segmentIndex;
          const from = segmentIndex === 0 ? { x: current.ballFromX, y: current.ballFromY } : waypoints[segmentIndex - 1];
          const to = waypoints[segmentIndex];
          const eased = segmentProgress * segmentProgress * (3 - 2 * segmentProgress);
          current.ball.x = from.x + (to.x - from.x) * eased;
          const flightHeight = Math.sin(segmentProgress * Math.PI) * current.ballArc;
          const looseBounce = ["rebound", "second_ball", "keeper_punch", "save"].includes(current.eventType)
            ? Math.abs(Math.sin(elapsed * 13)) * 8 * (1 - progress * 0.55)
            : 0;
          current.ball.y = from.y + (to.y - from.y) * eased - flightHeight - looseBounce;
          current.ball.rotation += ticker.deltaMS * (current.eventType === "cross" || current.eventType === "shot" ? 0.012 : 0.007);
          current.ballShadow.position.set(current.ball.x, current.ball.y + flightHeight + looseBounce + 5);
          current.ballShadow.scale.set(1 - Math.min(0.55, (flightHeight + looseBounce) / 150));
          current.ballShadow.alpha = Math.max(0.16, 0.42 - (flightHeight + looseBounce) / 180);
        }
        if (current.ballProgress >= 1) {
          current.ballShadow.position.set(current.ball.x, current.ball.y + 5);
          current.ballShadow.scale.set(1);
          current.ballShadow.alpha = 0.42;
        }
        if (current.eventType === "keeper_claim" && current.keeperPlayerId && current.ballProgress >= 0.88 && !reducedMotion) {
          const keeper = current.players.find((player) => player.id === current.keeperPlayerId);
          if (keeper) {
            current.ball.x += (keeper.root.x + (keeper.home ? 9 : -9) - current.ball.x) * 0.24;
            current.ball.y += (keeper.root.y - 2 - current.ball.y) * 0.24;
            current.ball.scale.set(0.82);
          }
        }
        if ((current.eventType === "pass" || current.eventType === "cross") && current.receiverPlayerId && current.ballProgress >= 0.9 && !reducedMotion) {
          const receiver = current.players.find((player) => player.id === current.receiverPlayerId);
          if (receiver) {
            current.receiveControlProgress = Math.min(1, current.receiveControlProgress + ticker.deltaMS / 260);
            const control = current.receiveControlProgress;
            const settle = control * control * (3 - 2 * control);
            const footOffset = receiver.home ? 13 : -13;
            const touchPulse = Math.sin(elapsed * 10) * (1 - settle) * 2.2;
            current.ball.x += (receiver.root.x + footOffset - current.ball.x) * (0.12 + settle * 0.22);
            current.ball.y += (receiver.root.y + 13 + touchPulse - current.ball.y) * (0.12 + settle * 0.22);
          }
        }
        if (["recover", "attack", "carry", "dribble"].includes(current.eventType) && current.eventPlayerId) {
          const carrier = current.players.find((player) => player.id === current.eventPlayerId);
          if (carrier) {
            const travelX = carrier.targetX - carrier.root.x;
            const travelY = carrier.targetY - carrier.root.y;
            const travelLength = Math.max(1, Math.hypot(travelX, travelY));
            const directionX = travelX / travelLength;
            const directionY = travelY / travelLength;
            const touchPhase = Math.sin(elapsed * 12);
            const forwardTouch = 18 + Math.max(0, touchPhase) * 9;
            const lateralTouch = Math.cos(elapsed * 6) * 3.2;
            const targetBallX = carrier.root.x + directionX * forwardTouch - directionY * lateralTouch;
            const targetBallY = carrier.root.y + 13 + directionY * forwardTouch + directionX * lateralTouch;
            current.ball.x += (targetBallX - current.ball.x) * 0.22;
            current.ball.y += (targetBallY - current.ball.y) * 0.22;
            current.ballShadow.position.set(current.ball.x, current.ball.y + 5);
            current.ballShadow.alpha = 0.42;
            current.ballShadow.scale.set(1);
          }
        }
        const isLooseBallMoment = ["rebound", "save", "keeper_punch", "shot_block", "pass_interception", "second_ball", "ground_duel"].includes(current.eventType);
        const crowdExcitement = current.eventType === "goal" ? 0.2 : isLooseBallMoment ? 0.14 : ["shot", "header", "header_save", "cross"].includes(current.eventType) ? 0.11 : 0;
        current.crowdLights.alpha = 0.76 + Math.sin(elapsed * 2.2) * 0.12 + crowdExcitement * (0.5 + Math.max(0, Math.sin(elapsed * (current.eventType === "goal" ? 9 : 5))));
        const pulse = current.eventType === "goal" ? 0.11 : isLooseBallMoment ? 0.075 : 0.035;
        current.ball.scale.set(1 + Math.sin(elapsed * (current.eventType === "goal" ? 12 : 7)) * pulse);
        if (current.celebrationProgress < 1) {
          current.celebrationProgress = Math.min(1, current.celebrationProgress + ticker.deltaMS / 1650);
          const progress = current.celebrationProgress;
          current.celebration.alpha = (1 - progress) * (0.92 + Math.sin(elapsed * 18) * 0.08);
          current.celebration.scale.set(0.55 + progress * 1.9);
        }
        if (current.impactProgress < 1) {
          current.impactProgress = Math.min(1, current.impactProgress + ticker.deltaMS / 620);
          const progress = current.impactProgress;
          current.impact.alpha = (1 - progress) * 0.9;
          current.impact.scale.set(0.55 + progress * 1.35);
        }
      });
    }).catch(() => {
      if (!disposed) setFailed(true);
    });

    return () => {
      disposed = true;
      sceneRef.current = null;
      if (app) app.destroy();
    };
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const side = getEventSide(eventTeamName, homeName, awayName, eventTeamSide);
    const target = getEventTarget(eventIndex, eventType, side, eventX, eventY);
    scene.ballFromX = scene.ball.x;
    scene.ballFromY = scene.ball.y;
    scene.ballTargetX = target.x;
    scene.ballTargetY = target.y;
    const path = (ballPath ?? []).filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
    scene.ballWaypoints = path.length
      ? path.map((point) => ({
          x: 18 + Math.max(0, Math.min(1, point.x)) * (WIDTH - 36),
          y: 18 + Math.max(0, Math.min(1, point.y)) * (HEIGHT - 36),
        }))
      : [{ x: target.x, y: target.y }];
    scene.ballProgress = 0;
    scene.ballDuration = target.duration;
    scene.ballArc = target.arc;
    scene.eventType = eventType;
    scene.eventPlayerId = eventPlayerId ?? null;
    scene.receiverPlayerId = receiverPlayerId ?? null;
    scene.keeperPlayerId = keeperPlayerId ?? null;
    scene.receiveControlProgress = 0;
    scene.players.forEach((player) => { player.poseType = "idle"; player.poseElapsed = 0; });
    scene.celebration.alpha = 0;
    scene.celebrationProgress = 1;
    scene.impact.alpha = 0;
    scene.impactProgress = 1;
    const isImpactEvent = ["save", "shot_block", "header_save", "keeper_claim", "keeper_punch", "rebound", "header", "shot", "ground_duel", "pass_interception", "second_ball"].includes(eventType);
    if (isImpactEvent && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      scene.impact.position.set(target.x, target.y);
      scene.impact.scale.set(0.55);
      scene.impact.alpha = 0.9;
      scene.impactProgress = 0;
    }
    if (eventType === "goal") {
      scene.celebration.position.set(side > 0 ? WIDTH - 70 : 70, target.y);
      scene.celebration.scale.set(0.65);
      scene.celebration.alpha = 1;
      scene.celebrationProgress = 0;
    }
    movePlayers(scene, eventType, side, target.x, target.y, eventPlayerId, receiverPlayerId, receiverX, receiverY, keeperPlayerId);
    if (["recover", "attack", "carry", "dribble"].includes(eventType) && eventPlayerId) {
      const carrier = scene.players.find((player) => player.id === eventPlayerId);
      if (carrier) {
        // Possession events start at the player's feet; the ball then stays connected to the moving carrier.
        scene.ballProgress = 1;
        scene.ball.x = carrier.root.x + (carrier.home ? 13 : -13);
        scene.ball.y = carrier.root.y + 13;
        scene.ballShadow.position.set(scene.ball.x, scene.ball.y + 5);
        scene.ballShadow.alpha = 0.42;
        scene.ballShadow.scale.set(1);
      }
    }
    scene.players.forEach((player) => { player.highlight.visible = Boolean(eventPlayerId && player.id === eventPlayerId); });
  }, [eventIndex, eventType, eventTeamName, eventTeamSide, eventPlayerId, receiverPlayerId, keeperPlayerId, receiverX, receiverY, eventX, eventY, ballPath, homeName, awayName]);

  return (
    <div className="match-pixi-shell" aria-label={`زمین مسابقه؛ ${homeName} مقابل ${awayName}`}>
      <div ref={hostRef} className="match-pixi-stage" />
      {(!ready || failed) && <div className="match-pixi-fallback" aria-hidden="true">
        <span className="match-pixi-fallback-ball">⚽</span>
        <span className="match-pixi-fallback-minute">{minute.toLocaleString("fa-IR")}′</span>
      </div>}
      <div className="match-pixi-overlay match-pixi-home">{homeName} · ۱۱</div>
      <div className="match-pixi-overlay match-pixi-away">{awayName} · ۱۱</div>
      <div className="match-pixi-minute">{minute.toLocaleString("fa-IR")}′</div>
      {failed && <span className="match-pixi-error">نمایش ساده مسابقه فعال است</span>}
    </div>
  );
}
