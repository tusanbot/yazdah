"use client";

import { useEffect, useRef, useState } from "react";
import type { Application, Container, Graphics } from "pixi.js";

type Props = {
  homeName: string;
  awayName: string;
  eventIndex: number;
  eventType: string;
  minute: number;
};

const WIDTH = 900;
const HEIGHT = 506;
const HOME = 0x37a7ff;
const AWAY = 0xff6b62;
const FIELD = 0x176b45;

function makePlayer(x: number, y: number, color: number, number: number): Graphics {
  const player = new (requireGraphics())();
  player.circle(0, 0, 15).fill({ color: 0x071b16, alpha: 0.35 });
  player.circle(0, -3, 13).fill({ color, alpha: 1 }).stroke({ color: 0xffffff, width: 2, alpha: 0.9 });
  player.circle(0, -3, 4).fill({ color: 0xffffff, alpha: 0.9 });
  player.position.set(x, y);
  player.label = String(number);
  return player;
}

// Kept as a tiny factory so the component can be loaded without eagerly
// evaluating PixiJS during server-side rendering.
function requireGraphics(): typeof import("pixi.js").Graphics {
  return GraphicsClass;
}

let GraphicsClass: typeof import("pixi.js").Graphics;

export default function MatchPitchCanvas({ homeName, awayName, eventIndex, eventType, minute }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<{ app: Application; ball: Graphics; players: Graphics[] } | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    let app: Application | null = null;

    void import("pixi.js").then(async (PIXI) => {
      if (disposed || !hostRef.current) return;
      GraphicsClass = PIXI.Graphics;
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
      const turf = new PIXI.Graphics();
      turf.rect(0, 0, WIDTH, HEIGHT).fill({ color: FIELD });
      for (let i = 0; i < 10; i += 1) {
        turf.rect(i * 90, 0, 45, HEIGHT).fill({ color: i % 2 === 0 ? 0x1b754b : 0x176b45, alpha: 0.55 });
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
      lines.arc(146, HEIGHT / 2, 48, -Math.PI / 2, Math.PI / 2).stroke({ color: 0xe9fff2, width: 2, alpha: 0.75 });
      lines.arc(WIDTH - 146, HEIGHT / 2, 48, Math.PI / 2, -Math.PI / 2).stroke({ color: 0xe9fff2, width: 2, alpha: 0.75 });
      stage.addChild(lines);

      const goals = new PIXI.Graphics();
      goals.rect(3, 211, 16, 84).fill({ color: 0xeaf5ff, alpha: 0.85 });
      goals.rect(WIDTH - 19, 211, 16, 84).fill({ color: 0xeaf5ff, alpha: 0.85 });
      stage.addChild(goals);

      const positions = [
        [95, 253], [210, 105], [210, 205], [210, 301], [210, 401],
        [365, 140], [365, 253], [365, 366], [535, 140], [535, 253], [535, 366],
        [690, 105], [690, 205], [690, 301], [690, 401], [805, 253],
      ];
      const players: Graphics[] = [];
      positions.forEach(([x, y], index) => {
        const isHome = index < 8;
        const player = new PIXI.Graphics();
        player.circle(0, 0, 17).fill({ color: 0x071b16, alpha: 0.35 });
        player.circle(0, -3, 14).fill({ color: isHome ? HOME : AWAY }).stroke({ color: 0xffffff, width: 2 });
        player.circle(0, -3, 4).fill({ color: 0xffffff, alpha: 0.95 });
        player.position.set(x, y);
        stage.addChild(player);
        players.push(player);
      });

      const ball = new PIXI.Graphics();
      ball.circle(0, 0, 9).fill({ color: 0xffffff }).stroke({ color: 0x18251e, width: 2 });
      ball.circle(-2, -2, 3).fill({ color: 0x17221c });
      ball.position.set(WIDTH / 2, HEIGHT / 2);
      stage.addChild(ball);

      hostRef.current.replaceChildren(app.canvas);
      app.canvas.setAttribute("aria-hidden", "true");
      app.canvas.style.width = "100%";
      app.canvas.style.height = "100%";
      app.canvas.style.display = "block";
      app.canvas.style.borderRadius = "18px";
      sceneRef.current = { app, ball, players };
      setReady(true);

      let elapsed = 0;
      app.ticker.add((ticker) => {
        elapsed += ticker.deltaMS / 1000;
        const side = eventIndex % 2 === 0 ? 1 : -1;
        const attacking = ["attack", "shot", "goal", "save"].includes(eventType);
        const targetX = attacking ? (side > 0 ? 720 : 180) : 450 + Math.sin(eventIndex * 1.7) * 145;
        const targetY = 253 + Math.sin(eventIndex * 2.1) * (eventType === "shot" || eventType === "goal" ? 110 : 150);
        ball.x += (targetX - ball.x) * Math.min(1, ticker.deltaMS / 420);
        ball.y += (targetY - ball.y) * Math.min(1, ticker.deltaMS / 420);
        ball.scale.set(1 + Math.sin(elapsed * 8) * 0.045);
        players.forEach((player, index) => {
          player.y += Math.sin(elapsed * 1.7 + index * 0.9) * 0.045;
        });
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
    const side = eventIndex % 2 === 0 ? 1 : -1;
    const attacking = ["attack", "shot", "goal", "save"].includes(eventType);
    const targetX = attacking ? (side > 0 ? 720 : 180) : 450 + Math.sin(eventIndex * 1.7) * 145;
    const targetY = 253 + Math.sin(eventIndex * 2.1) * (eventType === "shot" || eventType === "goal" ? 110 : 150);
    scene.ball.x = targetX;
    scene.ball.y = targetY;
  }, [eventIndex, eventType]);

  return (
    <div className="match-pixi-shell" aria-label={`زمین مسابقه؛ ${homeName} مقابل ${awayName}`}>
      <div ref={hostRef} className="match-pixi-stage" />
      {(!ready || failed) && <div className="match-pixi-fallback" aria-hidden="true">
        <span className="match-pixi-fallback-ball">⚽</span>
        <span className="match-pixi-fallback-minute">{minute.toLocaleString("fa-IR")}′</span>
      </div>}
      <div className="match-pixi-overlay match-pixi-home">{homeName}</div>
      <div className="match-pixi-overlay match-pixi-away">{awayName}</div>
      <div className="match-pixi-minute">{minute.toLocaleString("fa-IR")}′</div>
      {failed && <span className="match-pixi-error">نمایش ساده مسابقه فعال است</span>}
    </div>
  );
}
