"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import PenaltyGoalkeeper from "./PenaltyGoalkeeper";
import MatchSimulation from "./MatchSimulation";
import GroupPenaltyReplay from "./GroupPenaltyReplay";
import DraftLineupReplay from "./DraftLineupReplay";

type GameCard = {
  id: string;
  full_name: string;
  position_group?: string;
  overall: number;
  attack?: number;
  defense?: number;
  rarity: string;
  nationality?: string;
  assignedLine?: string;
};
type ResolvedLineup = {
  goalkeeper: GameCard | null;
  fieldPlayers: GameCard[];
};
type PenaltyRound = { round: number; shooterId: string; keeperId: string; shooterChoice: "left" | "center" | "right"; keeperChoice: "left" | "center" | "right"; goal: boolean; scores: Record<string, number> };
type GameState = {
  round?: number;
  currentTurn?: string;
  availablePools?: Record<string, GameCard[]>;
  resolvedLineups?: Record<string, ResolvedLineup>;
  roundResults?: PenaltyRound[];
  myHand?: GameCard[];
  myUsedCardIds?: string[];
  mySelectionSubmitted?: boolean;
  myActionSubmitted?: boolean;
  myAnswerSubmitted?: boolean;
  myRole?: "shooter" | "keeper";
  currentQuestion?: { id: string; category: string; prompt: string; options: string[] } | null;
  currentPlayer?: { clues: string[]; clueLevel: number; totalClues: number; round: number } | null;
  matchResult?: {team1Goals:number;team2Goals:number;winnerUserId:string|null;events?:{minute:number;teamUserId:string;type:string}[];shootout?:{team1:number;team2:number}|null};
  finalScores?: Record<string, number>;
};
type GroupGame = {
  id: string;
  game_type: "draft" | "penalty" | "cards" | "quiz" | "guess" | "survival";
  title: string;
  created_by_user_id: string;
  entry_fee: number;
  prize_pool: number;
  max_participants: number;
  status: "open" | "active" | "completed" | "cancelled";
  current_round: number;
  deadline_at: string | null;
  winner_user_id: string | null;
  participants?: { user_id: string; score: number; status: string; formation: string }[];
  isCreator?: boolean;
  state?: GameState;
};
type Mission = {
  id: string;
  title: string;
  description: string;
  cadence: string;
  scope: string;
  target_count: number;
  reward_coins: number;
  progress: number;
  claimedAt: string | null;
  periodKey: string;
};
type LocalLeagueEntry = { user_id: string; club_id: string; joined_at: string; club: { name: string; slug: string } | null };
type LocalLeagueStanding = { club_id: string; points: number; played: number; wins: number; draws: number; losses: number; goals_for: number; goals_against: number; club: { name: string; slug: string } | null };
type LocalLeagueMatch = { id: string; competition_round: number; kickoff_at: string; status: string; home_score: number | null; away_score: number | null; home_club_id: string; away_club_id: string; home?: { name: string } | null; away?: { name: string } | null };
type LocalLeaguePlayer = { player_id: string; club_id: string; appearances: number; goals: number; rating_total: number; player_of_match_count: number; player: { full_name: string; position: string } | null; club: { name: string; slug: string } | null };
type LocalLeagueReward = { id: string; reward_type: string; group_currency: number; coins: number; player?: { full_name: string } | null; club?: { name: string } | null };
type LocalLeagueBracketSlot = { round_no: number; match_no: number; home_club_id: string | null; away_club_id: string | null; winner_club_id: string | null; resolved: boolean; kickoff_at: string; home?: { name: string } | null; away?: { name: string } | null; winner?: { name: string } | null };
type LocalLeagueOverview = {
  league: { enabled: boolean; competition_id: string | null; activated_at: string | null; format?: string; status?: string; registration_deadline_at?: string | null; started_at?: string | null; cancelled_at?: string | null; minimum_teams?: number; registration_minutes?: number; first_match_delay_minutes?: number | null } | null;
  entries: LocalLeagueEntry[];
  standings: LocalLeagueStanding[];
  upcomingMatches: LocalLeagueMatch[];
  recentResults: LocalLeagueMatch[];
  bracket: LocalLeagueBracketSlot[];
  topPlayers: LocalLeaguePlayer[];
  topScorers: LocalLeaguePlayer[];
  rewards: LocalLeagueReward[];
  treasury: { balance: number; total_earned: number } | null;
  isAdmin: boolean;
  currentUserId: string;
  groupLinked: boolean;
};
type WalletTransaction = { id: string; amount: number; balance_after: number; reason: string; created_at: string };
type GameDetail = {
  game: GroupGame & { state: GameState };
  participants: { user_id: string; club_id: string; formation: string; score: number; status: string; picks: GameCard[]; isMe: boolean }[];
  isCreator: boolean;
  isParticipant: boolean;
  currentUserId: string;
};

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, "");
const gameLabels: Record<GroupGame["game_type"], string> = {
  draft: "درفت اسطوره‌ها",
  penalty: "چالش پنالتی",
  cards: "نبرد کارت‌ها",
  quiz: "اطلاعات فوتبالی",
  guess: "حدس بازیکن",
  survival: "چالش بقا",
};
function registrationWindowLabel(minutes?: number): string {
  const value = Number.isSafeInteger(minutes) && Number(minutes) > 0 ? Number(minutes) : 1440;
  return value % 60 === 0 ? `${value / 60} ساعت` : `${value} دقیقه`;
}
const formationLabels: Record<string, string> = {
  "1-1-2": "۱-۱-۲ (۱ دفاع، ۱ هافبک، ۲ مهاجم)",
  "1-2-1": "۱-۲-۱ (۱ دفاع، ۲ هافبک، ۱ مهاجم)",
  "2-1-1": "۲-۱-۱ (۲ دفاع، ۱ هافبک، ۱ مهاجم)",
  "2-2": "۲-۲ (۲ دفاع، ۲ هافبک)",
};
const positionLabels: Record<string, string> = {
  goalkeeper: "دروازه‌بان",
  defender: "مدافع",
  midfielder: "هافبک",
  attacker: "مهاجم",
};

export default function GroupGames({ accessToken }: { accessToken: string }) {
  const [chatId, setChatId] = useState("");
  const [games, setGames] = useState<GroupGame[]>([]);
  const [missions, setMissions] = useState<Mission[]>([]);
  const [walletBalance, setWalletBalance] = useState(0);
  const [walletTransactions, setWalletTransactions] = useState<WalletTransaction[]>([]);
  const [localLeague, setLocalLeague] = useState<LocalLeagueOverview | null>(null);
  const [detail, setDetail] = useState<GameDetail | null>(null);
  const [formation, setFormation] = useState("1-2-1");
  const [groupPanel, setGroupPanel] = useState("games");
  const [localLeagueFormat, setLocalLeagueFormat] = useState("round_robin");
  const [localLeagueView, setLocalLeagueView] = useState<"overview" | "schedule" | "table" | "bracket" | "players" | "rewards">("overview");
  const [guess, setGuess] = useState("");
  const [selectedPenaltyChoice, setSelectedPenaltyChoice] = useState<"left" | "center" | "right" | "">("");
  const [localLeagueSimulationId, setLocalLeagueSimulationId] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const headers = useMemo(() => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${accessToken}`,
  }), [accessToken]);

  const loadOverview = useCallback(async (selectedChatId = chatId, silent = false) => {
    if (!selectedChatId || !accessToken || !API_URL) return;
    if (!silent) { setBusy(true); setStatus(""); }
    const failures: string[] = [];
    try {
      const requestJson = async (url: string) => {
        const response = await fetch(url, { headers });
        return { ok: response.ok, body: await response.json() };
      };
      const [gamesResult, missionsResult, walletResult, leagueResult] = await Promise.allSettled([
        requestJson(`${API_URL}/groups/${encodeURIComponent(selectedChatId)}/games`),
        requestJson(`${API_URL}/groups/${encodeURIComponent(selectedChatId)}/missions`),
        requestJson(`${API_URL}/groups/${encodeURIComponent(selectedChatId)}/wallet`),
        requestJson(`${API_URL}/groups/${encodeURIComponent(selectedChatId)}/local-league`),
      ]);

      let gamesBody: { games?: GroupGame[]; walletBalance?: number } = {};
      if (gamesResult.status === "fulfilled" && gamesResult.value.ok) {
        gamesBody = gamesResult.value.body;
        setGames(gamesBody.games ?? []);
      } else {
        failures.push("چالش‌ها");
      }

      if (missionsResult.status === "fulfilled" && missionsResult.value.ok) {
        setMissions(missionsResult.value.body.missions ?? []);
      } else {
        failures.push("مأموریت‌ها");
      }

      if (walletResult.status === "fulfilled" && walletResult.value.ok) {
        setWalletBalance(Number(walletResult.value.body.balance ?? gamesBody.walletBalance ?? 0));
        setWalletTransactions(walletResult.value.body.transactions ?? []);
      } else {
        failures.push("کیف پول");
        if (typeof gamesBody.walletBalance === "number") setWalletBalance(gamesBody.walletBalance);
      }

      if (leagueResult.status === "fulfilled" && leagueResult.value.ok) {
        setLocalLeague(leagueResult.value.body as LocalLeagueOverview);
      } else {
        failures.push("لیگ محلی");
      }

      if (!silent) setStatus(failures.length
        ? `بارگذاری این بخش‌ها ناموفق بود: ${failures.join("، ")}. سایر بخش‌های بارگذاری‌شده در دسترس‌اند.`
        : "");
    } catch (error) {
      if (!silent) setStatus(error instanceof Error ? error.message : "ارتباط با گروه برقرار نشد.");
    } finally {
      if (!silent) setBusy(false);
    }
  }, [accessToken, chatId, headers]);

  const openGame = useCallback(async (gameId: string, silent = false) => {
    if (!chatId) return;
    if (!silent) setBusy(true);
    try {
      const response = await fetch(`${API_URL}/groups/${encodeURIComponent(chatId)}/games/${gameId}`, { headers });
      const body = await response.json();
      if (!response.ok) throw new Error(body.code ? `${body.error??"group_game_load_failed"} (${body.code})` : body.error ?? "بارگذاری جزئیات چالش ناموفق بود.");
      setDetail(body as GameDetail);
      if (!silent) setStatus("");
    } catch (error) {
      if (!silent) setStatus(error instanceof Error ? error.message : "بارگذاری چالش ناموفق بود.");
    } finally {
      if (!silent) setBusy(false);
    }
  }, [chatId, headers]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialChat = params.get("groupChatId");
    if (initialChat) setChatId(initialChat);
    if (params.get("groupPanel") === "league") setGroupPanel("league");
  }, []);

  useEffect(() => {
    if (chatId) void loadOverview(chatId);
  }, [chatId, loadOverview]);

  useEffect(() => {
    const gameId = new URLSearchParams(window.location.search).get("gameId");
    if (chatId && gameId) void openGame(gameId);
  }, [chatId, openGame]);

  useEffect(() => {
    if (!chatId) return;
    const timer = window.setInterval(() => {
      // Keep local-league registrations and waiting-room participants fresh,
      // not only games that have already started.
      void loadOverview(chatId, true);
      if (detail && (detail.game.status === "open" || detail.game.status === "active")) {
        void openGame(detail.game.id, true);
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [chatId, detail?.game.id, detail?.game.status, openGame, loadOverview]);

  async function post(path: string, body: Record<string, unknown>) {
    const response = await fetch(`${API_URL}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "عملیات ناموفق بود.");
    return result;
  }

  async function localLeagueAction(action: "activate" | "join" | "disable") {
    if (!chatId) return;
    setBusy(true);
    try {
      await post(`/groups/${encodeURIComponent(chatId)}/local-league/${action}`, action === "activate" ? { format: localLeagueFormat } : {});
      await loadOverview();
      const messages = {
        activate: "لیگ محلی ایجاد شد؛ ۲۴ ساعت برای ثبت‌نام فرصت دارید.",
        join: "باشگاه شما در لیگ محلی ثبت‌نام شد.",
        disable: "ثبت‌نام لیگ محلی لغو شد.",
      };
      setStatus(messages[action]);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        telegram_group_admin_required: "فقط مدیران گروه می‌توانند لیگ محلی را فعال، آغاز یا غیرفعال کنند.",
        telegram_group_not_linked: "گروه با اضافه‌شدن ربات یا اجرای /start در گروه به‌صورت خودکار ثبت می‌شود.",
        local_league_already_joined: "باشگاه شما قبلاً در لیگ محلی ثبت‌نام کرده است.",
        local_league_club_already_joined: "این باشگاه قبلاً در لیگ محلی ثبت‌نام شده است.",
        local_league_registration_closed: "ثبت‌نام لیگ محلی بسته شده یا لیگ آغاز شده است.",
        local_league_needs_four_clubs: "برای آغاز لیگ، دست‌کم چهار باشگاه باید ثبت‌نام کنند.",
        local_league_already_started: "لیگ محلی قبلاً آغاز شده است.",
        local_league_club_not_owned: "فقط مالک باشگاه می‌تواند آن را در لیگ ثبت‌نام کند.",
        local_league_full: "ظرفیت لیگ محلی به ۶۴ باشگاه رسیده است.",
        club_required_before_local_league: "ابتدا باشگاهت را بساز و سپس در لیگ محلی ثبت‌نام کن.",
      };
      setStatus((messages[code] ?? code) || "عملیات لیگ محلی ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function joinGame(game: GroupGame) {
    setBusy(true);
    try {
      await post(`/groups/${encodeURIComponent(chatId)}/games/${game.id}/join`, { formation });
      setStatus("با موفقیت وارد چالش شدی.");
      await loadOverview();
      await openGame(game.id);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "ورود به چالش ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelGame(gameId: string) {
    setBusy(true);
    try {
      await post(`/groups/${encodeURIComponent(chatId)}/games/${gameId}/cancel`, {});
      setDetail(null);
      await loadOverview();
      setStatus("چالش لغو شد و ورودی شرکت‌کنندگان بازگردانده شد.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "لغو چالش ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function startGame(gameId: string) {
    setBusy(true);
    try {
      await post(`/groups/${encodeURIComponent(chatId)}/games/${gameId}/start`, {});
      await loadOverview();
      await openGame(gameId);
      setStatus("چالش آغاز شد.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "شروع چالش ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function draftPick(cardId: string) {
    if (!detail) return;
    setBusy(true);
    try {
      await post(`/groups/${encodeURIComponent(chatId)}/games/${detail.game.id}/draft-pick`, { cardId });
      await openGame(detail.game.id);
      await loadOverview();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "انتخاب بازیکن ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function submitAction(action: Record<string, unknown>) {
    if (!detail) return;
    setBusy(true);
    try {
      await post(`/groups/${encodeURIComponent(chatId)}/games/${detail.game.id}/action`, action);
      await openGame(detail.game.id);
      await loadOverview();
      setGuess("");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "ثبت پاسخ ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function revealHint() {
    if (!detail) return;
    setBusy(true);
    try {
      await post(`/groups/${encodeURIComponent(chatId)}/games/${detail.game.id}/hint`, {});
      await openGame(detail.game.id);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "دریافت سرنخ ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function claimMission(missionId: string) {
    setBusy(true);
    try {
      await post(`/groups/${encodeURIComponent(chatId)}/missions/${missionId}/claim`, {});
      await loadOverview();
      setStatus("پاداش مأموریت به کیف پول گروهی اضافه شد.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "دریافت پاداش ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  const myTurn = detail?.game.game_type === "draft" && detail.game.state.currentTurn === detail.currentUserId;

  useEffect(() => { setSelectedPenaltyChoice(""); }, [detail?.game.id, detail?.game.current_round]);
  useEffect(() => {
    if (!detail) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setDetail(null); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", closeOnEscape); };
  }, [detail?.game.id]);

  const deadlineSeconds = detail?.game.deadline_at
    ? Math.max(0, Math.ceil((new Date(detail.game.deadline_at).getTime() - Date.now()) / 1000))
    : null;

  return (
    <section className="group-games" aria-labelledby="group-games-title">
      <div className="group-head">
        <div>
          <h2 id="group-games-title">چالش‌ها و مأموریت‌های گروه</h2>
          <p>چالش‌ها را با دستور «چالش» یا «چالش درفت» در گروه بساز؛ ورود و ادامه بازی از همین بخش انجام می‌شود.</p>
        </div>
        <div className="wallet"><small>کیف پول گروه</small><strong>{walletBalance.toLocaleString("fa-IR")} سکه</strong></div>
      </div>

      <div className="group-connect" hidden={Boolean(chatId)}>
        <p>برای مدیریت چالش‌ها و لیگ یک گروه، از دکمه «چالش‌های گروه» یا «لیگ محلی» در همان گروه تلگرام وارد این بخش شو.</p>
        <p className="muted">شناسه گروه و باشگاه به‌صورت خودکار از تلگرام دریافت می‌شوند؛ نیازی به ورود دستی شناسه‌ها نیست.</p>
      </div>

      {status && <p className="notice" role="status">{status}</p>}

      {detail ? (typeof document !== "undefined" ? createPortal(
        <div className="group-games game-detail-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetail(null); }}>
        <div className="game-detail game-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="group-game-detail-title">
          <button type="button" className="back game-detail-close" onClick={() => setDetail(null)} aria-label="بستن جزئیات">✕ بستن</button>
          <h3 id="group-game-detail-title">{gameLabels[detail.game.game_type]} · {detail.game.title}</h3>
          <p className="game-meta">وضعیت: {detail.game.status === "open" ? "در انتظار شرکت‌کننده" : detail.game.status === "active" ? "در حال اجرا" : "پایان‌یافته"} · دور {detail.game.current_round} · جایزه {Number(detail.game.prize_pool).toLocaleString("fa-IR")} سکه</p>
          {detail.game.deadline_at && <p className="timer">مهلت این مرحله: {deadlineSeconds} ثانیه</p>}
          <div className="participants">
            {detail.participants.map((participant) => (
              <div className="participant" key={participant.user_id}>
                <strong>{participant.isMe ? "باشگاه شما" : `شرکت‌کننده ${detail.participants.findIndex((p) => p.user_id === participant.user_id) + 1}`}</strong>
                <span>{participant.score.toLocaleString("fa-IR")} امتیاز{detail.game.game_type === "draft" ? ` · ${formationLabels[participant.formation] ?? participant.formation}` : ""} · {participant.status === "eliminated" ? "حذف‌شده" : participant.status === "winner" ? "برنده" : participant.status === "completed" ? "پایان‌یافته" : "در رقابت"}</span>
                {participant.picks?.length > 0 && <small>{participant.picks.map((p) => p.full_name).join("، ")}</small>}
              </div>
            ))}
          </div>

          {detail.game.status === "open" && (
            <div className="join-panel">
              {!detail.isParticipant && (
                <>
                  {detail.game.game_type === "draft" && (
                    <label>آرایش چهار بازیکن خطی
                      <select value={formation} onChange={(event) => setFormation(event.target.value)}>
                        {Object.entries(formationLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                  )}
                  <button type="button" disabled={busy || detail.participants.length >= detail.game.max_participants} onClick={() => void joinGame(detail.game)}>ورود به چالش · {Number(detail.game.entry_fee).toLocaleString("fa-IR")} سکه</button>
                </>
              )}
              {detail.isCreator && <button type="button" disabled={busy || detail.participants.length < 2} onClick={() => void startGame(detail.game.id)}>شروع چالش</button>}
              {detail.isParticipant && !detail.isCreator && <p>منتظر شروع چالش توسط سازنده بمان.</p>}
              {detail.isCreator && <button type="button" className="cancel" disabled={busy} onClick={() => void cancelGame(detail.game.id)}>لغو چالش و بازگرداندن ورودی‌ها</button>}
            </div>
          )}

          {detail.game.status === "active" && detail.game.game_type === "draft" && (
            <div className="draft-panel">
              <div className="draft-stage-heading">
                <div><span className="draft-kicker">LEGENDS DRAFT · ROUND {detail.game.current_round}/5</span><h4>{myTurn ? "نوبت انتخاب شماست" : "در انتظار انتخاب حریف"}</h4></div>
                <div className="draft-progress" aria-label={`دور ${detail.game.current_round} از پنج`}><strong>{detail.game.current_round.toLocaleString("fa-IR")}<small>/۵</small></strong><span>انتخاب</span></div>
              </div>
              <p>در هر دور هر نفر یک بازیکن انتخاب می‌کند؛ ابتدا دروازه‌بان و سپس چهار بازیکن خطی. انتخاب پس از ۳۰ ثانیه به‌صورت خودکار انجام می‌شود.</p>
              {Object.entries(detail.game.state.availablePools ?? {}).filter(([position]) =>
                detail.game.current_round === 1 ? position === "goalkeeper" : position !== "goalkeeper"
              ).map(([position, cards]) => (
                <div className="card-pool" key={position}>
                  <h5>{positionLabels[position] ?? position} · {cards.length} بازیکن باقی‌مانده</h5>
                  <div className="card-grid">
                    {cards.map((card) => (
                      <button type="button" className={`player-card collectible-card ${card.rarity === "mythic" ? "mythic" : "legend"}`} key={card.id} disabled={busy || !myTurn} onClick={() => void draftPick(card.id)} aria-label={`انتخاب ${card.full_name} با قدرت ${card.overall}`}>
                        <span className="card-topline"><b>{card.rarity === "mythic" ? "MYTHIC" : "LEGEND"}</b><small>{card.nationality || "WORLD"}</small></span>
                        <span className="card-art"><i className="card-orbit" /><i className="card-shirt">✦</i><b>{card.overall}</b><em>OVR</em></span>
                        <strong>{card.full_name}</strong>
                        <span className="card-position">{positionLabels[card.position_group ?? ""] ?? card.position_group ?? "بازیکن"}</span>
                        <span className="card-attributes"><small>حمله {Number(card.attack ?? 0).toLocaleString("fa-IR")}</small><small>دفاع {Number(card.defense ?? 0).toLocaleString("fa-IR")}</small></span>
                        <span className="card-rating-track"><i style={{ width: `${Math.max(0, Math.min(100, card.overall))}%` }} /></span>
                        <small className="card-pick-hint">{myTurn ? "برای انتخاب لمس کن" : "منتظر نوبت انتخاب"}</small>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {detail.game.state.resolvedLineups && (
                <div className="resolved-lineups">
                  <h4>ترکیب نهایی پس از تطبیق با آرایش</h4>
                  {(Object.entries(detail.game.state.resolvedLineups) as Array<[string, ResolvedLineup]>).map(([userId, lineup]) => (
                    <div className="participant" key={userId}>
                      <strong>{userId === detail.currentUserId ? "ترکیب شما" : "ترکیب حریف"}</strong>
                      <span>دروازه‌بان: {lineup.goalkeeper?.full_name ?? "—"}</span>
                      {(lineup.fieldPlayers ?? []).map((player) => (
                        <span key={player.id}>{positionLabels[player.assignedLine ?? ""] ?? player.assignedLine ?? player.position_group ?? "بازیکن"}: {player.full_name} · قدرت {player.overall}</span>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {detail.game.status === "active" && detail.game.game_type === "cards" && (
            <div className="card-grid">
              {(detail.game.state.myHand ?? []).map((card) => (
                <button type="button" className="player-card" key={card.id} disabled={busy || detail.game.state.mySelectionSubmitted || detail.game.state.myUsedCardIds?.includes(card.id)} onClick={() => void submitAction({ cardId: card.id })}>
                  <strong>{card.full_name}</strong><span>{card.overall} قدرت</span><small>{card.rarity === "mythic" ? "افسانه" : "اسطوره"}</small>
                </button>
              ))}
              <p>در هر یک از پنج دور، از دست خود یک کارت انتخاب کن. کارت افسانه‌ای ۵ امتیاز اضافه دارد.</p>
              {detail.game.state.mySelectionSubmitted && <p>انتخاب این دور ثبت شده؛ منتظر حریف بمان.</p>}
            </div>
          )}

          {detail.game.status === "active" && detail.game.game_type === "penalty" && (
            <div className="action-panel">
              <h4>ضربه پنالتی</h4>
              <p>در هر دور یکی پنالتی می‌زند و دیگری جهت شیرجه را انتخاب می‌کند. نقش‌ها در دور بعد جابه‌جا می‌شوند. انتخاب‌ها هم‌زمان ثبت می‌شوند.</p>
              <p>نقش شما در این دور: <strong>{detail.game.state.myRole === "shooter" ? "پنالتی‌زن" : "دروازه‌بان"}</strong></p>
              <div className="penalty-live-score" aria-label="امتیاز فعلی">
                {detail.participants.slice(0, 2).map((participant, index) => {
                  const latestScores = detail.game.state.roundResults?.at(-1)?.scores;
                  const score = detail.game.state.finalScores?.[participant.user_id] ?? latestScores?.[participant.user_id] ?? participant.score;
                  return <div className={participant.isMe ? "mine" : ""} key={participant.user_id}><small>{participant.isMe ? "باشگاه شما" : "حریف"}</small><strong>{Number(score).toLocaleString("fa-IR")}</strong><span>{index === 0 ? "بازیکن اول" : "بازیکن دوم"}</span></div>;
                })}
              </div>
              <div className={`penalty-arena ${detail.game.state.myActionSubmitted ? "locked" : ""} ${detail.game.state.myRole === "shooter" ? "shooter-turn" : "keeper-turn"}`}>
                <div className="stadium-crowd"><span>● ● ● ● ● ● ● ● ● ● ● ● ● ● ●</span><b>ضربه سرنوشت‌ساز</b><span>● ● ● ● ● ● ● ● ● ● ● ● ● ● ●</span></div>
                <div className="penalty-goal">
                  <div className="goal-net" />
                  <PenaltyGoalkeeper className={`keeper-figure ${detail.game.state.myActionSubmitted && detail.game.state.myRole === "keeper" ? "keeper-ready" : ""} ${selectedPenaltyChoice && detail.game.state.myRole === "keeper" ? `dive-${selectedPenaltyChoice}` : ""}`} />
                  <div className={`penalty-ball ${detail.game.state.myActionSubmitted && detail.game.state.myRole === "shooter" ? "ball-shot" : ""} ${selectedPenaltyChoice && detail.game.state.myRole === "shooter" ? `shot-${selectedPenaltyChoice}` : ""}`}>⚽</div>
                  <div className="goal-label">🥅 دروازه</div>
                </div>
                <div className="penalty-grass"><span>نقطه پنالتی</span><i /></div>
                <div className="penalty-controls">
                  <strong>{detail.game.state.myRole === "shooter" ? "جهت شوت را انتخاب کن" : "جهت شیرجه دروازه‌بان را انتخاب کن"}</strong>
                  <div className="choice-row">
                    {["left", "center", "right"].map((value) => <button type="button" aria-pressed={selectedPenaltyChoice === value} className={`shot-choice ${value} ${selectedPenaltyChoice === value ? "selected" : ""}`} key={value} disabled={busy || detail.game.state.myActionSubmitted} onClick={() => { setSelectedPenaltyChoice(value as "left" | "center" | "right"); void submitAction({ choice: value }); }}><span>{value === "left" ? "↖" : value === "center" ? "↑" : "↗"}</span>{value === "left" ? "چپ" : value === "center" ? "وسط" : "راست"}</button>)}
                  </div>
                </div>
              </div>
              {detail.game.state.myActionSubmitted && <p className="penalty-waiting" role="status"><span className="waiting-pulse" /> انتخاب شما ثبت شد؛ نتیجه پس از ثبت انتخاب حریف و تأیید سرور نمایش داده می‌شود.</p>}
              {(detail.game.state.roundResults?.length ?? 0) > 0 && <GroupPenaltyReplay rounds={detail.game.state.roundResults ?? []} participants={detail.participants} currentUserId={detail.currentUserId} />}
            </div>
          )}

          {(detail.game.status === "active" && (detail.game.game_type === "quiz" || detail.game.game_type === "survival")) && detail.game.state.currentQuestion && (
            <div className="action-panel">
              <h4>{detail.game.state.currentQuestion.category}</h4>
              <p>{detail.game.state.currentQuestion.prompt}</p>
              <div className="answers">
                {detail.game.state.currentQuestion.options.map((option: string, index: number) => <button type="button" key={option} disabled={busy || detail.game.state.myAnswerSubmitted} onClick={() => void submitAction({ answer: index })}>{option}</button>)}
              </div>
            </div>
          )}

          {detail.game.status === "active" && detail.game.game_type === "guess" && detail.game.state.currentPlayer && (
            <div className="action-panel">
              <h4>حدس بازیکن</h4>
              <p>با توجه به سرنخ‌ها نام بازیکن را حدس بزن.</p>
              <ul>{(detail.game.state.currentPlayer.clues ?? []).map((clue: string, index: number) => <li key={index}>{clue}</li>)}</ul>
              <p>سرنخ {detail.game.state.currentPlayer.clueLevel} از {detail.game.state.currentPlayer.totalClues} · هرچه سرنخ بیشتری ببینی، امتیاز حدس کمتر می‌شود.</p>
              {detail.game.state.myAnswerSubmitted && <p>حدس شما ثبت شد؛ منتظر سایر شرکت‌کنندگان بمان.</p>}
              <div className="choice-row">
                <button type="button" disabled={busy || detail.game.state.myAnswerSubmitted || detail.game.state.currentPlayer.clueLevel >= detail.game.state.currentPlayer.totalClues} onClick={() => void revealHint()}>سرنخ بعدی</button>
                <button type="button" disabled={busy || detail.game.state.myAnswerSubmitted || !guess.trim()} onClick={() => void submitAction({ guess, clueLevel: detail.game.state.currentPlayer?.clueLevel ?? 0 })}>ثبت حدس</button>
              </div>
              <label>نام بازیکن<input value={guess} onChange={(event) => setGuess(event.target.value)} maxLength={100} /></label>
            </div>
          )}

          {detail.game.status === "completed" && (
            <div className="result match-result">
              <div className="result-lights">🏟️ ✦ 🏟️</div>
              <span className="result-kicker">FULL TIME · پایان مسابقه</span>
              <h4>{detail.game.winner_user_id ? detail.game.winner_user_id === detail.currentUserId ? "🏆 پیروزی باشگاه شما!" : "🏁 مسابقه به پایان رسید" : "🤝 مسابقه با تساوی تمام شد"}</h4>
              <div className="result-scoreboard">
                {detail.participants.slice(0,2).map((participant,index)=><div className="score-team" key={participant.user_id}>
                  <span className="score-crest">{index===0?"🛡️":"⚔️"}</span>
                  <small>{participant.isMe?"باشگاه شما":`حریف ${index}`}</small>
                  <strong>{Number(detail.game.game_type === "penalty"
                    ? detail.game.state.finalScores?.[participant.user_id] ?? detail.game.state.roundResults?.at(-1)?.scores?.[participant.user_id] ?? participant.score
                    : participant.score).toLocaleString("fa-IR")}</strong>
                  <em>امتیاز</em>
                </div>)}
              </div>
              {detail.game.game_type === "penalty" && <div className="penalty-final-scene">
                <span className="penalty-final-whistle">FULL TIME · PENALTY</span>
                <div className="penalty-final-ball">⚽</div>
                <strong>{detail.game.winner_user_id ? (detail.game.winner_user_id === detail.currentUserId ? "پیروزی در ضربات پنالتی" : "حریف برنده شد") : "رقابت با تساوی به پایان رسید"}</strong>
                <p>امتیاز نهایی از آخرین گزارش ثبت‌شده سرور خوانده شده است.</p>
                <div className="penalty-final-score">{detail.participants.slice(0, 2).map((participant) => <span key={participant.user_id}><small>{participant.isMe ? "باشگاه شما" : "حریف"}</small><b>{Number(detail.game.state.finalScores?.[participant.user_id] ?? detail.game.state.roundResults?.at(-1)?.scores?.[participant.user_id] ?? participant.score).toLocaleString("fa-IR")}</b></span>)}</div>
              </div>}
{detail.game.game_type === "penalty" && (detail.game.state.roundResults?.length ?? 0) > 0 && <GroupPenaltyReplay rounds={detail.game.state.roundResults ?? []} participants={detail.participants} currentUserId={detail.currentUserId} />}
                            {detail.game.game_type === "draft" && detail.game.state.resolvedLineups && <DraftLineupReplay lineups={detail.game.state.resolvedLineups} participants={detail.participants} winnerUserId={detail.game.winner_user_id} />}
              {detail.game.game_type === "draft" && detail.game.state.matchResult && (
                <section className="draft-match-result" aria-label="نتیجه مسابقه پنج به پنج">
                  <span className="draft-match-kicker">۵ در برابر ۵ · نتیجه مسابقه</span>
                  <div className="draft-match-score"><strong>{detail.game.state.matchResult.team1Goals.toLocaleString("fa-IR")}</strong><span>—</span><strong>{detail.game.state.matchResult.team2Goals.toLocaleString("fa-IR")}</strong></div>
                  <b>{detail.game.state.matchResult.winnerUserId===detail.currentUserId?"پیروزی تیم شما":detail.game.state.matchResult.winnerUserId?"پیروزی حریف":"مسابقه مساوی شد"}</b>
                  {detail.game.state.matchResult.shootout&&<small>ضربات تعیین‌کننده: {detail.game.state.matchResult.shootout.team1.toLocaleString("fa-IR")} - {detail.game.state.matchResult.shootout.team2.toLocaleString("fa-IR")}</small>}
                  <ol>{(detail.game.state.matchResult.events??[]).map((event,index)=><li key={`${event.minute}-${index}`}>دقیقه {event.minute.toLocaleString("fa-IR")} · {event.teamUserId===detail.participants[0]?.user_id?"تیم اول":"تیم دوم"} · گل</li>)}</ol>
                </section>
              )}
              {detail.game.game_type === "draft" && <div className="final-lineups">
                <strong>ترکیب منتخب دو تیم</strong>
                {detail.participants.slice(0,2).map((participant,index)=><div className="final-team" key={participant.user_id}>
                  <b>{participant.isMe?"تیم شما":`تیم حریف ${index}`}</b>
                  <div>{(participant.picks??[]).map((player)=> <span key={player.id}><i>✦</i>{player.full_name}<small>{player.overall}</small></span>)}</div>
                </div>)}
              </div>}
              <p>نتیجه بر اساس امتیازهای ثبت‌شده در سرور نمایش داده می‌شود.</p>
              <button type="button" onClick={() => { setDetail(null); void loadOverview(); }}>بازگشت به چالش‌ها</button>
            </div>
          )}
        </div></div>, document.body) : null) : (
        <>
          {chatId && <nav className="group-subnav" aria-label="بخش‌های گروه">
            <button type="button" className={groupPanel === "games" ? "active" : ""} onClick={() => setGroupPanel("games")}>🎮 چالش‌ها</button>
            <button type="button" className={groupPanel === "league" ? "active" : ""} onClick={() => setGroupPanel("league")}>🏆 لیگ محلی</button>
            <button type="button" className={groupPanel === "wallet" ? "active" : ""} onClick={() => setGroupPanel("wallet")}>🪙 کیف پول</button>
            <button type="button" className={groupPanel === "missions" ? "active" : ""} onClick={() => setGroupPanel("missions")}>🎯 مأموریت‌ها</button>
          </nav>}
          <div hidden={groupPanel !== "games"}>
          <h3>چالش‌های گروه</h3>
          {games.length === 0 ? <p className="muted">چالش فعالی وجود ندارد. با دستور «چالش» نوع بازی را انتخاب کن یا مستقیم «چالش درفت» را بفرست.</p> : (
            <div className="game-list">
              {games.slice(0, 5).map((game) => (
                <article className="game-row" key={game.id}>
                  <div>
                    <strong>{gameLabels[game.game_type]}</strong>
                    <p>{game.title}</p>
                    <small>{game.status === "open" ? "در انتظار شرکت‌کننده" : game.status === "active" ? "در حال اجرا" : "پایان‌یافته"} · {game.participants?.length ?? 0}/{game.max_participants} نفر · ورودی {Number(game.entry_fee).toLocaleString("fa-IR")} · جایزه {Number(game.prize_pool).toLocaleString("fa-IR")}</small>
                  </div>
                  <button type="button" disabled={busy} onClick={() => void openGame(game.id)}>مشاهده</button>
                </article>
              ))}
            </div>
          )}

          </div>
          <div hidden={groupPanel !== "league"}>
          <section className="local-league">
            <div className="local-league-head">
              <div><h3>لیگ محلی گروه</h3><small>{localLeague?.league?.first_match_delay_minutes ? `اولین مسابقه ${localLeague.league.first_match_delay_minutes} دقیقه پس از شروع لیگ` : "مسابقات ساعت ۲۳:۰۰ به وقت تهران"}</small></div>
              {localLeague?.treasury && <strong>خزانه گروه: {Number(localLeague.treasury.balance).toLocaleString("fa-IR")}</strong>}
            </div>
            <nav className="local-league-tabs" aria-label="نمای لیگ محلی">
              <button className={localLeagueView==="overview"?"active":""} onClick={()=>setLocalLeagueView("overview")}>وضعیت</button>
              <button className={localLeagueView==="schedule"?"active":""} onClick={()=>setLocalLeagueView("schedule")}>برنامه</button>
              <button className={localLeagueView==="table"?"active":""} onClick={()=>setLocalLeagueView("table")}>جدول</button>
              <button className={localLeagueView==="bracket"?"active":""} onClick={()=>setLocalLeagueView("bracket")}>حذفی</button>
              <button className={localLeagueView==="players"?"active":""} onClick={()=>setLocalLeagueView("players")}>بازیکنان</button>
              <button className={localLeagueView==="rewards"?"active":""} onClick={()=>setLocalLeagueView("rewards")}>جوایز</button>
            </nav>
            {!localLeague ? <p className="muted">وضعیت لیگ محلی بارگذاری نشده است.</p> : !localLeague.groupLinked ? <p className="muted">ابتدا مدیر گروه باید گروه را به یازده متصل کند.</p> : (
              <>
                {localLeagueView==="overview" && <>
                  <p className="league-status">
                    {!localLeague.league ? "لیگ هنوز ایجاد نشده" :
                      localLeague.league.status==="cancelled" ? "ثبت‌نام قبلی لغو شده" :
                      localLeague.league.status==="completed" ? "لیگ پایان یافته" :
                      localLeague.league.competition_id ? "لیگ در حال برگزاری است" :
                      localLeague.league.enabled ? "مهلت ثبت‌نام فعال است" : "ثبت‌نام غیرفعال است"}
                    {" · "}{localLeague.entries.length} باشگاه · حداقل {localLeague.league?.minimum_teams ?? 4} باشگاه
                  </p>
                  {localLeague.league?.format && <small>نوع مسابقات: {localLeague.league.format==="knockout"?"حذفی":"دوره‌ای"}</small>}
                  {localLeague.league?.registration_deadline_at && !localLeague.league.competition_id && localLeague.league.status==="registration" &&
                    <p>پایان مهلت: {new Date(localLeague.league.registration_deadline_at).toLocaleString("fa-IR")}</p>}
                  {(!localLeague.league || ["cancelled","completed"].includes(localLeague.league.status ?? "")) && localLeague.isAdmin && <>
                    <label htmlFor="local-league-format">نوع لیگ</label>
                    <select id="local-league-format" value={localLeagueFormat} onChange={(event) => setLocalLeagueFormat(event.target.value)}>
                      <option value="round_robin">دوره‌ای</option><option value="knockout">حذفی</option>
                    </select>
                    <button type="button" disabled={busy} onClick={() => void localLeagueAction("activate")}>🏆 ایجاد لیگ و شروع مهلت {registrationWindowLabel(localLeague.league?.registration_minutes)}</button>
                  </>}
                  {localLeague.league?.status==="registration" && localLeague.league.enabled && !localLeague.league.competition_id &&
                    new Date(localLeague.league.registration_deadline_at ?? 0).getTime()>Date.now() &&
                    !localLeague.entries.some((entry) => entry.user_id === localLeague.currentUserId) &&
                    <button type="button" disabled={busy} onClick={() => void localLeagueAction("join")}>⚽ ثبت‌نام باشگاه من</button>}
                  {localLeague.isAdmin && localLeague.league?.status==="registration" && localLeague.league.enabled &&
                    <button type="button" className="cancel" disabled={busy} onClick={() => void localLeagueAction("disable")}>لغو ثبت‌نام</button>}
                  {localLeague.entries.length>0 && <div className="league-entries">
                    {localLeague.entries.slice(0,3).map((entry,index)=><div className="wallet-row" key={entry.club_id}>
                      <span>{index+1}. {entry.club?.name??entry.club_id.slice(0,8)}</span><small>{entry.club?.slug??""}</small>
                    </div>)}
                    {localLeague.entries.length>3 && <small>و {localLeague.entries.length-3} باشگاه دیگر</small>}
                  </div>}
                  {localLeague.league?.status==="registration" && <small>پس از {registrationWindowLabel(localLeague.league?.registration_minutes)}، با حداقل {localLeague.league?.minimum_teams ?? 4} باشگاه لیگ خودکار شروع می‌شود؛ در غیر این صورت لغو خواهد شد.</small>}
                </>}
                {localLeagueView==="schedule" && <>
                  <h4>مسابقات پیش‌رو</h4>
                  {localLeague.upcomingMatches?.slice(0,3).map(match=><div className="wallet-row" key={match.id}>
                    <span>{match.home?.name??"میزبان"} – {match.away?.name??"میهمان"}</span>
                    <small>{new Date(match.kickoff_at).toLocaleString("fa-IR",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"})}</small>
                  </div>)}
                  {!localLeague.upcomingMatches?.length && <small>مسابقه برنامه‌ریزی‌شده‌ای باقی نمانده است.</small>}
                  <h4>آخرین نتایج</h4>
                  {localLeague.recentResults?.slice(0,2).map(match=><div className="wallet-row" key={match.id}>
                    <span>{match.home?.name??"میزبان"} – {match.away?.name??"میهمان"}</span>
                    <strong>{match.home_score} : {match.away_score}</strong>
                    <button type="button" className="secondary-button" onClick={()=>setLocalLeagueSimulationId(match.id)}>🎬 بازپخش مسابقه</button>
                  </div>)}
                  {localLeagueSimulationId && <MatchSimulation matchId={localLeagueSimulationId} accessToken={accessToken} onClose={()=>setLocalLeagueSimulationId("")} />}
                </>}
                {localLeagueView==="table" && <>
                  <h4>جدول رده‌بندی</h4>
                  {localLeague.standings.slice(0,6).map((row,index)=><div className="wallet-row" key={row.club_id}>
                    <span>{index+1}. {row.club?.name??row.club_id.slice(0,8)}</span>
                    <strong>{row.points} امتیاز · {row.played} بازی · {row.goals_for-row.goals_against}+</strong>
                  </div>)}
                  {!localLeague.standings.length && <small>جدول پس از شروع مسابقات نمایش داده می‌شود.</small>}
                </>}
                {localLeagueView==="bracket" && <>
                  <h4>جدول حذفی</h4>
                  {localLeague.league?.format!=="knockout" ? <small>این لیگ به‌صورت دوره‌ای برگزار می‌شود.</small> :
                    localLeague.bracket?.slice(0,6).map(slot=><div className="wallet-row" key={slot.round_no+"-"+slot.match_no}>
                      <span>مرحله {slot.round_no} · {slot.home?.name??"—"} / {slot.away?.name??"—"}</span>
                      <small>{slot.winner?.name??(slot.resolved?"پایان":"در انتظار")}</small>
                    </div>)}
                </>}
                {localLeagueView==="players" && <>
                  <h4>بهترین بازیکنان بر اساس میانگین امتیاز</h4>
                  {localLeague.topPlayers?.slice(0,3).map((player,index)=><div className="wallet-row" key={player.player_id}>
                    <span>{index+1}. {player.player?.full_name??"بازیکن"} · {player.club?.name??""}</span>
                    <strong>{(player.rating_total/Math.max(1,player.appearances)).toFixed(1)} امتیاز · {player.appearances} بازی</strong>
                  </div>)}
                  <h4>آقایان گل</h4>
                  {localLeague.topScorers?.slice(0,2).map((player,index)=><div className="wallet-row" key={player.player_id}>
                    <span>{index+1}. {player.player?.full_name??"بازیکن"} · {player.club?.name??""}</span>
                    <strong>{player.goals} گل</strong>
                  </div>)}
                  {!localLeague.topPlayers?.length && <small>آمار بازیکنان پس از انجام مسابقات ثبت می‌شود.</small>}
                </>}
                {localLeagueView==="rewards" && <>
                  <h4>جوایز ثبت‌شده</h4>
                  {localLeague.rewards?.slice(0,4).map(reward=><div className="wallet-row" key={reward.id}>
                    <span>{reward.reward_type==="champion"?"قهرمان":reward.reward_type==="runner_up"?"نایب‌قهرمان":reward.reward_type==="top_four"?"چهار تیم برتر":reward.reward_type==="top_scorer"?"آقای گل":reward.reward_type==="best_player"?"بهترین بازیکن":"پاداش حضور"} · {reward.player?.full_name??reward.club?.name??""}</span>
                    <strong>{Number(reward.group_currency).toLocaleString("fa-IR")} ارز · {Number(reward.coins).toLocaleString("fa-IR")} سکه</strong>
                  </div>)}
                  {!localLeague.rewards?.length && <small>جوایز پس از پایان لیگ به‌صورت خودکار پرداخت می‌شوند.</small>}
                  <small>خزانه میزبان: {Number(localLeague.treasury?.balance??0).toLocaleString("fa-IR")} ارز گروهی · مجموع دریافتی {Number(localLeague.treasury?.total_earned??0).toLocaleString("fa-IR")}</small>
                </>}
              </>
            )}
          </section>

          </div>
          <div hidden={groupPanel !== "wallet"}>
          <h3>گردش کیف پول گروه</h3>
          {walletTransactions.length === 0 ? <p className="muted">هنوز تراکنشی ثبت نشده است.</p> : (
            <div className="mission-list">
              {walletTransactions.slice(0, 4).map((transaction) => (
                <article className="wallet-row" key={transaction.id}>
                  <span>{transaction.reason === "challenge_entry" ? "ورودی چالش" : transaction.reason === "challenge_entry_refund" ? "بازگشت ورودی" : transaction.reason === "challenge_prize" ? "جایزه چالش" : "پاداش مأموریت"}</span>
                  <strong className={transaction.amount >= 0 ? "positive" : "negative"}>{transaction.amount > 0 ? "+" : ""}{Number(transaction.amount).toLocaleString("fa-IR")} سکه</strong>
                </article>
              ))}
            </div>
          )}
          </div>
          <div hidden={groupPanel !== "missions"}>
          <h3>مأموریت‌های گروه</h3>
          {missions.length === 0 ? <p className="muted">مأموریتی برای این گروه تعریف نشده است.</p> : (
            <div className="mission-list">
              {missions.slice(0, 4).map((mission) => {
                const complete = mission.progress >= mission.target_count;
                return (
                  <article className="mission-row" key={mission.id}>
                    <div>
                      <strong>{mission.title}</strong>
                      <p>{mission.description}</p>
                      <small>{mission.cadence === "daily" ? "روزانه" : mission.cadence === "weekly" ? "هفتگی" : mission.cadence === "monthly" ? "ماهانه" : "مشارکتی"} · {mission.progress}/{mission.target_count} · پاداش {Number(mission.reward_coins).toLocaleString("fa-IR")} سکه</small>
                    </div>
                    <button type="button" disabled={busy || !complete || Boolean(mission.claimedAt)} onClick={() => void claimMission(mission.id)}>{mission.claimedAt ? "دریافت‌شده" : complete ? "دریافت پاداش" : "در حال انجام"}</button>
                  </article>
                );
              })}
            </div>
          )}
          </div>
          <button type="button" className="refresh" disabled={busy || !chatId} onClick={() => void loadOverview()}>به‌روزرسانی</button>
        </>
      )}

      <style jsx>{`
        .group-subnav { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:5px; margin:10px 0; padding:4px; border:1px solid #34465f; border-radius:12px; background:#0b1422; }
        .group-subnav button { padding:8px 4px; font-size:11px; background:transparent; color:#b9c8dc; }
        .group-subnav button.active { background:#28517b; color:white; }
        .group-games { margin-top:4px; padding:9px; }
        .group-connect[hidden] { display:none; }
        .group-subnav + div { min-height:0; }
        .local-league { margin:8px 0; padding:10px; border:1px solid #435a78; border-radius:12px; background:#142238; }
        .local-league-head { display:flex; justify-content:space-between; align-items:center; gap:8px; }
        .local-league-head strong { font-size:11px; color:#9be0b2; }
        .local-league-tabs { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:3px; margin:8px 0; }
        .local-league-tabs button { padding:6px 2px; font-size:10px; background:#1a2a40; color:#c8d7e8; }
        .local-league-tabs button.active { background:#28517b; color:#fff; }
        .local-league .wallet-row { padding:6px 8px; font-size:11px; gap:6px; }
        .local-league .wallet-row small,.local-league small { font-size:10px; color:#aebbd0; }
        .local-league h4 { margin:8px 0 5px; font-size:12px; }
        .local-league label { display:block; font-size:11px; margin:6px 0 3px; }
        .local-league select { width:100%; padding:7px; margin-bottom:6px; }
        .local-league > button { margin:4px; }
        .league-entries { display:grid; gap:4px; margin-top:8px; }
        .league-status { color:#d7e5f8; font-weight:bold; font-size:12px; }
        .local-league > button { margin:4px; }
        .league-entries,.league-standings { display:grid; gap:8px; margin-top:12px; }
        .league-status { color:#d7e5f8; font-weight:bold; }
        .group-games { margin-top: 22px; padding: 18px; border: 1px solid #34465f; border-radius: 16px; background: #0e1928; }
        .group-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
        h2,h3,h4,h5 { margin: 0 0 10px; }
        p { color:#aebbd0; line-height:1.8; margin:6px 0 12px; }
        .wallet { background:#173c34; padding:10px 12px; border-radius:12px; display:grid; gap:4px; min-width:120px; }
        .wallet small,.game-row small,.mission-row small,.participant span,.participant small { color:#aebbd0; }
        .wallet-row { display:flex; justify-content:space-between; padding:9px 12px; border:1px solid #34465f; border-radius:10px; background:#111f31; }
        .positive { color:#6fdaa4; } .negative { color:#ff9a9a; }
        .group-connect { display:flex; gap:10px; align-items:end; margin:14px 0; }
        label { display:grid; gap:6px; flex:1; font-size:13px; }
        input,select { width:100%; padding:11px; border-radius:10px; border:1px solid #34465f; background:#0b1422; color:white; font:inherit; }
        button { border:0; border-radius:10px; padding:10px 13px; background:#3478db; color:white; font:inherit; cursor:pointer; }
        button:disabled { opacity:.5; cursor:not-allowed; }
        .notice { padding:10px; border-radius:10px; background:#28384e; }
        .game-list,.mission-list { display:grid; gap:9px; margin:10px 0 18px; }
        .game-row,.mission-row,.participant { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px; border:1px solid #34465f; border-radius:12px; background:#111f31; }
        .game-row p,.mission-row p { margin:4px 0; }
        .game-row button,.mission-row button { flex-shrink:0; }
        .game-detail { margin-top:16px; border-top:1px solid #34465f; padding-top:14px; }
        .back { background:#34465f; margin-bottom:12px; }
        .cancel { width:100%; margin-top:10px; background:#8b3941; }
        .timer { color:#ffd166; font-weight:bold; }
        .participants { display:grid; gap:8px; margin:12px 0; }
        .participant { align-items:flex-start; flex-direction:column; }
        .join-panel,.action-panel,.draft-panel,.result { padding:14px; margin-top:14px; border:1px solid #34465f; border-radius:12px; background:#142238; }
        .join-panel button { width:100%; margin-top:10px; }

        .draft-panel { overflow:hidden; background:radial-gradient(ellipse at 50% 0%,#315b83 0%,#142238 54%,#0c1929 100%); }
        .draft-panel > h4 { color:#ffe19a; font-size:17px; text-shadow:0 2px 12px #0009; }
        .card-pool { margin:14px -2px; padding:12px 8px; border:1px solid #c49b4e55; border-radius:16px; background:linear-gradient(145deg,#10253b,#172f4a); }
        .card-pool h5 { color:#e8d39a; text-align:center; }
        .card-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
        .collectible-card { position:relative; min-height:210px; overflow:hidden; align-content:space-between; padding:10px 9px 12px; border:1px solid #d6b76c!important; border-radius:15px!important; background:radial-gradient(circle at 50% 34%,#4b7398,#152d49 58%,#09182b)!important; box-shadow:0 9px 18px #0008,inset 0 1px #fff8,inset 0 -18px 25px #0005!important; text-align:center!important; }
        .collectible-card:before { content:""; position:absolute; inset:5px; border:1px solid #f6d88c77; border-radius:10px; pointer-events:none; }
        .collectible-card:after { content:""; position:absolute; width:130px; height:130px; top:28px; left:50%; transform:translateX(-50%); border:1px solid #fff2; border-radius:50%; box-shadow:0 0 0 10px #ffffff08,0 0 0 22px #ffffff06; pointer-events:none; }
        .collectible-card.mythic { border-color:#e7c46e!important; background:radial-gradient(circle at 50% 35%,#936b38,#47301d 55%,#1e1720)!important; }
        .card-topline { display:flex; justify-content:space-between; align-items:center; color:#ffe8ae; font-size:9px; letter-spacing:1px; }
        .card-topline small { color:#e2d5b6; font-size:8px; }
        .card-art { position:relative; display:grid; place-items:center; min-height:100px; }
        .card-orbit { position:absolute; width:88px; height:88px; border:2px solid #f4d48a88; border-radius:50%; box-shadow:0 0 22px #f0c56c55,inset 0 0 20px #fff2; }
        .card-shirt { z-index:1; display:grid; place-items:center; width:63px; height:70px; clip-path:polygon(20% 0,38% 8%,62% 8%,80% 0,100% 22%,82% 39%,75% 29%,75% 100%,25% 100%,25% 29%,18% 39%,0 22%); background:linear-gradient(110deg,#f7d98c,#a77b35 52%,#fce8ad); color:#563b1b; font-size:26px; font-style:normal; filter:drop-shadow(0 7px 5px #0008); }
        .collectible-card.mythic .card-shirt { background:linear-gradient(110deg,#f4e8ff,#aa72db 52%,#5d348c); color:#32184f; }
        .card-art > b { position:absolute; right:4px; bottom:0; color:#fff1c4; font-size:24px; text-shadow:0 2px 7px #000; }
        .collectible-card > strong { color:#fff2ce; font-size:13px; }
        .collectible-card .card-position { color:#e9d29a; font-size:9px; }
        .collectible-card .card-pick-hint { color:#c5d7e8; font-size:8px; }
        .collectible-card:disabled { opacity:.48; filter:grayscale(.65); }
        .penalty-arena { position:relative; overflow:hidden; margin-top:12px; padding:12px 9px 14px; border:1px solid #477a69; border-radius:18px; background:linear-gradient(180deg,#101c2c,#123b35 55%,#0c2c26); box-shadow:inset 0 1px #ffffff1c,0 12px 24px #0007; }
        .stadium-crowd { display:grid; justify-items:center; gap:4px; padding:5px 0 12px; color:#93a9b7; font-size:9px; }
        .stadium-crowd b { color:#ffe3a0; font-size:12px; letter-spacing:1px; }
        .penalty-goal { position:relative; width:min(100%,330px); height:150px; margin:0 auto; overflow:hidden; border:5px solid #e6e5d9; border-bottom:0; border-radius:7px 7px 0 0; background:linear-gradient(180deg,#8bb6c0 0%,#4e8490 48%,#28624d 100%); box-shadow:0 0 22px #bce8e788,inset 0 0 0 2px #ffffff55; }
        .goal-net { position:absolute; inset:0; opacity:.35; background-image:linear-gradient(#fff 1px,transparent 1px),linear-gradient(90deg,#fff 1px,transparent 1px); background-size:17px 17px; transform:perspective(180px) rotateX(-5deg); }
        .keeper-figure { position:absolute; z-index:2; left:50%; bottom:0; width:76px; height:116px; transform:translateX(-50%); transition:transform .7s cubic-bezier(.2,.8,.2,1); }
        .keeper-figure:before { content:""; position:absolute; top:0; left:50%; width:27px; height:27px; transform:translateX(-50%); border-radius:50%; background:linear-gradient(145deg,#f5c89a,#9a6545); box-shadow:0 0 0 4px #ffffff33; }
        .keeper-figure i { position:absolute; left:50%; top:28px; width:43px; height:58px; transform:translateX(-50%); border-radius:13px 13px 5px 5px; background:linear-gradient(100deg,#f4c84e,#a66d1e 55%,#f8dc7b); box-shadow:inset 0 2px #fff8,0 5px 9px #0005; }
        .keeper-figure b,.keeper-figure span { position:absolute; top:43px; width:42px; height:14px; border-radius:12px; background:#e9bd8d; }
        .keeper-figure b { left:-3px; transform:rotate(25deg); } .keeper-figure span { right:-3px; transform:rotate(-25deg); }
        .keeper-ready { animation:keeperAnticipate .7s ease-in-out infinite alternate; }
        .keeper-figure.dive-left { transform:translateX(-50%) translateX(-65px) rotate(-38deg) scale(.82); transform-origin:bottom center; }
        .keeper-figure.dive-right { transform:translateX(-50%) translateX(65px) rotate(38deg) scale(.82); transform-origin:bottom center; }
        .keeper-figure.dive-center { transform:translateX(-50%) scale(1.08); transform-origin:bottom center; }
        .penalty-ball { position:absolute; z-index:4; bottom:8px; left:50%; font-size:25px; transform:translateX(-50%); filter:drop-shadow(0 4px 3px #0008); }
        .ball-shot { animation:ballKick .9s cubic-bezier(.2,.7,.3,1) forwards; }
        .penalty-ball.shot-left { --shot-x:25%; }
        .penalty-ball.shot-center { --shot-x:50%; }
        .penalty-ball.shot-right { --shot-x:75%; }
        @keyframes ballKick { 0% { left:50%; bottom:8px; transform:translateX(-50%) scale(1); } 65% { left:var(--shot-x,54%); bottom:100px; transform:translateX(-50%) scale(.75); } 100% { left:var(--shot-x,54%); bottom:112px; transform:translateX(-50%) scale(.55); } }
        .goal-label { position:absolute; right:8px; top:7px; color:#fff; font-size:9px; text-shadow:0 1px 4px #000; }
        .penalty-grass { position:relative; display:flex; justify-content:center; align-items:center; height:35px; color:#b5d6bf; font-size:9px; background:repeating-linear-gradient(90deg,#1d6247 0 30px,#20583f 30px 60px); }
        .penalty-grass i { position:absolute; left:50%; top:-4px; width:12px; height:5px; border-radius:50%; background:#fff; }
        .penalty-controls { display:grid; gap:8px; padding-top:12px; text-align:center; }
        .penalty-controls > strong { color:#ffe9b0; font-size:12px; }
        .shot-choice { display:grid; justify-items:center; gap:3px; min-height:55px; padding:6px!important; border:1px solid #c8aa62!important; background:linear-gradient(145deg,#315c4a,#173b30)!important; box-shadow:inset 0 1px #fff3,0 4px 8px #0005; }
        .shot-choice span { color:#ffdf8d; font-size:22px; }
        .shot-choice:disabled { opacity:.65; }
        .match-result { position:relative; overflow:hidden; text-align:center; border-color:#c7a45d; background:radial-gradient(ellipse at 50% 0%,#315d72,#14263a 60%,#0b1728); }
        .result-lights { font-size:30px; filter:drop-shadow(0 0 12px #f4d88c); }
        .result-kicker { color:#e8cc83; font-size:9px; letter-spacing:2px; }
        .match-result h4 { margin:8px 0 15px; color:#fff0be; font-size:18px; }
        .result-scoreboard { display:grid; grid-template-columns:1fr 1fr; gap:9px; margin:12px 0; }
        .score-team { display:grid; justify-items:center; gap:3px; padding:13px 7px; border:1px solid #b89b5b88; border-radius:14px; background:linear-gradient(145deg,#1e3d52,#102437); }
        .score-crest { font-size:25px; } .score-team small { color:#b7cadd; font-size:9px; } .score-team strong { color:#ffe39a; font-size:28px; } .score-team em { color:#a9c1d3; font-size:9px; font-style:normal; }

        .draft-match-simulation { margin:15px 0; padding:10px; border:1px solid #648d83; border-radius:15px; background:linear-gradient(145deg,#0b302c,#10243a); }
        .simulation-heading { display:flex; justify-content:space-between; align-items:center; gap:8px; color:#ffe4a1; }
        .simulation-heading > span { font-size:22px; }
        .simulation-heading > div { display:grid; gap:2px; text-align:center; }
        .simulation-heading b { font-size:12px; }
        .simulation-heading small { color:#afc8d1; font-size:9px; }
        .simulation-pitch { position:relative; display:grid; grid-template-columns:1fr 1fr; gap:9px; overflow:hidden; margin-top:10px; padding:12px 8px; border:2px solid #d7e9d1aa; border-radius:10px; background:repeating-linear-gradient(90deg,#246b49 0 38px,#1e6041 38px 76px); }
        .pitch-half-line { position:absolute; top:0; bottom:0; left:50%; border-left:1px solid #ffffff88; }
        .pitch-center-circle { position:absolute; top:50%; left:50%; width:56px; height:56px; transform:translate(-50%,-50%); border:1px solid #ffffff88; border-radius:50%; }
        .pitch-team { z-index:1; display:grid; justify-items:center; align-content:start; gap:7px; min-width:0; }
        .pitch-team > b { color:#fff0bd; font-size:10px; text-shadow:0 2px 4px #000; }
        .pitch-player { display:grid; justify-items:center; gap:1px; width:100%; max-width:130px; min-width:0; padding:5px 3px; border:1px solid #ffffff77; border-radius:8px; background:#092c25d9; box-shadow:0 3px 7px #0005; text-align:center; }
        .pitch-player > span { font-size:14px; }
        .pitch-player small { width:100%; overflow:hidden; color:#f0f6e8; font-size:8px; text-overflow:ellipsis; white-space:nowrap; }
        .pitch-player em { color:#ffe08b; font-size:9px; font-style:normal; font-weight:900; }
        .pitch-player.keeper-marker { border-color:#f2d07c; background:#59441fcf; }
        .simulation-caption { margin:8px 2px 0!important; color:#b6cbd2!important; font-size:9px; line-height:1.7!important; }

        .final-lineups { display:grid; gap:9px; margin-top:15px; text-align:right; }
        .final-lineups > strong { color:#f5dda1; }
        .final-team { padding:9px; border:1px solid #47627a; border-radius:11px; background:#0d2032; }
        .final-team > b { color:#e8d5a1; font-size:11px; }
        .final-team > div { display:flex; flex-wrap:wrap; gap:5px; margin-top:7px; }
        .final-team > div > span { display:flex; align-items:center; gap:4px; padding:5px 7px; border-radius:7px; background:#1b3950; color:#dce9f2; font-size:9px; }
        .final-team i { color:#f2d17d; font-style:normal; } .final-team small { color:#ffe6a1; }
        @keyframes keeperAnticipate { from { transform:translateX(-50%) rotate(-2deg); } to { transform:translateX(-50%) rotate(2deg); } }
        @media(max-width:520px) { .collectible-card { min-height:190px; } .penalty-goal { height:130px; } .keeper-figure { transform:translateX(-50%) scale(.85); transform-origin:bottom; } .result-scoreboard { gap:6px; } }
        @media(prefers-reduced-motion:reduce) { .keeper-figure,.penalty-ball { animation:none!important; transition:none!important; } }

        .card-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; margin:12px 0; }
        .player-card { display:grid; text-align:right; gap:5px; background:#1c2c44; border:1px solid #506b91; min-width:0; }
        .player-card span { color:#ffcf70; }
        .player-card small { color:#b9c8dc; }
        .choice-row,.answers { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; }
        .answers { grid-template-columns:repeat(2,minmax(0,1fr)); }
        .refresh { width:100%; background:#34465f; }
        .resolved-lineups { display:grid; gap:10px; margin-top:14px; }
        .lineups { white-space:pre-wrap; overflow-wrap:anywhere; color:#c5d5ea; }
        @media(max-width:520px) { .group-head,.group-connect { flex-direction:column; align-items:stretch; } .wallet { width:100%; } .game-row,.mission-row { align-items:stretch; flex-direction:column; } .card-grid { grid-template-columns:1fr 1fr; } }
      `}</style>
    </section>
  );
}
