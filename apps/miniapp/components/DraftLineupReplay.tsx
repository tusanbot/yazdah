"use client";

import { useState } from "react";

type Player = { id: string; full_name: string; position_group?: string; assignedLine?: string; overall: number };
type Lineup = { goalkeeper: Player | null; fieldPlayers: Player[] };
type Participant = { user_id: string; isMe: boolean; score: number };

const stages = [
  { key: "start", title: "شروع مسابقه", description: "دو ترکیب نهایی وارد زمین می‌شوند." },
  { key: "goalkeeper", title: "دروازه‌بان‌ها", description: "قدرت و نقش آخرین سد دفاعی دو تیم." },
  { key: "defender", title: "خط دفاع", description: "بازیکنان دفاعی و تعادل ساختار تیم." },
  { key: "midfielder", title: "خط میانی", description: "کنترل میانه میدان و پیوند دفاع و حمله." },
  { key: "attacker", title: "خط حمله", description: "بازیکنان هجومی و قدرت تمام‌کنندگی ترکیب." },
  { key: "final", title: "نتیجه نهایی", description: "امتیاز قطعی هر ترکیب، ثبت‌شده در سرور." },
] as const;

const posLabel: Record<string, string> = { goalkeeper: "دروازه‌بان", defender: "مدافع", midfielder: "هافبک", attacker: "مهاجم" };

export default function DraftLineupReplay({
  lineups, participants, currentUserId, winnerUserId,
}: {
  lineups: Record<string, Lineup>;
  participants: Participant[];
  currentUserId: string;
  winnerUserId: string | null;
}) {
  const [stage, setStage] = useState(0);
  const teams = Object.entries(lineups).slice(0, 2);
  const activeKey = stages[stage].key;

  const playersFor = (lineup: Lineup) => {
    if (activeKey === "goalkeeper") return lineup.goalkeeper ? [lineup.goalkeeper] : [];
    if (activeKey === "final" || activeKey === "start") return [lineup.goalkeeper, ...(lineup.fieldPlayers ?? [])].filter((p): p is Player => Boolean(p));
    return (lineup.fieldPlayers ?? []).filter((p) => (p.assignedLine ?? p.position_group) === activeKey);
  };

  return (
    <section className="draft-replay" aria-label="نمایش تاکتیکی ترکیب درفت">
      <div className="draft-replay-heading">
        <div><span className="draft-replay-kicker">DRAFT MATCH PRESENTATION</span><h5>نمایش تاکتیکی ترکیب‌ها</h5></div>
        <span className="draft-replay-stage">{stage + 1}/{stages.length}</span>
      </div>
      <p className="draft-replay-description">{stages[stage].description}</p>
      <div className={`draft-replay-pitch stage-${activeKey}`}>
        <div className="draft-replay-midline" /><div className="draft-replay-center" />
        <div className="draft-replay-ball">⚽</div>
        {teams.map(([userId, lineup], index) => {
          const participant = participants.find((p) => p.user_id === userId);
          const isWinner = winnerUserId === userId;
          const players = playersFor(lineup);
          return (
            <div className={`draft-replay-team team-${index + 1}`} key={userId}>
              <div className="draft-replay-team-title"><b>{participant?.isMe ? "تیم شما" : "تیم حریف"}</b>{isWinner && <span>برنده</span>}</div>
              {players.map((player, playerIndex) => (
                <div className={`draft-replay-player ${player.position_group === "goalkeeper" ? "keeper" : ""}`} key={player.id} style={{ animationDelay: `${playerIndex * 70}ms` }}>
                  <span>{player.position_group === "goalkeeper" ? "🧤" : player.position_group === "attacker" ? "⚡" : player.position_group === "midfielder" ? "🎯" : "🛡️"}</span>
                  <b>{player.full_name}</b><small>{posLabel[player.assignedLine ?? player.position_group ?? ""] ?? "بازیکن"}</small><strong>{player.overall}</strong>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div className="draft-replay-score">
        {teams.map(([userId]) => {
          const participant = participants.find((p) => p.user_id === userId);
          return <div key={userId}><small>{participant?.isMe ? "باشگاه شما" : "حریف"}</small><b>{(participant?.score ?? 0).toLocaleString("fa-IR")}</b><span>قدرت ترکیب</span></div>;
        })}
      </div>
      <div className="draft-replay-timeline" aria-label="مراحل نمایش ترکیب">
        {stages.map((item, index) => <button type="button" key={item.key} className={index === stage ? "active" : index < stage ? "passed" : ""} onClick={() => setStage(index)} aria-label={item.title}>{index + 1}</button>)}
      </div>
      <div className="draft-replay-controls">
        <button type="button" disabled={stage === 0} onClick={() => setStage((v) => Math.max(0, v - 1))}>مرحله قبل</button>
        <button type="button" disabled={stage === stages.length - 1} onClick={() => setStage((v) => Math.min(stages.length - 1, v + 1))}>مرحله بعد</button>
        <button type="button" onClick={() => setStage(0)}>از ابتدا</button>
      </div>
      <p className="draft-replay-note">این نمایش، تحلیل گرافیکی ترکیب‌های نهایی است؛ امتیاز رسمی فقط مجموع قدرت بازیکنان محاسبه‌شده و ذخیره‌شده در سرور است و نتیجه گل‌به‌گل مسابقه ادعا نمی‌شود.</p>
    </section>
  );
}
