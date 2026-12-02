"use client";

import "./friendly-matches.css";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

type ClubSearchResult = { id: string; name: string; slug: string; city: string | null };
type FriendlyRequest = {
  id: string;
  requester_club_id: string;
  opponent_club_id: string;
  requesterClubName: string;
  opponentClubName: string;
  mode: "immediate" | "scheduled";
  kickoff_at: string;
  status: "pending" | "accepted" | "rejected" | "cancelled";
  match_id: string | null;
  direction: "incoming" | "outgoing";
};

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, "");
function tehranDateTimeLocal(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function tehranLocalToIso(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error("زمان بازی را به‌درستی وارد کن.");
  const [, year, month, day, hour, minute] = match;
  // Iran uses UTC+03:30; the calendar input is intentionally interpreted as Tehran time.
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)) - 210 * 60_000).toISOString();
}

const statusLabels: Record<FriendlyRequest["status"], string> = {
  pending: "در انتظار پاسخ",
  accepted: "تأییدشده",
  rejected: "ردشده",
  cancelled: "لغوشده",
};

export default function FriendlyMatches({
  accessToken,
  onMatchesChanged,
}: {
  accessToken: string;
  onMatchesChanged?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ClubSearchResult[]>([]);
  const [selected, setSelected] = useState<ClubSearchResult | null>(null);
  const [mode, setMode] = useState<"immediate" | "scheduled">("immediate");
  const [kickoffAt, setKickoffAt] = useState(() => tehranDateTimeLocal(new Date(Date.now() + 60 * 60 * 1000)));
  const [requests, setRequests] = useState<FriendlyRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [searchBusy, setSearchBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [workspaceOpen, setWorkspaceOpen] = useState(false);

  useEffect(() => {
    if (!workspaceOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setWorkspaceOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [workspaceOpen]);

  const loadRequests = useCallback(async () => {
    if (!accessToken) return;
    const response = await fetch(`${API_URL}/clubs/me/friendlies`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری درخواست‌های دوستانه ناموفق بود.");
    setRequests((body.requests ?? []) as FriendlyRequest[]);
  }, [accessToken]);

  useEffect(() => {
    void loadRequests().catch((error) => setStatus(error instanceof Error ? error.message : "بارگذاری درخواست‌ها ناموفق بود."));
  }, [loadRequests]);

  const incoming = useMemo(() => requests.filter((item) => item.direction === "incoming"), [requests]);
  const outgoing = useMemo(() => requests.filter((item) => item.direction === "outgoing"), [requests]);

  async function searchClubs() {
    if (query.trim().length < 2) {
      setStatus("حداقل دو حرف از نام باشگاه یا شناسه کامل باشگاه را وارد کن.");
      return;
    }
    setSearchBusy(true);
    setStatus("");
    setSelected(null);
    try {
      const response = await fetch(`${API_URL}/clubs/search?q=${encodeURIComponent(query.trim())}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "جست‌وجوی باشگاه ناموفق بود.");
      setResults((body.clubs ?? []) as ClubSearchResult[]);
      if (!body.clubs?.length) setStatus("باشگاهی با این شناسه یا نام پیدا نشد.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "جست‌وجوی باشگاه ناموفق بود.");
    } finally {
      setSearchBusy(false);
    }
  }

  async function sendRequest() {
    if (!selected) {
      setStatus("ابتدا باشگاه حریف را انتخاب کن.");
      return;
    }
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/friendlies`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({
          opponentClubId: selected.id,
          mode,
          kickoffAt: mode === "scheduled" ? tehranLocalToIso(kickoffAt) : undefined,
        }),
      });
      const body = await response.json();
      if (!response.ok) {
        const messages: Record<string, string> = {
          friendly_daily_limit_reached: "یکی از دو باشگاه امروز سهمیه بازی دوستانه‌اش را استفاده کرده یا درخواست دیگری در انتظار پاسخ دارد.",
          friendly_same_club: "نمی‌توانی با باشگاه خودت بازی دوستانه ثبت کنی.",
          friendly_opponent_not_found: "باشگاه حریف پیدا نشد یا مالک فعالی ندارد.",
          friendly_kickoff_invalid: "زمان بازی باید حداقل پنج دقیقه و حداکثر ۳۰ روز از اکنون فاصله داشته باشد.",
        };
        throw new Error(messages[body.error] ?? body.error ?? "ثبت درخواست ناموفق بود.");
      }
      setSelected(null);
      setResults([]);
      setQuery("");
      setStatus(mode === "immediate"
        ? "درخواست بازی فوری ارسال شد؛ با تأیید حریف، مسابقه بلافاصله اجرا می‌شود."
        : "درخواست بازی دوستانه زمان‌دار ارسال شد.");
      await loadRequests();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "ثبت درخواست ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function respond(requestId: string, accept: boolean) {
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/friendlies/${requestId}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ accept }),
      });
      const body = await response.json();
      if (!response.ok) {
        const messages: Record<string, string> = {
          friendly_request_not_pending: "این درخواست قبلاً تعیین تکلیف شده است.",
          friendly_request_time_passed: "زمان پیشنهادی مسابقه گذشته است.",
          friendly_daily_limit_reached: "یکی از دو باشگاه امروز سهمیه بازی دوستانه‌اش را استفاده کرده است؛ درخواست فوری را نمی‌توان برای روز دیگری منتقل کرد.",
        };
        throw new Error(messages[body.error] ?? body.error ?? "ثبت پاسخ ناموفق بود.");
      }
      setStatus(!accept
        ? "درخواست بازی دوستانه رد شد."
        : body.result?.immediate
          ? body.resolutionPending ? "درخواست تأیید شد؛ مسابقه برای اجرا به صف پردازش سپرده شد." : "درخواست تأیید شد و بازی فوری اجرا شد."
          : "درخواست تأیید شد و مسابقه برای زمان تعیین‌شده ثبت شد.");
      await loadRequests();
      if (accept) onMatchesChanged?.();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "ثبت پاسخ ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  function requestCard(item: FriendlyRequest) {
    const opponent = item.direction === "incoming" ? item.requesterClubName : item.opponentClubName;
    return (
      <article className="prospect" key={item.id}>
        <div>
          <strong>{item.direction === "incoming" ? "درخواست از " : "درخواست به "}{opponent}</strong>
          <p>{item.mode === "immediate" ? "⚡ بازی فوری" : `🗓 ${new Date(item.kickoff_at).toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tehran" })}`}</p>
          <small>{statusLabels[item.status]}</small>
        </div>
        {item.direction === "incoming" && item.status === "pending" && (
          <div className="friendly-actions">
            <button type="button" disabled={busy} onClick={() => void respond(item.id, true)}>تأیید</button>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void respond(item.id, false)}>رد درخواست</button>
          </div>
        )}
        {item.status === "accepted" && item.match_id && <small>شناسه مسابقه: {item.match_id.slice(0, 8)}</small>}
      </article>
    );
  }

  return (
    <>
      {!workspaceOpen && <button type="button" className="friendly-workspace-launcher" onClick={() => setWorkspaceOpen(true)}>
        <span><strong>🤝 بازی‌های دوستانه</strong><small>ارسال درخواست، زمان‌بندی و مدیریت مسابقات</small></span>
        <span className="friendly-launcher-count">{requests.filter((item) => item.status === "pending").length.toLocaleString("fa-IR")} درخواست باز</span>
      </button>}
      {workspaceOpen && createPortal(
        <div className="friendly-workspace-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setWorkspaceOpen(false); }}>
          <div className="friendly-workspace-dialog" role="dialog" aria-modal="true" aria-labelledby="friendly-workspace-title">
            <header className="friendly-workspace-header">
              <div><small>YAZDAH · CLUB MATCH CENTER</small><h2 id="friendly-workspace-title">مدیریت بازی‌های دوستانه</h2></div>
              <button type="button" aria-label="بستن پنجره بازی‌های دوستانه" onClick={() => setWorkspaceOpen(false)}>✕</button>
            </header>
    <section className="training-plan friendly-matches" aria-labelledby="friendly-heading">
      <h3 id="friendly-heading">🤝 بازی دوستانه</h3>
      <p className="muted">هر باشگاه در هر روز به وقت ایران فقط یک بازی دوستانه دارد. درخواست در انتظار پاسخ نیز سهمیه همان روز را رزرو می‌کند.</p>
      <div className="prospect">
        <strong>درخواست بازی جدید</strong>
        <label htmlFor="friendly-club-search">شناسه یا نام باشگاه حریف</label>
        <div className="friendly-search-row">
          <input id="friendly-club-search" value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") void searchClubs(); }}
            placeholder="نام باشگاه یا شناسه کامل" />
          <button type="button" disabled={searchBusy || busy} onClick={() => void searchClubs()}>{searchBusy ? "جست‌وجو…" : "جست‌وجو"}</button>
        </div>
        {results.length > 0 && <div className="prospects">
          {results.map((club) => <button type="button" className="secondary-button" key={club.id}
            onClick={() => setSelected(club)} aria-pressed={selected?.id === club.id}>
            {selected?.id === club.id ? "✓ " : ""}{club.name}{club.city ? ` · ${club.city}` : ""} · {club.id.slice(0, 8)}
          </button>)}
        </div>}
        {selected && <p className="notice">حریف انتخاب‌شده: <strong>{selected.name}</strong></p>}
        <div className="friendly-mode-row">
          <button type="button" className={mode === "immediate" ? "" : "secondary-button"} aria-pressed={mode === "immediate"}
            onClick={() => setMode("immediate")}>⚡ بازی فوری</button>
          <button type="button" className={mode === "scheduled" ? "" : "secondary-button"} aria-pressed={mode === "scheduled"}
            onClick={() => setMode("scheduled")}>🗓 تعیین زمان</button>
        </div>
        {mode === "scheduled" && <label htmlFor="friendly-kickoff">زمان شروع به وقت تهران
          <input id="friendly-kickoff" type="datetime-local" value={kickoffAt} onChange={(event) => setKickoffAt(event.target.value)} />
        </label>}
        <button type="button" disabled={busy || !selected} onClick={() => void sendRequest()}>{busy ? "در حال ثبت…" : "ارسال درخواست بازی"}</button>
      </div>
      {status && <p className="notice" role="status">{status}</p>}
      <h4>📥 درخواست‌های دریافتی</h4>
      {incoming.length ? <div className="prospects">{incoming.map(requestCard)}</div> : <p className="muted">درخواست دریافتی ندارید.</p>}
      <h4>📤 درخواست‌های ارسالی</h4>
      {outgoing.length ? <div className="prospects">{outgoing.map(requestCard)}</div> : <p className="muted">درخواست ارسالی ندارید.</p>}
    </section>
          </div>
        </div>, document.body
      )}
    </>
  );
}
