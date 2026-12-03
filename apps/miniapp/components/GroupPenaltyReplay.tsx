"use client";

import { useEffect, useMemo, useState } from "react";
import PenaltyGoalkeeper from "./PenaltyGoalkeeper";

type PenaltyRound = {
  round: number;
  shooterId: string;
  keeperId: string;
  shooterChoice: "left" | "center" | "right";
  keeperChoice: "left" | "center" | "right";
  goal: boolean;
  phase?: "regulation" | "sudden_death";
  kickNumber?: number;
  scores: Record<string, number>;
};
type Participant = { user_id: string; isMe: boolean; score: number };

const directionLabels: Record<string, string> = { left: "چپ", center: "وسط", right: "راست" };

export default function GroupPenaltyReplay({
  rounds, participants, currentUserId,
}: {
  rounds: PenaltyRound[];
  participants: Participant[];
  currentUserId: string;
}) {
  const [index, setIndex] = useState(Math.max(0, rounds.length - 1));
  const [replayKey, setReplayKey] = useState(0);
  const [playing, setPlaying] = useState(false);
  const round = rounds[index];
  const shooter = useMemo(() => participants.find((p) => p.user_id === round?.shooterId), [participants, round]);
  const keeper = useMemo(() => participants.find((p) => p.user_id === round?.keeperId), [participants, round]);
  const label = (p?: Participant) => !p ? "بازیکن" : p.user_id === currentUserId ? "باشگاه شما" : "حریف";

  useEffect(() => {
    if (!playing || rounds.length < 2) return;
    const timer = window.setInterval(() => {
      setIndex((current) => (current + 1) % rounds.length);
      setReplayKey((key) => key + 1);
    }, 1900);
    return () => window.clearInterval(timer);
  }, [playing, rounds.length]);

  useEffect(() => {
    setIndex(Math.max(0, rounds.length - 1));
    setPlaying(false);
    setReplayKey((key) => key + 1);
  }, [rounds.length]);

  if (!round) return null;
  const replay = () => setReplayKey((key) => key + 1);

  return (
    <section className="penalty-replay" aria-label="بازپخش ضربات پنالتی">
      <div className="penalty-replay-heading">
        <div><span className="penalty-replay-kicker">OFFICIAL ROUND LOG</span><h5>بازپخش ضربات ثبت‌شده</h5></div>
        <span className="penalty-replay-count">{round.phase === "sudden_death" ? "مرگ ناگهانی · " : ""}ضربه {index + 1} از {rounds.length}</span>
      </div>
      <div className="penalty-replay-score">
        {participants.slice(0, 2).map((p) => (
          <div key={p.user_id}><small>{label(p)}</small><b>{(round.scores?.[p.user_id] ?? p.score).toLocaleString("fa-IR")}</b><span>گل ثبت‌شده</span></div>
        ))}
      </div>
      <div className="penalty-kick-history" aria-label="تاریخچه ضربات">
        {participants.slice(0, 2).map((participant) => {
          const kicks = rounds.filter((item) => item.shooterId === participant.user_id);
          return <div className="penalty-kick-history-row" key={participant.user_id}>
            <small>{label(participant)}</small>
            <div>{kicks.map((kick) => <span key={kick.round} className={kick.goal ? "scored" : "missed"} title={`ضربه ${kick.round}: ${kick.goal ? "گل" : "از دست رفت"}`}>
              {kick.goal ? "⚽" : "×"}
            </span>)}</div>
          </div>;
        })}
        {rounds.some((item) => item.phase === "sudden_death") && <small className="penalty-sudden-death-label">ضربات مرگ ناگهانی</small>}
      </div>
      <div className="penalty-replay-scene" key={replayKey}>
        <div className="penalty-replay-crowd">● ● ● ● ● ● ● ● ● ● ● ● ● ● ●</div>
        <div className="penalty-replay-goal">
          <div className="penalty-replay-net" />
          <PenaltyGoalkeeper className={`penalty-replay-keeper dive-${round.keeperChoice}`} />
          <div className={`penalty-replay-ball shot-${round.shooterChoice} ${round.goal ? "is-goal" : "is-saved"}`}>⚽</div>
          <div className={`penalty-replay-verdict ${round.goal ? "is-goal" : "is-save"}`}>{round.goal ? "GOAL" : "SAVED"}</div>
        </div>
        <div className="penalty-replay-grass"><span>⚽</span><i /></div>
      </div>
      <div className="penalty-replay-details">
        <div><small>پنالتی‌زن</small><b>{label(shooter)}</b><span>شوت به {directionLabels[round.shooterChoice] ?? "—"}</span></div>
        <div><small>دروازه‌بان</small><b>{label(keeper)}</b><span>شیرجه به {directionLabels[round.keeperChoice] ?? "—"}</span></div>
      </div>
      <p className={`penalty-replay-outcome ${round.goal ? "goal" : "saved"}`}>{round.goal ? "توپ از دروازه‌بان عبور کرد؛ گل در سرور ثبت شد." : "دروازه‌بان مسیر توپ را بست؛ ضربه مهار شد."}</p>
      <div className="penalty-replay-controls">
        <button type="button" disabled={index === 0} onClick={() => { setIndex((v) => Math.max(0, v - 1)); replay(); }}>قبلی</button>
        <button type="button" onClick={() => { setPlaying((v) => !v); replay(); }}>{playing ? "توقف پخش" : "پخش همه ضربات"}</button>
        <button type="button" disabled={index >= rounds.length - 1} onClick={() => { setIndex((v) => Math.min(rounds.length - 1, v + 1)); replay(); }}>بعدی</button>
        <button type="button" onClick={replay}>تکرار ضربه</button>
      </div>
      <small className="penalty-replay-note">این صحنه‌ها از گزارش واقعی هر دور ذخیره‌شده در سرور بازسازی شده‌اند؛ نتیجه یا مسیر ضربه در رابط کاربری حدس زده نمی‌شود.</small>
    </section>
  );
}
