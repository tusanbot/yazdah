"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import MatchPitchCanvas from "./MatchPitchCanvas";

type SimulationEvent = {
  id: string;
  minute: number;
  type: string;
  title: string;
  description: string;
  teamId?: string;
  teamName?: string;
  playerId?: string | null;
  playerName?: string | null;
  receiverId?: string | null;
  receiverName?: string | null;
  sequence?: number;
  x?: number;
  y?: number;
  ballPath?: Array<{ x: number; y: number }>;
  outcome?: string;
  shotType?: string;
  keeperName?: string | null;
  keeperId?: string | null;
};
type SimulationData = {
  engine: string;
  mode: string;
  homeName: string;
  awayName: string;
  homeScore: number;
  awayScore: number;
  lineups?: {
    home: Array<{ id: string; name: string; position: string; overall: number; slotNo: number }>;
    away: Array<{ id: string; name: string; position: string; overall: number; slotNo: number }>;
    homeFormation?: string;
    awayFormation?: string;
  };
  events: SimulationEvent[];
};
type MatchPayload = {
  match?: {
    id: string;
    status: string;
    homeScore: number | null;
    awayScore: number | null;
    simulation: SimulationData | null;
  };
  error?: string;
};

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, "");
const eventIcons: Record<string, string> = {
  kickoff: "🏁", recover: "🛡️", keeper_claim: "🧤", keeper_punch: "🥊", ground_duel: "⚔️", pass_interception: "🛑", shot_block: "🧱", second_ball: "⚔️", rebound: "↩️", attack: "⚡", pass: "↗️", carry: "🏃", cross: "🪽", header_clearance: "🧱", shot: "🎯", save: "🧤", wide: "↗️",
  goal: "⚽", foul: "🟨", corner: "🚩", halftime: "⏸️", fulltime: "🏆",
};

export default function MatchSimulation({
  matchId,
  accessToken,
  onClose,
}: {
  matchId: string;
  accessToken: string;
  onClose: () => void;
}) {
  const [simulation, setSimulation] = useState<SimulationData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch(`${API_URL}/clubs/me/matches/${encodeURIComponent(matchId)}/simulation`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    }).then(async (response) => {
      const body = await response.json() as MatchPayload;
      if (!response.ok) throw new Error(body.error ?? "بارگذاری گزارش مسابقه ناموفق بود.");
      if (!body.match?.simulation) throw new Error("گزارش شبیه‌سازی این مسابقه در دسترس نیست.");
      setSimulation(body.match.simulation);
      setActiveIndex(0);
    }).catch((reason: unknown) => {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setError(reason instanceof Error ? reason.message : "بارگذاری گزارش مسابقه ناموفق بود.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [matchId, accessToken]);

  const events = useMemo(() => simulation?.events ?? [], [simulation]);
  useEffect(() => {
    if (!playing || events.length === 0) return;
    const timer = window.setTimeout(() => {
      setActiveIndex((index) => {
        if (index >= events.length - 1) {
          setPlaying(false);
          return index;
        }
        return index + 1;
      });
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [playing, activeIndex, events.length]);

  const activeEvent = events[activeIndex];
  // Player identity is more reliable than display-name equality when resolving the side in the canvas.
  const eventTeamSide = activeEvent?.playerId && simulation?.lineups?.home.some((player) => player.id === activeEvent.playerId)
    ? 1
    : activeEvent?.playerId && simulation?.lineups?.away.some((player) => player.id === activeEvent.playerId)
      ? -1
      : activeEvent?.teamName === simulation?.homeName
        ? 1
        : activeEvent?.teamName === simulation?.awayName
          ? -1
          : 0;
  const receiverEvent = activeEvent?.type === "pass" && events[activeIndex + 1]?.type === "carry"
    ? events[activeIndex + 1]
    : activeEvent?.type === "cross" && events[activeIndex + 1]?.type === "shot"
      ? events[activeIndex + 1]
      : undefined;
  const receiverPlayerId = receiverEvent?.teamId === activeEvent?.teamId
    ? activeEvent?.type === "cross" ? activeEvent.receiverId : receiverEvent?.playerId
    : undefined;
  const hasReceiver = Boolean(receiverPlayerId && receiverPlayerId !== activeEvent?.playerId);
  const isHeaderEvent = activeEvent?.shotType === "header";
  const defendingKeeper = activeEvent?.teamName === simulation?.homeName
    ? simulation?.lineups?.away.find((player) => player.position === "GK")
    : activeEvent?.teamName === simulation?.awayName
      ? simulation?.lineups?.home.find((player) => player.position === "GK")
      : undefined;
  const canvasEventType = isHeaderEvent && activeEvent?.type === "save"
    ? "header_save"
    : isHeaderEvent && activeEvent?.type === "goal"
      ? "header_goal"
      : activeEvent?.type === "shot" && isHeaderEvent ? "header" : activeEvent?.type ?? "kickoff";

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="match-simulation-overlay" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
    <div className="match-simulation-dialog" role="dialog" aria-modal="true" aria-label="بازپخش مسابقه">
    <section className="match-simulation" aria-label="شبیه‌سازی مسابقه">
      <header className="match-simulation-header">
        <div><span>YAZDAH MATCH CENTER</span><h3>مرکز شبیه‌سازی مسابقه</h3></div>
        <button type="button" onClick={onClose} aria-label="بستن گزارش">✕</button>
      </header>
      {loading ? <p className="match-simulation-message">در حال آماده‌سازی گزارش مسابقه…</p> :
        error ? <p className="match-simulation-error" role="alert">{error}</p> :
        simulation ? <>
          <div className="match-simulation-score">
            <div><span className="simulation-crest">🛡️</span><strong>{simulation.homeName}</strong></div>
            <b>{simulation.homeScore} <i>:</i> {simulation.awayScore}</b>
            <div><span className="simulation-crest">⚔️</span><strong>{simulation.awayName}</strong></div>
          </div>
          <MatchPitchCanvas homeName={simulation.homeName} awayName={simulation.awayName} lineups={simulation.lineups} eventIndex={activeIndex} eventType={canvasEventType} eventTeamName={activeEvent?.teamName ?? undefined} eventTeamSide={eventTeamSide} eventPlayerId={activeEvent?.playerId} keeperPlayerId={activeEvent && ["keeper_claim", "keeper_punch", "rebound"].includes(activeEvent.type) ? activeEvent.keeperId ?? defendingKeeper?.id : defendingKeeper?.id} receiverPlayerId={hasReceiver ? receiverPlayerId : undefined} receiverX={hasReceiver ? receiverEvent?.x : undefined} receiverY={hasReceiver ? receiverEvent?.y : undefined} eventX={activeEvent?.x} eventY={activeEvent?.y} ballPath={activeEvent?.ballPath} minute={activeEvent?.minute ?? 0} />
          <div className="simulation-now">
            <strong>{activeEvent ? `${activeEvent.minute.toLocaleString("fa-IR")}′ · ${activeEvent.title}` : "آماده شروع"}</strong>
            <p>{isHeaderEvent && activeEvent?.type === "save" && defendingKeeper
              ? `دروازه‌بان ${defendingKeeper.name} ضربه سر ${activeEvent.playerName ?? "بازیکن"} را مهار کرد.`
              : activeEvent?.description ?? "برای پخش خلاصه مسابقه، دکمه شروع را بزنید."}</p>
            {activeEvent?.playerName && <small>⚽ بازیکن: {activeEvent.playerName}</small>}
          </div>
          <div className="simulation-controls">
            <button type="button" onClick={() => { if (activeIndex >= events.length - 1) setActiveIndex(0); setPlaying((value) => !value); }}>
              {playing ? "⏸ توقف" : activeIndex >= events.length - 1 ? "↻ پخش مجدد" : "▶ پخش خلاصه"}
            </button>
            <input aria-label="پیشرفت مسابقه" type="range" min={0} max={Math.max(0, events.length - 1)} value={activeIndex} onChange={(event) => { setPlaying(false); setActiveIndex(Number(event.target.value)); }} />
            <span>{events.length ? `${(activeIndex + 1).toLocaleString("fa-IR")} / ${events.length.toLocaleString("fa-IR")}` : "۰"}</span>
          </div>
          <div className="simulation-event-list">
            {events.map((event, index) => <button type="button" key={event.id} className={index === activeIndex ? "active" : ""} onClick={() => { setPlaying(false); setActiveIndex(index); }}>
              <b>{event.minute.toLocaleString("fa-IR")}′</b><span>{event.type === "header_clearance" ? "🧱" : event.shotType === "header" ? "🧠" : eventIcons[event.type] ?? "⚽"}</span><span><strong>{event.title}</strong><small>{event.teamName ?? event.description}</small></span>
            </button>)}
          </div>
          <p className="simulation-disclaimer">این بازپخش از رویدادهای ذخیره‌شده همان تراکنش تعیین نتیجه ساخته شده است؛ تعداد گل‌ها و نتیجه نهایی با نتیجه قطعی سرور یکسان است.</p>
        </> : null}
    </section>
    </div>
    </div>,
    document.body
  );
}
