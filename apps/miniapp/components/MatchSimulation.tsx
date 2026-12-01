"use client";

import { useEffect, useMemo, useState } from "react";

type SimulationEvent = {
  id: string;
  minute: number;
  type: "kickoff" | "attack" | "shot" | "save" | "goal" | "halftime" | "fulltime" | string;
  title: string;
  description: string;
  teamName?: string;
  playerName?: string | null;
};
type SimulationData = {
  engine: string;
  mode: string;
  homeName: string;
  awayName: string;
  homeScore: number;
  awayScore: number;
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
  kickoff: "🏁", attack: "⚡", shot: "🎯", save: "🧤",
  goal: "⚽", halftime: "⏸️", fulltime: "🏆",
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
    }, 1250);
    return () => window.clearTimeout(timer);
  }, [playing, activeIndex, events.length]);

  const activeEvent = events[activeIndex];
  const progress = events.length > 1 ? activeIndex / (events.length - 1) : 0;

  return (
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
          <div className="simulation-pitch-view">
            <div className="simulation-pitch-lines"><span /><i /><b /></div>
            <div className="simulation-pitch-goal home" />
            <div className="simulation-pitch-goal away" />
            <div className="simulation-pitch-ball" style={{ left: `${12 + progress * 76}%`, top: `${75 - progress * 50}%` }}>⚽</div>
            <div className="simulation-pitch-label home">{simulation.homeName}</div>
            <div className="simulation-pitch-label away">{simulation.awayName}</div>
          </div>
          <div className="simulation-now">
            <strong>{activeEvent ? `${activeEvent.minute.toLocaleString("fa-IR")}′ · ${activeEvent.title}` : "آماده شروع"}</strong>
            <p>{activeEvent?.description ?? "برای پخش خلاصه مسابقه، دکمه شروع را بزنید."}</p>
            {activeEvent?.playerName && <small>⚽ گلزن: {activeEvent.playerName}</small>}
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
              <b>{event.minute.toLocaleString("fa-IR")}′</b><span>{eventIcons[event.type] ?? "⚽"}</span><span><strong>{event.title}</strong><small>{event.teamName ?? event.description}</small></span>
            </button>)}
          </div>
          <p className="simulation-disclaimer">این بازپخش، شبیه‌سازی رویدادهای مسابقه بر پایه نتیجه قطعی ثبت‌شده در سرور است؛ نتیجه و جدول رقابت از این انیمیشن تأثیر نمی‌گیرند.</p>
        </> : null}
    </section>
  );
}
