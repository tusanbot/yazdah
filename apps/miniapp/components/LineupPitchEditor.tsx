"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

type LineupPlayer = {
  id: string;
  full_name: string;
  nationality_code: string | null;
  position: string;
  overall: number;
  potential: number;
  fitness: number;
};

type Props = {
  players: LineupPlayer[];
  selectedPlayerIds: string[];
  formation: string;
  onChange: (ids: string[]) => void;
  onPlayerDetails: (player: LineupPlayer) => void;
};

type PitchSlot = { x: number; y: number; role: string };

const evenly = (count: number, y: number, role: string): PitchSlot[] =>
  Array.from({ length: count }, (_, index) => ({
    x: count === 1 ? 50 : 12 + (76 * index) / (count - 1),
    y,
    role,
  }));

function getPitchSlots(formation: string): PitchSlot[] {
  const layouts: Record<string, PitchSlot[][]> = {
    "4-3-3": [evenly(1, 89, "GK"), evenly(4, 72, "DEF"), evenly(3, 51, "MID"), evenly(3, 29, "ATT")],
    "4-4-2": [evenly(1, 89, "GK"), evenly(4, 72, "DEF"), evenly(4, 51, "MID"), evenly(2, 29, "ATT")],
    "4-2-3-1": [evenly(1, 89, "GK"), evenly(4, 72, "DEF"), evenly(2, 58, "DM"), evenly(3, 41, "AM"), evenly(1, 25, "ST")],
    "3-5-2": [evenly(1, 89, "GK"), evenly(3, 72, "DEF"), evenly(5, 50, "MID"), evenly(2, 29, "ATT")],
    "5-3-2": [evenly(1, 89, "GK"), evenly(5, 72, "DEF"), evenly(3, 50, "MID"), evenly(2, 29, "ATT")],
  };
  return (layouts[formation] ?? layouts["4-3-3"]).flat();
}

function flag(code: string | null): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return "";
  return String.fromCodePoint(...code.toUpperCase().split("").map((char) => 127397 + char.charCodeAt(0)));
}

export default function LineupPitchEditor({ players, selectedPlayerIds, formation, onChange, onPlayerDetails }: Props) {
  const [activeSlot, setActiveSlot] = useState<number | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [hint, setHint] = useState("برای جابه‌جایی، ابتدا بازیکن روی زمین را انتخاب کن؛ سپس بازیکن داخل زمین یا نیمکت را بزن.");
  const slots = useMemo(() => getPitchSlots(formation), [formation]);
  const selected = useMemo(
    () => selectedPlayerIds.map((id) => players.find((player) => player.id === id)).filter((player): player is LineupPlayer => Boolean(player)),
    [players, selectedPlayerIds],
  );
  const reserves = players.filter((player) => !selectedPlayerIds.includes(player.id));

  useEffect(() => {
    if (!editorOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setEditorOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", closeOnEscape); };
  }, [editorOpen]);

  function choosePitchSlot(index: number) {
    if (activeSlot === null) {
      setActiveSlot(index);
      setHint(selectedPlayerIds[index]
        ? "جایگاه بازیکن انتخاب شد؛ برای تعویض، بازیکن دیگری روی زمین یا نیمکت را انتخاب کن."
        : "این جایگاه خالی است؛ بازیکنی از نیمکت انتخاب کن.");
      return;
    }
    if (activeSlot === index) {
      setActiveSlot(null);
      setHint("انتخاب جایگاه لغو شد.");
      return;
    }
    const next = [...selectedPlayerIds];
    const first = next[activeSlot];
    const second = next[index];
    if (second) next[index] = first;
    else if (first) next.splice(activeSlot, 1);
    if (second && first) next[activeSlot] = second;
    onChange(next);
    setActiveSlot(null);
    setHint("جایگاه بازیکنان در ترکیب جابه‌جا شد.");
  }

  function chooseReserve(playerId: string) {
    const next = [...selectedPlayerIds];
    if (activeSlot !== null) {
      if (activeSlot < next.length) next[activeSlot] = playerId;
      else next.push(playerId);
      onChange(next);
      setActiveSlot(null);
      setHint("تعویض انجام شد؛ بازیکن قبلی به فهرست نیمکت منتقل شد.");
      return;
    }
    if (next.length >= 11) {
      setHint("برای تعویض، ابتدا یکی از بازیکنان روی زمین را انتخاب کن.");
      return;
    }
    next.push(playerId);
    onChange(next);
    setHint("بازیکن به ترکیب اضافه شد.");
  }

  return (
    <>
      <button type="button" className="lineup-editor-launch" onClick={() => setEditorOpen(true)}>
        <span><strong>⚽ ویرایش ترکیب گرافیکی</strong><small>چینش بازیکنان، تعویض و مدیریت نیمکت</small></span>
        <b>{selectedPlayerIds.length.toLocaleString("fa-IR")} / ۱۱</b>
      </button>
      {editorOpen && typeof document !== "undefined" ? createPortal(
        <div className="lineup-editor-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditorOpen(false); }}>
          <section className="lineup-editor-dialog" role="dialog" aria-modal="true" aria-labelledby="lineup-editor-title">
            <header className="lineup-editor-modal-head">
              <div><h2 id="lineup-editor-title">مدیریت ترکیب اصلی</h2><p>بازیکنان را روی زمین جابه‌جا کن یا از نیمکت به ترکیب بیاور.</p></div>
              <button type="button" onClick={() => setEditorOpen(false)} aria-label="بستن ویرایش ترکیب">✕ بستن</button>
            </header>
            <div className="lineup-editor-modal-body">
    <div className="lineup-editor" style={{ display: "grid", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <strong>چینش گرافیکی ترکیب · {formation.replace("-", "–")}</strong>
        <span className="muted">{selectedPlayerIds.length.toLocaleString("fa-IR")} / ۱۱ بازیکن</span>
      </div>
      <div
        role="group"
        aria-label="زمین فوتبال و جایگاه بازیکنان"
        style={{
          position: "relative", width: "100%", maxWidth: 520, margin: "0 auto", aspectRatio: "0.88",
          overflow: "hidden", borderRadius: 16, border: "2px solid rgba(255,255,255,.82)",
          background: "repeating-linear-gradient(0deg, rgba(255,255,255,.035) 0 42px, rgba(0,0,0,.035) 42px 84px), linear-gradient(145deg,#287b48,#17633b)",
          boxShadow: "inset 0 0 0 1px rgba(0,0,0,.15)",
        }}
      >
        <div style={{ position: "absolute", inset: "0 0 auto", height: 1, background: "rgba(255,255,255,.85)" }} />
        <div style={{ position: "absolute", top: -34, left: "50%", transform: "translateX(-50%)", width: 112, height: 68, border: "1px solid rgba(255,255,255,.8)", borderRadius: "0 0 60px 60px" }} />
        <div style={{ position: "absolute", bottom: 0, left: "50%", transform: "translateX(-50%)", width: "58%", height: "17%", border: "1px solid rgba(255,255,255,.85)", borderBottom: 0 }} />
        <div style={{ position: "absolute", bottom: 0, left: "50%", transform: "translateX(-50%)", width: "26%", height: "7%", border: "1px solid rgba(255,255,255,.85)", borderBottom: 0 }} />
        <div style={{ position: "absolute", bottom: "16.5%", left: "50%", transform: "translateX(-50%)", width: "22%", aspectRatio: 1, border: "1px solid rgba(255,255,255,.8)", borderRadius: "50%" }} />
        <div style={{ position: "absolute", bottom: 0, left: "50%", transform: "translateX(-50%)", width: "28%", height: 13, border: "2px solid rgba(255,255,255,.95)", borderBottom: 0, borderRadius: "7px 7px 0 0", background: "rgba(255,255,255,.08)" }} />
        {slots.map((slot, index) => {
          const player = players.find((item) => item.id === selectedPlayerIds[index]);
          const active = activeSlot === index;
          return (
            <button
              key={index}
              type="button"
              aria-label={player ? `انتخاب ${player.full_name} در جایگاه ${slot.role}` : `انتخاب بازیکن برای جایگاه ${slot.role}`}
              aria-pressed={active}
              onClick={() => choosePitchSlot(index)}
              style={{
                position: "absolute", left: `${slot.x}%`, top: `${slot.y}%`, transform: "translate(-50%,-50%)",
                width: "clamp(43px, 13vw, 58px)", minHeight: 46, padding: "4px 3px", borderRadius: 12,
                border: active ? "3px solid #ffdc65" : "1px solid rgba(255,255,255,.9)",
                background: player ? (active ? "#173c27" : "#f4f7f4") : "rgba(13,48,29,.82)",
                color: player ? (active ? "#fff" : "#183b28") : "#fff",
                display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                gap: 1, fontSize: 10, lineHeight: 1.15, boxShadow: "0 2px 7px rgba(0,0,0,.25)", cursor: "pointer",
              }}
            >
              <span className={`yz-pitch-kit${player ? " is-filled" : ""}`} aria-hidden="true">{player ? <img src="/assets/yazdah/kit-player.svg" alt="" /> : "+"}</span>
              <span style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 700 }}>
                {player ? player.full_name.split(" ")[0] : slot.role}
              </span>
              <span style={{ fontWeight: 800 }}>{player ? player.overall : "انتخاب"}</span>
              {active && <span aria-hidden="true" style={{ position: "absolute", top: -8, right: -7, borderRadius: 99, background: "#ffdc65", color: "#222", padding: "1px 5px", fontSize: 13 }}>⇄</span>}
            </button>
          );
        })}
      </div>
      <div className="notice" role="status" style={{ margin: 0 }}>{hint}</div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <strong>نیمکت و بازیکنان خارج از ترکیب</strong>
        {activeSlot !== null && <span className="muted">تعویض جایگاه {activeSlot + 1}</span>}
      </div>
      {reserves.length === 0 ? <p className="muted">همه بازیکنان در ترکیب هستند.</p> : (
        <div className="prospects compact-list">
          {reserves.map((player) => (
            <article className="prospect compact-player" key={player.id}>
              <div className="player-summary yz-player-card-summary">
                <span className="yz-player-avatar" aria-hidden="true"><img src="/assets/yazdah/kit-player.svg" alt="" /><b>{player.overall}</b></span>
                <div className="yz-player-card-copy"><strong>{flag(player.nationality_code)} {player.full_name}</strong>
                <span className="player-stats"><b>⚽ {player.position}</b><b>⭐ قدرت {player.overall}</b><b>📈 {player.potential}</b><b>⚡ {player.fitness}</b></span>
                <span className="yz-player-power" role="meter" aria-label="قدرت بازیکن" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0,Math.min(100,player.overall))}><i style={{width: `${Math.max(0,Math.min(100,player.overall))}%`}} /></span></div>
              </div>
              <div className="player-actions">
                <button type="button" className="secondary-button" onClick={() => chooseReserve(player.id)} disabled={selectedPlayerIds.length >= 11 && activeSlot === null}>
                  ⇄ {activeSlot !== null ? "تعویض با این بازیکن" : "افزودن به ترکیب"}
                </button>
                <button type="button" className="secondary-button" onClick={() => onPlayerDetails(player)}>جزئیات</button>
              </div>
            </article>
          ))}
        </div>
      )}
      <div className="prospects compact-list">
        <strong>بازیکنان داخل زمین</strong>
        {selected.map((player, index) => (
          <article className="prospect compact-player" key={player.id}>
            <div className="player-summary"><strong>{flag(player.nationality_code)} {player.full_name}</strong><span className="player-stats"><b>جایگاه {index + 1}</b><b>{player.position}</b><b>⭐ {player.overall}</b></span></div>
            <div className="player-actions">
              <button type="button" className="secondary-button" onClick={() => choosePitchSlot(index)}>⇄ انتخاب برای تعویض</button>
              <button type="button" className="secondary-button" onClick={() => onPlayerDetails(player)}>جزئیات</button>
            </div>
          </article>
        ))}
      </div>
    </div>
            </div>
          </section>
        </div>, document.body) : null}
    </>
  );
}
