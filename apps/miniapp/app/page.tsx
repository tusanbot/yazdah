"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import GroupGames from "../components/GroupGames";
import AdminSpecialPlayerTools from "../components/AdminSpecialPlayerTools";
import MatchSimulation from "../components/MatchSimulation";
import FriendlyMatches from "../components/FriendlyMatches";
import LineupPitchEditor from "../components/LineupPitchEditor";

declare global {
  interface Window {
    Telegram?: {
      WebApp?: {
        initData?: string;
        ready?: () => void;
        expand?: () => void;
      };
    };
  }
}

type AuthResult = {
  accessToken: string;
  user: { id: string; first_name: string; username?: string | null };
};
type MarketListing = { id: string; asking_price: number; listed_at: string; player: { id: string; full_name: string; position: string; overall: number; potential: number; nationality_code: string | null }; seller: { id: string; name: string; slug: string } };
type FreeAgentPlayer = { id: string; full_name: string; nationality_code: string | null; position: string; overall: number; potential: number; ordinary_tier: string | null; per_match_wage: number };
type StaffMarketListing = { id: string; full_name: string; staff_role: string; staff_tier: "ordinary" | "professional" | "legendary"; specialty: string | null; skill: number; weekly_wage: number; signing_fee: number; effect_profile: Record<string, number>; required_club_level: number };
type TransferOffer = { id: string; listing_id: string; player_id: string; buyer_club_id: string; seller_club_id: string; offer_type: "transfer" | "swap" | "loan"; offer_amount: number; counter_amount: number | null; loan_days: number | null; status: string; player: { full_name: string; position: string; overall: number } | null; buyer: { name: string } | null; seller: { name: string } | null; swap_player?: { full_name: string } | null };
type OwnListing = { id: string; player_id: string; asking_price: number; status: string };
type ClubMatch = { id: string; competition_id: string | null; home_club_id: string; away_club_id: string; kickoff_at: string; status: string; home_score: number | null; away_score: number | null; competition: { name: string; competition_type: string; season: number } | null };
type PyramidLeagueDashboard = {
  tier: { id: number; tierNo: number; name: string } | null;
  settings: { kickoffTime: string; timezone: string } | null;
  queue: { status: "waiting" | "assigned"; joinedAt: string; competitionId: string | null; position: number; waitingCount: number } | null;
  currentSeason: { id: string; competitionId: string; seasonNo: number; status: string; startedAt: string; completedAt: string | null; name: string } | null;
  history: { competitionId: string; seasonNo: number; status: string; championClubId: string | null; promoted: string[]; relegated: string[]; startedAt: string; completedAt: string | null }[];
  standings: { clubId: string; clubName: string; points: number; played: number; wins: number; draws: number; losses: number; goalsFor: number; goalsAgainst: number; goalDifference: number }[];
  matches: { id: string; homeClubId: string; homeClubName: string; awayClubId: string; awayClubName: string; kickoffAt: string; round: number; status: string; homeScore: number | null; awayScore: number | null; playerOfMatchId: string | null }[];
  topScorers: { playerId: string; playerName: string; clubId: string; clubName: string; goals: number; appearances: number; averageRating: number }[];
  bestPlayers: { playerId: string; playerName: string; clubId: string; clubName: string; appearances: number; goals: number; averageRating: number; playerOfMatchCount: number }[];
};
type SquadPlayer = { id: string; full_name: string; nationality_code: string | null; position: string; overall: number; potential: number; fitness: number; morale: number; contract_until: string | null; weekly_wage: number; contract_type?: "club" | "appearance"; per_match_wage?: number; player_class: "ordinary" | "professional" | "special"; ordinary_tier: "base" | "prospect" | "elite" | null; release_clause: number; acquisition_source: string; squad_slot: { slot_no: number }[] | null };
type StaffMember = { id: string; full_name: string; staff_role: string; staff_tier: "ordinary" | "professional" | "legendary"; specialty: string | null; skill: number; weekly_wage: number; signing_fee: number; generated_source: string; effect_profile: Record<string, number>; contract_until: string | null; released_at: string | null };
type AcademyProspect = { id: string; full_name: string; birth_date: string; nationality_code: string | null; position: string; potential: number; current_rating: number; development: number; status: "training" | "promoted" | "released" | "sold" | "loaned"; created_at: string; transfer_value: number };
type AcademyConfig = { enabled: boolean; academy_level: number; capacity: number; last_intake_month: string | null };
type AcademyOffer = { id: string; prospect_id: string; offer_type: "sale" | "loan"; asking_price: number; loan_days: number | null; player: { id: string; full_name: string; position: string; current_rating: number; potential: number; nationality_code: string | null } | null; seller: { id: string; name: string; slug: string } | null };
type AcademyLoan = { id: string; prospect_id: string; lender_club_id: string; borrower_club_id: string; ends_at: string; status: string; player: { id: string; full_name: string; position: string; current_rating: number; potential: number } | null };
type ShopItem = { item_key: string; category: "facility" | "equipment"; title: string; description: string; base_price: number; max_level: number; effect_profile: Record<string, number>; required_club_level: number; upgrade_level_step: number };
type ShopPack = { pack_key: "epic" | "legendary" | "iconic"; title: string; price: number; active: boolean };
type ShopFacility = { facility_key: string; level: number };
type ShopInventory = { item_key: string; quantity: number };
type ClubMission = { id: string; title: string; description: string; target_count: number; reward_coins: number; progress: number; claimedAt: string | null };
type FinanceTransaction = { id: string; reason: string; created_at: string; entries?: { amount: number | string; memo: string }[] | null };
type ClubFinance = { balance: number; updatedAt: string | null; periodDays: number; periodTransactionCount: number; periodTotals: { income: number; expenses: number; net: number } | null; transactions: FinanceTransaction[] };
type ClubUnion = { id: string; name: string; tag: string; leader_club_id: string; members?: { count: number }[] };
type AdminOverview = {
  role: string;
  stats: { users: number; clubs: number; matches: number; notificationsPending: number; notificationsFailed: number };
  recentAudit: { id: string; action: string; target_type: string; target_id: string | null; created_at: string }[];
  failedNotifications: { id: string; match_id: string; telegram_user_id: number | string; attempts: number; last_error: string | null; created_at: string }[];
};
type ClubProfile = {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  country_code: string | null;
  level: number;
  reputation: number;
  economy: { balance: number };
  tactics: { formation: string; mentality: string; tempo: string; pressing: string };
};

function countryFlag(code?: string | null): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return "";
  return String.fromCodePoint(...code.toUpperCase().split("").map((char) => 127397 + char.charCodeAt(0)));
}

function financeReasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    daily_sponsorship: "درآمد حامی مالی روزانه",
    competition_match_prize: "پاداش مسابقه رسمی",
    local_league_reward: "پاداش مسابقه لیگ محلی",
    local_league_final_reward: "پاداش نهایی لیگ محلی",
    shop_purchase: "خرید از فروشگاه",
    staff_upgrade: "ارتقای کادر فنی",
  };
  return labels[reason] ?? reason.replaceAll("_", " ");
}

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, "");


const staffTierRequirement = (tier: string) => tier === "legendary" ? 5 : tier === "professional" ? 3 : 1;
const staffTierMultiplier = (tier: string) => tier === "legendary" ? 30 : tier === "professional" ? 8 : 2;
const staffNextTier = (tier: string): "professional" | "legendary" | null =>
  tier === "ordinary" ? "professional" : tier === "professional" ? "legendary" : null;

function staffEffectProfile(role: string, skill: number): Record<string, number> {
  switch (role) {
    case "head_coach": return { match_tactics: skill / 1000, player_growth: skill / 2000, morale: skill / 2500 };
    case "coach": return { player_growth: skill / 1000 };
    case "technical": return { player_growth: skill / 1500, match_tactics: skill / 3000 };
    case "medical": return { injury_recovery: skill / 1000, injury_risk_reduction: skill / 1500 };
    case "fitness": return { fitness_recovery: skill / 1000, stamina: skill / 2000 };
    default: return { transfer_fee_discount: skill / 2000, scouting_quality: skill / 1000 };
  }
}

const shopEffectLabels: Record<string,string> = {
  training_growth: "افزایش رشد تمرین روزانه", player_growth: "افزایش رشد بازیکنان",
  fitness_recovery: "بازیابی آمادگی روزانه", recovery: "بهبود ریکاوری",
  injury_recovery: "بهبود بازگشت از مصدومیت", injury_risk_reduction: "کاهش ریسک مصدومیت",
  stamina: "افزایش استقامت", morale: "افزایش روحیه", match_tactics: "تقویت تاکتیک در مسابقه",
  commercial_income: "افزایش درآمد تجاری", match_income: "افزایش درآمد مسابقه",
  reputation: "افزایش اعتبار باشگاه", academy_quality: "افزایش کیفیت استعدادهای آکادمی",
  academy_capacity: "افزایش ظرفیت آکادمی", training_sessions: "جلسه تمرین اضافه",
  fitness_restore: "بازیابی آمادگی بازیکن", scouting_report: "گزارش استعدادیابی",
  transfer_fee_discount: "تخفیف هزینه انتقال", scouting_quality: "کیفیت استعدادیابی",
};

function shopEffectsText(profile: Record<string, number> | null | undefined, multiplier = 1): string {
  const entries = Object.entries(profile ?? {});
  if (!entries.length) return "اثر مشخصی ثبت نشده است.";
  return entries.map(([key, raw]) => {
    const value = Number(raw) * multiplier;
    const percentKeys = ["training_growth","player_growth","fitness_recovery","recovery","injury_recovery","injury_risk_reduction","stamina","match_tactics","commercial_income","match_income","reputation","academy_quality","transfer_fee_discount","scouting_quality"];
    const shown = percentKeys.includes(key) && Math.abs(value) <= 1
      ? Math.round(value * 100) + "٪"
      : key === "academy_capacity" ? "+" + value + " نفر"
      : key === "training_sessions" ? value + " جلسه"
      : key === "fitness_restore" ? "+" + value + " آمادگی"
      : key === "scouting_report" ? value + " گزارش"
      : "+" + value;
    return (shopEffectLabels[key] ?? key) + ": " + shown;
  }).join(" · ");
}

export default function HomePage() {
  const [clubName, setClubName] = useState("");
  const [clubSlug, setClubSlug] = useState("");
  const [city, setCity] = useState("");
  const [countryCode, setCountryCode] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<AuthResult | null>(null);
  const [clubId, setClubId] = useState("");
  const [clubProfile, setClubProfile] = useState<ClubProfile | null>(null);
  const [tactics, setTactics] = useState({ formation: "4-3-3", mentality: "balanced", tempo: "normal", pressing: "standard" });
  const [tacticsStatus, setTacticsStatus] = useState("");
  const [prospects, setProspects] = useState<AcademyProspect[]>([]);
  const [academy, setAcademy] = useState<AcademyConfig>({ enabled: false, academy_level: 1, capacity: 5, last_intake_month: null });
  const [academyIntake, setAcademyIntake] = useState(0);
  const [academyGrowth, setAcademyGrowth] = useState(0);
  const [academyBusy, setAcademyBusy] = useState(false);
  const [academyStatus, setAcademyStatus] = useState("");
  const [academyOffers, setAcademyOffers] = useState<AcademyOffer[]>([]);
  const [academyLoans, setAcademyLoans] = useState<AcademyLoan[]>([]);
  const [academyLoanDays, setAcademyLoanDays] = useState(14);
  const [players, setPlayers] = useState<SquadPlayer[]>([]);
  const [trainingPlan, setTrainingPlan] = useState("balanced");
  const [trainingStatus, setTrainingStatus] = useState("");
  const [contractStatus, setContractStatus] = useState("");
  const [matches, setMatches] = useState<ClubMatch[]>([]);
  const [clubFinance, setClubFinance] = useState<ClubFinance | null>(null);
  const [financeBusy, setFinanceBusy] = useState(false);
  const [financeStatus, setFinanceStatus] = useState("");
  const [matchBusyId, setMatchBusyId] = useState("");
  const [matchStatus, setMatchStatus] = useState("");
  const [leagueData, setLeagueData] = useState<PyramidLeagueDashboard | null>(null);
  const [leagueBusy, setLeagueBusy] = useState(false);
  const [leagueJoinBusy, setLeagueJoinBusy] = useState(false);
  const [leagueStatus, setLeagueStatus] = useState("");
  const [leagueSubTab, setLeagueSubTab] = useState("overview");
  const [matchCenterTab, setMatchCenterTab] = useState<"pyramid" | "club" | "friendly">("pyramid");
  const [leagueRound, setLeagueRound] = useState(1);
  const [selectedMatchSimulationId, setSelectedMatchSimulationId] = useState("");
  const [marketListings, setMarketListings] = useState<MarketListing[]>([]);
  const [ownListings, setOwnListings] = useState<OwnListing[]>([]);
  const [marketPrices, setMarketPrices] = useState<Record<string, string>>({});
  const [freeAgents, setFreeAgents] = useState<FreeAgentPlayer[]>([]);
  const [transferOffers, setTransferOffers] = useState<TransferOffer[]>([]);
  const [staffMarket, setStaffMarket] = useState<StaffMarketListing[]>([]);
  const [marketOfferType, setMarketOfferType] = useState<"transfer" | "swap" | "loan">("transfer");
  const [marketOfferAmount, setMarketOfferAmount] = useState("");
  const [marketSwapPlayerId, setMarketSwapPlayerId] = useState("");
  const [marketLoanDays, setMarketLoanDays] = useState(14);
  const [counterAmounts, setCounterAmounts] = useState<Record<string,string>>({});
  const [marketBusy, setMarketBusy] = useState(false);
  const [marketStatus, setMarketStatus] = useState("");
  const [marketPositionFilter, setMarketPositionFilter] = useState("all");
  const [selectedPlayerIds, setSelectedPlayerIds] = useState<string[]>([]);
  const [lineupStatus, setLineupStatus] = useState("");
  const [lineupBusy, setLineupBusy] = useState(false);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [staffBusy, setStaffBusy] = useState(false);
  const [staffStatus, setStaffStatus] = useState("");
  const [missions, setMissions] = useState<ClubMission[]>([]);
  const [unions, setUnions] = useState<ClubUnion[]>([]);
  const [communityBusy, setCommunityBusy] = useState(false);
  const [communityStatus, setCommunityStatus] = useState("");
  const [unionName, setUnionName] = useState("");
  const [unionTag, setUnionTag] = useState("");
  const [adminOverview, setAdminOverview] = useState<AdminOverview | null>(null);
  const [adminStatus, setAdminStatus] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [activeTab, setActiveTab] = useState("home");
  const [clubSubTab, setClubSubTab] = useState("squad");
  const [marketSubTab, setMarketSubTab] = useState("browse");
  const [communitySubTab, setCommunitySubTab] = useState("unions");
  const [selectedPlayer, setSelectedPlayer] = useState<SquadPlayer | null>(null);
  const [selectedMarketListing, setSelectedMarketListing] = useState<MarketListing | null>(null);
  const [shopCatalog, setShopCatalog] = useState<ShopItem[]>([]);
  const [shopPacks, setShopPacks] = useState<ShopPack[]>([]);
  const [shopFacilities, setShopFacilities] = useState<ShopFacility[]>([]);
  const [shopInventory, setShopInventory] = useState<ShopInventory[]>([]);
  const [shopBalance, setShopBalance] = useState(0);
  const [shopClubLevel, setShopClubLevel] = useState(1);
  const [shopReputation, setShopReputation] = useState(0);
  const [equipmentPlayerIds, setEquipmentPlayerIds] = useState<Record<string,string>>({});
  const [shopBusy, setShopBusy] = useState(false);
  const [shopSubTab, setShopSubTab] = useState("facilities");
  const [shopStatus, setShopStatus] = useState("");

  const slugHint = useMemo(() => clubSlug.trim().toLowerCase(), [clubSlug]);

  async function authenticateTelegram(): Promise<AuthResult> {
    // The Telegram script is loaded before hydration, but the WebApp bridge can
    // become available a moment later on slower clients. Give it a short grace period.
    let initData = window.Telegram?.WebApp?.initData;
    for (let attempt = 0; !initData && attempt < 60; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 50));
      initData = window.Telegram?.WebApp?.initData;
    }
    if (!initData) throw new Error("اطلاعات ورود تلگرام دریافت نشد. لینک مینی‌اپ را از دکمهٔ داخل گفت‌وگوی خصوصی ربات باز کن و مطمئن شو ربات و دامنهٔ مینی‌اپ درست تنظیم شده‌اند.");
    if (!API_URL) throw new Error("آدرس API تنظیم نشده است.");

    window.Telegram?.WebApp?.ready?.();
    window.Telegram?.WebApp?.expand?.();

    let response: Response;
    try {
      response = await fetch(`${API_URL}/auth/telegram`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData }),
        signal: AbortSignal.timeout(12000),
      });
    } catch (error) {
      console.error("Telegram auth request could not reach the API", error);
      throw new Error("ارتباط با API برقرار نشد. آدرس NEXT_PUBLIC_API_URL و تنظیم CORS_ORIGINS برای دامنهٔ مینی‌اپ را بررسی کن؛ اگر تنظیمات درست است، در دسترس بودن API را بررسی کن.");
    }
    const body = await response.json().catch(() => ({})) as { error?: string } & Partial<AuthResult>;
    if (!response.ok) throw new Error(body.error ?? `ورود با تلگرام ناموفق بود (کد ${response.status}).`);
    if (!body.accessToken || !body.user) throw new Error("پاسخ ورود API معتبر نیست؛ تنظیمات نسخهٔ API و مینی‌اپ را بررسی کن.");
    return body as AuthResult;
  }

  async function loadClubWorkspace(accessToken: string, club: ClubProfile): Promise<string[]> {
    setClubId(club.id);
    setClubProfile(club);
    setTactics(club.tactics);

    try { await loadPlayers(accessToken); return []; }
    catch (error) { console.error("Initial squad load failed", error); return []; }
  }

  useEffect(() => {
    let active = true;
    async function initialize() {
      setBusy(true);
      setStatus("در حال برقراری ورود امن با تلگرام…");
      try {
        const auth = await authenticateTelegram();
        if (!active) return;
        setSession(auth);

        const response = await fetch(`${API_URL}/clubs/me`, {
          headers: { Authorization: `Bearer ${auth.accessToken}` },
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "بررسی باشگاه کاربر ناموفق بود.");

        if (body.club) {
          const failedSections = await loadClubWorkspace(auth.accessToken, body.club as ClubProfile);
          void loadMatches(auth.accessToken);
          void loadLeague(auth.accessToken);
          const groupLaunch = new URLSearchParams(window.location.search).has("groupChatId");
          if (groupLaunch) {
            setActiveTab("community");
            setCommunitySubTab("games");
            void loadCommunity(auth.accessToken).catch((error) => console.error("Group community data load failed", error));
          }
          if (active) setStatus(failedSections.length
            ? `وارد باشگاه شدی؛ بارگذاری این بخش‌ها ناموفق بود: ${failedSections.join("، ")}. می‌توانی بخش‌های دیگر را استفاده کنی و بعد دوباره تلاش کنی.`
            : "");
        } else if (active) {
          setStatus("ورود امن انجام شد؛ برای شروع، باشگاهت را ثبت کن.");
        }
      } catch (error) {
        if (active) setStatus(error instanceof Error ? error.message : "ورود با تلگرام ناموفق بود.");
      } finally {
        if (active) setBusy(false);
      }
    }
    void initialize();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const scrollToSection = () => {
      const sectionId = decodeURIComponent(window.location.hash.replace(/^#/, ""));
      if (!sectionId || !clubProfile) return;
      const sectionTabs: Record<string, string> = {
        "squad-heading": "club", "tactics-heading": "club", "academy-heading": "club",
        "matches-heading": "matches", "market-heading": "market", "staff-heading": "market",
        "community-heading": "community", "missions-heading": "missions", "shop-heading": "shop",
      };
      const targetTab = sectionTabs[sectionId];
      if (targetTab) setActiveTab(targetTab);
      if (sectionId === "squad-heading") setClubSubTab("squad");
      if (sectionId === "tactics-heading") setClubSubTab("tactics");
      if (sectionId === "academy-heading") setClubSubTab("academy");
      if (sectionId === "market-heading") { setMarketSubTab("browse"); if (session) void loadMarket(session.accessToken); }
      if (sectionId === "staff-heading") { setMarketSubTab("staff"); if (session) { void loadStaff(session.accessToken); void loadStaffMarket(session.accessToken); } }
      if (sectionId === "community-heading" || sectionId === "missions-heading") { if (session) void loadCommunity(session.accessToken); }
      if (sectionId === "facilities-heading") { setActiveTab("club"); setClubSubTab("facilities"); if (session) void loadShop(session.accessToken); }
      // Navigation is state-driven; never scroll the fixed Mini App shell to an anchor.
    };
    scrollToSection();
    window.addEventListener("hashchange", scrollToSection);
    return () => window.removeEventListener("hashchange", scrollToSection);
  }, [clubProfile]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("");
    setBusy(true);
    try {
      const auth = session ?? await authenticateTelegram();
      if (!session) setSession(auth);

      const existingResponse = await fetch(`${API_URL}/clubs/me`, {
        headers: { Authorization: `Bearer ${auth.accessToken}` },
      });
      const existingBody = await existingResponse.json();
      if (!existingResponse.ok) throw new Error(existingBody.error ?? "بررسی باشگاه کاربر ناموفق بود.");
      if (existingBody.club) {
        const failedSections = await loadClubWorkspace(auth.accessToken, existingBody.club as ClubProfile);
        setStatus(failedSections.length
          ? `باشگاه قبلی بارگذاری شد؛ بعضی بخش‌ها در دسترس نیستند: ${failedSections.join("، ")}.`
          : "باشگاه قبلی شما بارگذاری شد.");
        return;
      }

      const clubResponse = await fetch(`${API_URL}/clubs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.accessToken}`,
        },
        body: JSON.stringify({
          name: clubName.trim(),
          slug: slugHint,
          city: city.trim() || undefined,
          countryCode: countryCode.trim().toUpperCase() || undefined,
        }),
      });
      const clubBody = await clubResponse.json();
      if (!clubResponse.ok) throw new Error(clubBody.error ?? "ثبت باشگاه ناموفق بود.");

      const profileResponse = await fetch(`${API_URL}/clubs/me`, {
        headers: { Authorization: `Bearer ${auth.accessToken}` },
      });
      const profileBody = await profileResponse.json();
      if (!profileResponse.ok || !profileBody.club) {
        throw new Error(profileBody.error ?? "بارگذاری پروفایل باشگاه ناموفق بود.");
      }
      const failedSections = await loadClubWorkspace(auth.accessToken, profileBody.club as ClubProfile);
      setStatus(failedSections.length
        ? `باشگاه ساخته شد؛ بارگذاری این بخش‌ها ناموفق بود: ${failedSections.join("، ")}.`
        : "باشگاه با موفقیت ساخته شد.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "خطای نامشخص رخ داد.");
    } finally {
      setBusy(false);
    }
  }

  async function loadAdminOverview(accessToken: string) {
    const response = await fetch(`${API_URL}/admin/overview`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (response.status === 403) { setAdminOverview(null); return; }
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری پنل مدیریت ناموفق بود.");
    setAdminOverview(body as AdminOverview);
  }

  async function retryAdminNotification(notificationId: string) {
    if (!session) return;
    setAdminBusy(true); setAdminStatus("");
    try {
      const response = await fetch(`${API_URL}/admin/notifications/${notificationId}/retry`, {
        method: "POST", headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "تلاش مجدد اعلان ناموفق بود.");
      await loadAdminOverview(session.accessToken);
      setAdminStatus("اعلان به صف ارسال بازگردانده شد.");
    } catch (error) {
      setAdminStatus(error instanceof Error ? error.message : "عملیات ناموفق بود.");
    } finally { setAdminBusy(false); }
  }

  async function loadCommunity(accessToken: string) {
    setCommunityBusy(true);
    setCommunityStatus("");
    try {
      const [missionResponse, unionResponse] = await Promise.all([
        fetch(`${API_URL}/clubs/me/missions`, { headers: { Authorization: `Bearer ${accessToken}` } }),
        fetch(`${API_URL}/unions`, { headers: { Authorization: `Bearer ${accessToken}` } }),
      ]);
      const [missionBody, unionBody] = await Promise.all([
        missionResponse.json().catch(() => ({})),
        unionResponse.json().catch(() => ({})),
      ]);
      const failures: string[] = [];
      if (missionResponse.ok && Array.isArray(missionBody.missions)) {
        setMissions(missionBody.missions as ClubMission[]);
      } else {
        failures.push(missionBody.error ?? "بارگذاری مأموریت‌ها ناموفق بود.");
      }
      if (unionResponse.ok && Array.isArray(unionBody.unions)) {
        setUnions(unionBody.unions as ClubUnion[]);
      } else {
        failures.push(unionBody.error ?? "بارگذاری اتحادیه‌ها ناموفق بود.");
      }
      if (failures.length) setCommunityStatus(failures.join(" · "));
    } catch (error) {
      setCommunityStatus(error instanceof Error ? error.message : "بارگذاری بخش جامعه ناموفق بود.");
    } finally {
      setCommunityBusy(false);
    }
  }

  async function claimMission(missionId: string) {
    if (!session) return;
    setCommunityBusy(true); setCommunityStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/missions/claim`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ missionId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "mission_incomplete" ? "برای دریافت پاداش، مأموریت را کامل کن." : body.error ?? "دریافت پاداش ناموفق بود.");
      await loadCommunity(session.accessToken);
      setCommunityStatus("پاداش مأموریت به موجودی باشگاه اضافه شد.");
    } catch (error) { setCommunityStatus(error instanceof Error ? error.message : "دریافت پاداش ناموفق بود."); }
    finally { setCommunityBusy(false); }
  }

  async function createUnion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return;
    setCommunityBusy(true); setCommunityStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/unions`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ name: unionName.trim(), tag: unionTag.trim() }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "club_already_in_union" ? "این باشگاه از قبل عضو یک اتحادیه است و نمی‌تواند اتحادیهٔ دیگری ایجاد کند." : body.error === "union_name_tag_or_membership_conflict" ? "نام یا نشان اتحادیه قبلاً ثبت شده است؛ یک نام و نشان دیگر انتخاب کن." : body.error ?? "ساخت اتحادیه ناموفق بود.");
      setUnionName(""); setUnionTag("");
      await loadCommunity(session.accessToken);
      setCommunityStatus("اتحادیه ایجاد شد.");
    } catch (error) { setCommunityStatus(error instanceof Error ? error.message : "ساخت اتحادیه ناموفق بود."); }
    finally { setCommunityBusy(false); }
  }

  async function joinUnion(unionId: string) {
    if (!session) return;
    setCommunityBusy(true); setCommunityStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/unions/join`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ unionId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "club_already_in_union" ? "باشگاهت از قبل عضو یک اتحادیه است." : body.error === "union_full" ? "ظرفیت اتحادیه تکمیل شده است." : body.error ?? "پیوستن به اتحادیه ناموفق بود.");
      await loadCommunity(session.accessToken);
      setCommunityStatus("باشگاه به اتحادیه پیوست.");
    } catch (error) { setCommunityStatus(error instanceof Error ? error.message : "پیوستن به اتحادیه ناموفق بود."); }
    finally { setCommunityBusy(false); }
  }

  async function loadMatches(accessToken: string) {
    const response = await fetch(`${API_URL}/clubs/me/matches`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری مسابقات ناموفق بود.");
    setMatches(body.matches as ClubMatch[]);
  }

  async function loadFinance(accessToken: string) {
    setFinanceBusy(true);
    setFinanceStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/finance`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const body = await response.json() as {
        error?: string;
        balance?: number | string;
        updatedAt?: string | null;
        periodDays?: number;
        periodTransactionCount?: number;
        periodTotals?: { income: number; expenses: number; net: number } | null;
        transactions?: FinanceTransaction[];
      };
      if (!response.ok) throw new Error(body.error ?? "بارگذاری دفتر مالی ناموفق بود.");
      setClubFinance({
        balance: Number(body.balance ?? 0),
        updatedAt: body.updatedAt ?? null,
        periodDays: Number(body.periodDays ?? 30),
        periodTransactionCount: Number(body.periodTransactionCount ?? 0),
        periodTotals: body.periodTotals ?? null,
        transactions: Array.isArray(body.transactions) ? body.transactions : [],
      });
    } catch (error) {
      setFinanceStatus(error instanceof Error ? error.message : "بارگذاری دفتر مالی ناموفق بود.");
    } finally {
      setFinanceBusy(false);
    }
  }

  async function loadLeague(accessToken: string) {
    setLeagueBusy(true);
    try {
      const response = await fetch(`${API_URL}/clubs/me/league`, { headers: { Authorization: `Bearer ${accessToken}` } });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "بارگذاری لیگ ناموفق بود.");
      const dashboard = body.league as PyramidLeagueDashboard;
      setLeagueData(dashboard);
      const nextFixture = dashboard.matches.find((match) => match.status === "scheduled");
      if (nextFixture) setLeagueRound(nextFixture.round);
      else if (dashboard.matches.length) setLeagueRound(Math.max(...dashboard.matches.map((match) => match.round)));
      setLeagueStatus("");
    } catch (error) {
      setLeagueStatus(error instanceof Error ? error.message : "بارگذاری لیگ ناموفق بود.");
    } finally { setLeagueBusy(false); }
  }

  async function joinLeague() {
    if (!session) return;
    setLeagueJoinBusy(true);
    setLeagueStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/league/join`, {
        method: "POST", headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      const body = await response.json();
      if (!response.ok) {
        const messages: Record<string,string> = {
          league_club_already_in_season: "باشگاه شما هم‌اکنون در یک فصل لیگ حضور دارد.",
          league_already_queued: "باشگاه شما از قبل در صف ثبت‌نام قرار دارد.",
          league_club_not_owned: "فقط مالک باشگاه می‌تواند ثبت‌نام کند.",
        };
        throw new Error(messages[body.error] ?? body.error ?? "ثبت‌نام در لیگ ناموفق بود.");
      }
      const result = body.result as { status?: string; tierName?: string; queuePosition?: number; waitingCount?: number };
      await loadLeague(session.accessToken);
      setLeagueStatus(result.status === "assigned"
        ? `ثبت‌نام کامل شد؛ لیگ ${result.tierName ?? ""} تشکیل شد و برنامه مسابقات آماده است.`
        : `در صف لیگ ${result.tierName ?? ""} قرار گرفتی؛ جایگاه شما ${Number(result.queuePosition ?? 1).toLocaleString("fa-IR")} از ${Number(result.waitingCount ?? 1).toLocaleString("fa-IR")} است. با تکمیل ۸ تیم لیگ آغاز می‌شود.`);
    } catch (error) {
      setLeagueStatus(error instanceof Error ? error.message : "ثبت‌نام در لیگ ناموفق بود.");
    } finally { setLeagueJoinBusy(false); }
  }

  async function resolveMatch(matchId: string) {
    if (!session) return;
    setMatchBusyId(matchId);
    setMatchStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/matches/${matchId}/resolve`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "match_not_started" ? "زمان شروع مسابقه نرسیده است." : body.error ?? "ثبت نتیجه ناموفق بود.");
      await loadMatches(session.accessToken);
      setMatchStatus("نتیجهٔ مسابقه ثبت شد.");
    } catch (error) {
      setMatchStatus(error instanceof Error ? error.message : "خطای نامشخص در مسابقات.");
    } finally {
      setMatchBusyId("");
    }
  }

  async function saveTactics() {
    if (!session) return;
    setTacticsStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/tactics`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify(tactics),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "ذخیره تاکتیک ناموفق بود.");
      setTactics(body.tactics);
      setTacticsStatus("تاکتیک‌ها ذخیره شد و در مسابقات بعدی اعمال می‌شود.");
    } catch (error) { setTacticsStatus(error instanceof Error ? error.message : "ذخیره تاکتیک ناموفق بود."); }
  }

  async function loadTrainingPlan(accessToken: string) {
    const response = await fetch(`${API_URL}/clubs/me/training-plan`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری برنامه تمرین ناموفق بود.");
    setTrainingPlan(body.plan as string);
  }

  async function saveTrainingPlan() {
    if (!session) return;
    setTrainingStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/training-plan`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ plan: trainingPlan }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "ثبت برنامه تمرین ناموفق بود.");
      setTrainingStatus("برنامه تمرین ذخیره شد و از چرخه روزانه بعدی اعمال می‌شود.");
    } catch (error) { setTrainingStatus(error instanceof Error ? error.message : "ثبت برنامه تمرین ناموفق بود."); }
  }

  async function renewPlayerContract(event: FormEvent<HTMLFormElement>, playerId: string) {
    event.preventDefault();
    if (!session) return;
    setContractStatus("");
    const form = new FormData(event.currentTarget);
    const contractUntil = String(form.get("contractUntil") ?? "");
    const weeklyWage = Number(form.get("weeklyWage"));
    try {
      const response = await fetch(`${API_URL}/clubs/me/players/renew-contract`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ playerId, contractUntil, weeklyWage }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "تمدید قرارداد ناموفق بود.");
      await loadPlayers(session.accessToken);
      setContractStatus("قرارداد بازیکن به‌روزرسانی شد.");
    } catch (error) { setContractStatus(error instanceof Error ? error.message : "تمدید قرارداد ناموفق بود."); }
  }

  async function loadPlayers(accessToken: string) {
    const response = await fetch(`${API_URL}/clubs/me/players`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری فهرست بازیکنان ناموفق بود.");
    const roster = body.players as SquadPlayer[];
    setPlayers(roster);
    setSelectedPlayerIds(roster.filter((player) => player.squad_slot?.[0]).sort((a, b) => (a.squad_slot?.[0]?.slot_no ?? 99) - (b.squad_slot?.[0]?.slot_no ?? 99)).map((player) => player.id));
  }

  async function loadMarket(accessToken: string) {
    const headers = { Authorization: "Bearer " + accessToken };
    const [marketResponse, freeResponse, offersResponse] = await Promise.all([
      fetch(API_URL + "/market", { headers }),
      fetch(API_URL + "/market/free-agents", { headers }),
      fetch(API_URL + "/clubs/me/transfer-offers", { headers }),
    ]);
    const [marketBody, freeBody, offersBody] = await Promise.all([marketResponse.json(), freeResponse.json(), offersResponse.json()]);
    if (!marketResponse.ok) throw new Error(marketBody.error ?? "بارگذاری بازار ناموفق بود.");
    if (!freeResponse.ok) throw new Error(freeBody.error ?? "بارگذاری بازیکنان آزاد ناموفق بود.");
    if (!offersResponse.ok) throw new Error(offersBody.error ?? "بارگذاری پیشنهادهای نقل‌وانتقال ناموفق بود.");
    setMarketListings(marketBody.listings as MarketListing[]);
    setFreeAgents(freeBody.players as FreeAgentPlayer[]);
    setTransferOffers(offersBody.offers as TransferOffer[]);
  }

  async function loadStaffMarket(accessToken: string) {
    const response = await fetch(API_URL + "/market/staff", { headers: { Authorization: "Bearer " + accessToken } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری بازار کادر فنی ناموفق بود.");
    setStaffMarket(body.listings as StaffMarketListing[]);
  }

  async function loadOwnListings(accessToken: string) {
    const response = await fetch(API_URL + "/clubs/me/transfer-listings", { headers: { Authorization: "Bearer " + accessToken } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری آگهی‌های باشگاه ناموفق بود.");
    setOwnListings(body.listings as OwnListing[]);
  }

  async function listPlayer(playerId: string) {
    if (!session) return;
    const askingPrice = Number(marketPrices[playerId]);
    if (!Number.isSafeInteger(askingPrice) || askingPrice < 1) { setMarketStatus("قیمت فروش باید عدد صحیح مثبت باشد."); return; }
    setMarketBusy(true); setMarketStatus("");
    try {
      const response = await fetch(API_URL + "/clubs/me/transfer-listings", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({ playerId, askingPrice }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "transfer_already_listed" ? "این بازیکن از قبل در بازار است." : body.error ?? "ثبت آگهی ناموفق بود.");
      await Promise.all([loadPlayers(session.accessToken), loadMarket(session.accessToken), loadOwnListings(session.accessToken)]);
      setMarketPrices((prices) => ({ ...prices, [playerId]: "" }));
      setMarketStatus("بازیکن با موفقیت در بازار قرار گرفت؛ از ترکیب اصلی خارج شد.");
    } catch (error) { setMarketStatus(error instanceof Error ? error.message : "ثبت آگهی ناموفق بود."); }
    finally { setMarketBusy(false); }
  }

  async function buyListing(listingId: string) {
    if (!session) return;
    const listing = marketListings.find((item) => item.id === listingId);
    const amount = Number(marketOfferAmount || listing?.asking_price || 0);
    if (marketOfferType === "transfer" && (!Number.isSafeInteger(amount) || amount < 1)) {
      setMarketStatus("مبلغ پیشنهاد باید عدد صحیح مثبت باشد."); return;
    }
    if (marketOfferType === "swap" && !marketSwapPlayerId) {
      setMarketStatus("برای معاوضه، بازیکن پیشنهادی باشگاهت را انتخاب کن."); return;
    }
    setMarketBusy(true); setMarketStatus("");
    try {
      const response = await fetch(API_URL + "/market/offers", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({
          listingId, offerType: marketOfferType, offerAmount: marketOfferType === "swap" ? amount || 0 : amount,
          swapPlayerId: marketOfferType === "swap" ? marketSwapPlayerId : null,
          loanDays: marketOfferType === "loan" ? marketLoanDays : null,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "transfer_player_on_loan" ? "این بازیکن در حال حاضر قرض داده شده است." : body.error ?? "ارسال پیشنهاد ناموفق بود.");
      await loadMarket(session.accessToken);
      setSelectedMarketListing(null);
      setMarketOfferAmount(""); setMarketSwapPlayerId(""); setMarketOfferType("transfer");
      setMarketStatus("پیشنهاد برای باشگاه مالک بازیکن ارسال شد؛ معامله پس از تأیید یا توافق بر مبلغ انجام می‌شود.");
    } catch (error) { setMarketStatus(error instanceof Error ? error.message : "ارسال پیشنهاد ناموفق بود."); }
    finally { setMarketBusy(false); }
  }

  async function signFreeAgent(playerId: string) {
    if (!session) return;
    setMarketBusy(true); setMarketStatus("");
    try {
      const response = await fetch(API_URL + "/market/free-agents/sign", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({ playerId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "free_agent_unavailable" ? "این بازیکن آزاد دیگر در دسترس نیست." : body.error ?? "جذب بازیکن آزاد ناموفق بود.");
      await Promise.all([loadPlayers(session.accessToken), loadMarket(session.accessToken)]);
      setMarketStatus("بازیکن آزاد جذب شد؛ رضایت‌نامه‌ای پرداخت نشد و دستمزد فقط در مسابقاتی که بازی کند کسر می‌شود.");
    } catch (error) { setMarketStatus(error instanceof Error ? error.message : "جذب بازیکن آزاد ناموفق بود."); }
    finally { setMarketBusy(false); }
  }

  async function respondTransferOffer(offerId: string, action: "accept" | "reject" | "counter") {
    if (!session) return;
    const counterAmount = Number(counterAmounts[offerId]);
    if (action === "counter" && (!Number.isSafeInteger(counterAmount) || counterAmount < 1)) {
      setMarketStatus("مبلغ پیشنهاد جدید را وارد کن."); return;
    }
    setMarketBusy(true); setMarketStatus("");
    try {
      const response = await fetch(API_URL + "/clubs/me/transfer-offers/respond", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({ offerId, action, counterAmount: action === "counter" ? counterAmount : null }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "insufficient_funds" ? "موجودی باشگاه خریدار برای مبلغ توافق‌شده کافی نیست." : body.error ?? "پاسخ به پیشنهاد ناموفق بود.");
      await Promise.all([loadMarket(session.accessToken), loadPlayers(session.accessToken), loadOwnListings(session.accessToken)]);
      setMarketStatus(action === "accept" ? "پیشنهاد پذیرفته و معامله انجام شد." : action === "counter" ? "پیشنهاد جدید برای خریدار ارسال شد." : "پیشنهاد رد شد.");
    } catch (error) { setMarketStatus(error instanceof Error ? error.message : "پاسخ به پیشنهاد ناموفق بود."); }
    finally { setMarketBusy(false); }
  }

  async function acceptTransferCounter(offerId: string) {
    if (!session) return;
    setMarketBusy(true); setMarketStatus("");
    try {
      const response = await fetch(API_URL + "/market/offers/accept-counter", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({ offerId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "insufficient_funds" ? "موجودی باشگاه برای پذیرش پیشنهاد جدید کافی نیست." : body.error ?? "پذیرش پیشنهاد جدید ناموفق بود.");
      await Promise.all([loadMarket(session.accessToken), loadPlayers(session.accessToken), loadOwnListings(session.accessToken)]);
      setMarketStatus("پیشنهاد جدید پذیرفته شد و انتقال بازیکن انجام شد.");
    } catch (error) { setMarketStatus(error instanceof Error ? error.message : "پذیرش پیشنهاد ناموفق بود."); }
    finally { setMarketBusy(false); }
  }

  async function signStaffMarketListing(listingId: string) {
    if (!session) return;
    setStaffBusy(true); setStaffStatus("");
    try {
      const response = await fetch(API_URL + "/market/staff/sign", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({ listingId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "insufficient_funds" ? "موجودی باشگاه برای هزینه جذب کافی نیست."
        : body.error === "staff_club_level_required" ? "برای جذب این سطح از کادر، سطح باشگاه باید حداقل " + body.requiredClubLevel + " باشد."
        : body.error ?? "جذب عضو کادر ناموفق بود.");
      await Promise.all([loadStaff(session.accessToken), loadStaffMarket(session.accessToken), refreshClubProfile()]);
      setStaffStatus("عضو کادر فنی با پرداخت هزینه جذب و عقد قرارداد به باشگاه پیوست.");
    } catch (error) { setStaffStatus(error instanceof Error ? error.message : "جذب عضو کادر ناموفق بود."); }
    finally { setStaffBusy(false); }
  }

  async function withdrawListing(listingId: string) {
    if (!session) return;
    setMarketBusy(true); setMarketStatus("");
    try {
      const response = await fetch(API_URL + "/clubs/me/transfer-listings/withdraw", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({ listingId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "برداشتن آگهی ناموفق بود.");
      await Promise.all([loadPlayers(session.accessToken), loadMarket(session.accessToken), loadOwnListings(session.accessToken)]);
      setMarketStatus("آگهی از بازار برداشته شد.");
    } catch (error) { setMarketStatus(error instanceof Error ? error.message : "برداشتن آگهی ناموفق بود."); }
    finally { setMarketBusy(false); }
  }
  async function saveLineup() {
    if (!session || selectedPlayerIds.length !== 11) return;
    setLineupBusy(true);
    setLineupStatus("");
    try {
      const response = await fetch(API_URL + "/clubs/me/lineup", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.accessToken },
        body: JSON.stringify({ playerIds: selectedPlayerIds }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "ثبت ترکیب ناموفق بود.");
      await loadPlayers(session.accessToken);
      setLineupStatus("ترکیب اصلی با موفقیت ذخیره شد.");
    } catch (error) {
      setLineupStatus(error instanceof Error ? error.message : "ذخیره ترکیب ناموفق بود.");
    } finally {
      setLineupBusy(false);
    }
  }
  async function loadAcademy(accessToken: string) {
    const response = await fetch(`${API_URL}/clubs/me/academy`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری آکادمی ناموفق بود.");
    setAcademy(body.academy as AcademyConfig);
    setProspects(body.prospects as AcademyProspect[]);
    setAcademyOffers((body.offers ?? []) as AcademyOffer[]);
    setAcademyLoans((body.loans ?? []) as AcademyLoan[]);
    setAcademyIntake(Number(body.intake?.created ?? 0));
    setAcademyGrowth(Number(body.intake?.growth ?? 0));
  }

  async function refreshClubProfile() {
    if (!session) return;
    const response = await fetch(`${API_URL}/clubs/me`, { headers: { Authorization: `Bearer ${session.accessToken}` } });
    const body = await response.json();
    if (response.ok && body.club) {
      setClubProfile(body.club as ClubProfile);
      setShopClubLevel(Number(body.club.level ?? 1));
      setShopReputation(Number(body.club.reputation ?? 0));
    }
  }

  async function activateAcademy() {
    if (!session) return;
    setAcademyBusy(true); setAcademyStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/academy/activate`, {
        method: "POST", headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      const body = await response.json();
      if (!response.ok) {
        const message = body.error === "academy_club_level_required" ? "برای فعال‌سازی آکادمی، سطح باشگاه باید حداقل ۳ باشد."
          : body.error === "academy_insufficient_funds" ? "برای فعال‌سازی آکادمی به ۵۰٬۰۰۰ سکه نیاز داری."
          : body.error ?? "فعال‌سازی آکادمی ناموفق بود.";
        throw new Error(message);
      }
      await Promise.all([loadAcademy(session.accessToken), refreshClubProfile()]);
      setAcademyStatus("آکادمی فعال شد؛ از ماه آینده هر ماه ۱ تا ۳ استعداد جدید معرفی می‌شود.");
    } catch (error) { setAcademyStatus(error instanceof Error ? error.message : "فعال‌سازی آکادمی ناموفق بود."); }
    finally { setAcademyBusy(false); }
  }

  async function upgradeAcademy() {
    if (!session) return;
    setAcademyBusy(true); setAcademyStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/academy/upgrade`, {
        method: "POST", headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "academy_max_level" ? "آکادمی به بالاترین سطح رسیده است."
        : body.error === "academy_insufficient_funds" ? "موجودی باشگاه برای ارتقای آکادمی کافی نیست."
        : body.error ?? "ارتقای آکادمی ناموفق بود.");
      await Promise.all([loadAcademy(session.accessToken), refreshClubProfile()]);
      setAcademyStatus("سطح آکادمی ارتقا یافت؛ ظرفیت و کیفیت پرورش استعدادها افزایش پیدا کرد.");
    } catch (error) { setAcademyStatus(error instanceof Error ? error.message : "ارتقای آکادمی ناموفق بود."); }
    finally { setAcademyBusy(false); }
  }

  async function loadShop(accessToken: string) {
    const response = await fetch(`${API_URL}/clubs/me/shop`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری فروشگاه ناموفق بود.");
    setShopCatalog(body.catalog as ShopItem[]);
    setShopPacks(body.packs as ShopPack[]);
    setShopFacilities(body.facilities as ShopFacility[]);
    setShopInventory(body.inventory as ShopInventory[]);
    setShopBalance(Number(body.balance ?? 0));
    setShopClubLevel(Number(body.clubLevel ?? clubProfile?.level ?? 1));
    setShopReputation(Number(body.reputation ?? clubProfile?.reputation ?? 0));
  }

  async function purchaseShopItem(itemKey: string) {
    if (!session) return;
    setShopBusy(true); setShopStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/shop/purchase`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ itemKey, idempotencyKey: crypto.randomUUID() }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "shop_insufficient_funds" ? "موجودی باشگاه کافی نیست."
        : body.error === "shop_facility_max_level" ? "این امکان به بالاترین سطح رسیده است."
        : body.error === "shop_club_level_required" ? "برای ساخت یا ارتقای این مورد، سطح باشگاه باید حداقل " + body.requiredClubLevel + " باشد."
        : body.error ?? "خرید از فروشگاه ناموفق بود.");
      await Promise.all([loadShop(session.accessToken), refreshClubProfile()]);
      setShopStatus("خرید با موفقیت انجام شد و به امکانات باشگاه اضافه شد.");
    } catch (error) { setShopStatus(error instanceof Error ? error.message : "خرید ناموفق بود."); }
    finally { setShopBusy(false); }
  }


  async function useShopItem(itemKey: string, playerId?: string) {
    if (!session) return;
    setShopBusy(true); setShopStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/shop/use`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ itemKey, playerId: playerId ?? null, idempotencyKey: crypto.randomUUID() }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "shop_item_empty" ? "از این قلم موجودی باقی نمانده است."
        : body.error === "shop_player_required" ? "ابتدا بازیکن موردنظر را انتخاب کن."
        : body.error === "shop_training_player_maxed_or_missing" ? "این بازیکن دیگر امکان رشد تمرینی ندارد."
        : body.error === "shop_player_not_recoverable" ? "آمادگی این بازیکن کامل است."
        : body.error === "shop_player_morale_max" ? "روحیه این بازیکن در بالاترین حد است."
        : body.error === "shop_scouting_pool_empty" ? "در حال حاضر بازیکن آزادی برای گزارش استعدادیابی وجود ندارد."
        : body.error ?? "استفاده از قلم ناموفق بود.");
      const result = body.result ?? {};
      await Promise.all([loadShop(session.accessToken), loadPlayers(session.accessToken), refreshClubProfile()]);
      if (result.report) {
        setShopStatus("گزارش استعدادیابی: " + result.report.full_name + " · پست " + result.report.position + " · قدرت " + result.report.overall + " · استعداد " + result.report.potential + ".");
      } else if (result.player) {
        setShopStatus("اثر " + itemKey + " برای " + result.player.full_name + " اعمال شد.");
      } else {
        setShopStatus("اثر " + itemKey + " برای عملیات بعدی باشگاه فعال شد.");
      }
    } catch (error) {
      setShopStatus(error instanceof Error ? error.message : "استفاده از قلم ناموفق بود.");
    } finally {
      setShopBusy(false);
    }
  }

  async function openPlayerPack(packKey: ShopPack["pack_key"]) {
    if (!session) return;
    setShopBusy(true); setShopStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/special-player-packs/open`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ packKey, idempotencyKey: crypto.randomUUID() }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "special_pack_pool_empty" ? "بازیکن ویژه‌ای برای این بسته موجود نیست."
        : body.error === "special_pack_unavailable" ? "این بسته در حال حاضر فعال نیست."
        : body.error === "shop_insufficient_funds" ? "موجودی سکه باشگاه برای بازکردن این بسته کافی نیست."
        : body.error ?? "بازکردن بسته ناموفق بود.");
      await Promise.all([loadShop(session.accessToken), loadPlayers(session.accessToken), refreshClubProfile()]);
      setShopStatus("🎉 بسته باز شد و بازیکن جدید به ترکیب باشگاه اضافه شد.");
    } catch (error) { setShopStatus(error instanceof Error ? error.message : "بازکردن بسته ناموفق بود."); }
    finally { setShopBusy(false); }
  }

  async function loadStaff(accessToken: string) {
    const response = await fetch(`${API_URL}/clubs/me/staff`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "بارگذاری کادر فنی ناموفق بود.");
    setStaff(body.staff as StaffMember[]);
  }


  async function upgradeStaff(staffId: string) {
    if (!session) return;
    setStaffBusy(true); setStaffStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/staff/upgrade`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ staffId, idempotencyKey: crypto.randomUUID() }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "staff_club_level_required"
        ? "برای این ارتقا، سطح باشگاه باید حداقل " + body.requiredClubLevel + " باشد."
        : body.error === "staff_insufficient_funds" ? "موجودی باشگاه برای ارتقای این عضو کافی نیست."
        : body.error === "staff_max_tier" ? "این عضو به بالاترین سطح رسیده است."
        : body.error ?? "ارتقای عضو کادر ناموفق بود.");
      await Promise.all([loadStaff(session.accessToken), refreshClubProfile()]);
      setStaffStatus("سطح عضو کادر ارتقا یافت و اثر تخصصی او افزایش پیدا کرد.");
    } catch (error) {
      setStaffStatus(error instanceof Error ? error.message : "ارتقای عضو کادر ناموفق بود.");
    } finally {
      setStaffBusy(false);
    }
  }

  async function releaseStaff(staffId: string) {
    if (!session) return;
    setStaffBusy(true);
    setStaffStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/staff/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ staffId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "فسخ قرارداد ناموفق بود.");
      await loadStaff(session.accessToken);
      setStaffStatus("قرارداد عضو کادر فنی فسخ شد.");
    } catch (error) {
      setStaffStatus(error instanceof Error ? error.message : "خطای نامشخص در کادر فنی.");
    } finally {
      setStaffBusy(false);
    }
  }

  async function createAcademyOffer(prospectId: string, offerType: "sale" | "loan") {
    if (!session) return;
    const rawPrice = marketPrices[`academy:${prospectId}`] ?? "";
    const askingPrice = Number(rawPrice);
    if (!Number.isSafeInteger(askingPrice) || askingPrice < 1) {
      setAcademyStatus("مبلغ پیشنهادی معتبر نیست.");
      return;
    }
    setAcademyBusy(true); setAcademyStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/academy/offers`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ academyPlayerId: prospectId, offerType, askingPrice, loanDays: offerType === "loan" ? academyLoanDays : null }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "academy_offer_already_listed" ? "این استعداد قبلاً در بازار عرضه شده است." : body.error ?? "ثبت پیشنهاد ناموفق بود.");
      await loadAcademy(session.accessToken);
      setAcademyStatus(offerType === "sale" ? "استعداد در فهرست فروش بازار قرار گرفت." : "پیشنهاد قرض‌دادن استعداد ثبت شد.");
    } catch (error) { setAcademyStatus(error instanceof Error ? error.message : "ثبت پیشنهاد ناموفق بود."); }
    finally { setAcademyBusy(false); }
  }

  async function acceptAcademyOffer(offer: AcademyOffer) {
    if (!session) return;
    setAcademyBusy(true); setAcademyStatus("");
    try {
      const response = await fetch(offer.offer_type === "sale" ? `${API_URL}/market/academy/buy` : `${API_URL}/market/academy/loan`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ listingId: offer.id }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "insufficient_funds" ? "موجودی باشگاه کافی نیست." : body.error ?? "انجام معامله ناموفق بود.");
      await Promise.all([loadAcademy(session.accessToken), refreshClubProfile()]);
      setAcademyStatus(offer.offer_type === "sale" ? "استعداد به باشگاه شما منتقل شد." : "استعداد با قرارداد قرضی به باشگاه شما پیوست.");
    } catch (error) { setAcademyStatus(error instanceof Error ? error.message : "انجام معامله ناموفق بود."); }
    finally { setAcademyBusy(false); }
  }

  async function returnAcademyLoan(loanId: string) {
    if (!session) return;
    setAcademyBusy(true); setAcademyStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/academy/loans/return`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ loanId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === "academy_loan_not_due" ? "بازیکن تا پایان مدت قرارداد قابل بازگرداندن نیست." : body.error ?? "بازگرداندن بازیکن ناموفق بود.");
      await loadAcademy(session.accessToken);
      setAcademyStatus("بازیکن به باشگاه اصلی بازگشت.");
    } catch (error) { setAcademyStatus(error instanceof Error ? error.message : "بازگرداندن بازیکن ناموفق بود."); }
    finally { setAcademyBusy(false); }
  }

  async function promoteProspect(prospectId: string) {
    if (!session) return;
    setAcademyBusy(true);
    setAcademyStatus("");
    try {
      const response = await fetch(`${API_URL}/clubs/me/academy/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ academyPlayerId: prospectId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "ارتقای بازیکن ناموفق بود.");
      setProspects((items) => items.map((item) => item.id === prospectId ? { ...item, status: "promoted" } : item));
      await loadPlayers(session.accessToken);
      setAcademyStatus("بازیکن با موفقیت به تیم اصلی منتقل شد.");
    } catch (error) {
      setAcademyStatus(error instanceof Error ? error.message : "خطای نامشخص در آکادمی.");
    } finally {
      setAcademyBusy(false);
    }
  }

  return (
    <main dir="rtl" lang="fa" className="page">
      <section className="panel">
        <header>
          <p className="eyebrow">مدیریت باشگاه فوتبال</p>
          <h1>یازده</h1>
          <p className="subtitle">باشگاهت را بساز؛ مسیرت را تا قهرمانی شروع کن.</p>
        </header>

        {clubId ? (
          <div className="success" role="status">
            <h2>باشگاه ثبت شد</h2>
            <p>شناسه باشگاه: <code>{clubId}</code></p>
            {clubProfile && <>
              <p>نام باشگاه: {countryFlag(clubProfile.country_code) && <span aria-label={`پرچم ${clubProfile.country_code ?? ""}`} title={clubProfile.country_code ?? undefined}>{countryFlag(clubProfile.country_code)} </span>}{clubProfile.name}</p>
              <p>سطح: {clubProfile.level} · اعتبار: {clubProfile.reputation}</p>
              <p>موجودی: {clubProfile.economy.balance.toLocaleString("fa-IR")} سکه</p>
              <p>آرایش اولیه: {clubProfile.tactics.formation}</p>
            </>}
            <section id="club-dashboard" hidden={activeTab !== "home"} className="game-dashboard" aria-label="نمای کلی باشگاه">
              <div className="club-topline">
                <div className="yz-club-identity"><img className="yz-club-crest" src="/assets/yazdah/club-crest.svg" alt="نشان باشگاه" /><div><span className="club-level">سطح {clubProfile?.level ?? 1}</span><h2>{clubProfile?.name ?? "باشگاه من"} {countryFlag(clubProfile?.country_code)}</h2><p>{clubProfile?.city ?? "مرکز تمرین"} · مسیر قهرمانی</p></div></div>
                <div className="wallet"><span>🪙 {clubProfile?.economy.balance.toLocaleString("fa-IR") ?? "۰"}</span><small>موجودی باشگاه</small></div>
              </div>
              <a className="stadium-hero" href="#matches-heading">
                <div className="stadium-lights yz-stadium-art" aria-hidden="true"><img src="/assets/yazdah/stadium.svg" alt="" /><span className="yz-stadium-beam" /></div>
                <div className="stadium-copy"><span>خانهٔ باشگاه</span><strong>استادیوم و مسابقه</strong><small>برنامه بازی‌ها و مسیر توسعهٔ تیم</small></div>
                <span className="hero-arrow" aria-hidden="true">‹</span>
              </a>
              <div className="dashboard-heading"><h3>مرکز مدیریت</h3><span>همهٔ بخش‌های بازی</span></div>
              <div className="game-tile-grid">
                <a className="game-tile tile-club" href="#squad-heading"><span className="tile-icon">⚽</span><strong>باشگاه</strong><small>بازیکنان و ترکیب</small></a>
                <a className="game-tile tile-stadium" href="#matches-heading"><span className="tile-icon">🏟️</span><strong>استادیوم</strong><small>مسابقات و توسعه</small></a>
                <a className="game-tile tile-market" href="#market-heading"><span className="tile-icon">🔁</span><strong>نقل‌وانتقالات</strong><small>خرید و فروش بازیکن</small></a>
                <a className="game-tile tile-missions" href="#missions-heading"><span className="tile-icon">🎯</span><strong>مأموریت‌ها</strong><small>هدف‌ها و پاداش‌ها</small></a>
                <a className="game-tile tile-community" href="#community-heading"><span className="tile-icon">🤝</span><strong>جامعه</strong><small>اتحادیه‌ها و بازی گروهی</small></a>
                <a className="game-tile tile-competition" href="#matches-heading"><span className="tile-icon">🏆</span><strong>مسابقات</strong><small>برنامه و جدول</small></a>
                <a className="game-tile tile-shop" href="#shop-heading" onClick={(event) => { event.preventDefault(); setActiveTab("shop"); if (session) void loadShop(session.accessToken); }}><span className="tile-icon">🛒</span><strong>فروشگاه</strong><small>امکانات، تجهیزات و بسته بازیکن</small></a>
                <a className="game-tile tile-academy" href="#academy-heading"><span className="tile-icon">🎓</span><strong>آکادمی</strong><small>پرورش استعدادها</small></a>
                <a className="game-tile tile-shop" href="#facilities-heading" onClick={(event) => { event.preventDefault(); setActiveTab("club"); setClubSubTab("facilities"); if (session) void loadShop(session.accessToken); }}><span className="tile-icon">🏟️</span><strong>امکانات باشگاه</strong><small>استادیوم، هتل، بدنسازی و تجهیزات</small></a>
                <a className="game-tile tile-finance" href="#finance-heading" onClick={(event) => { event.preventDefault(); setActiveTab("club"); setClubSubTab("finance"); if (session) void loadFinance(session.accessToken); }}><span className="tile-icon">💰</span><strong>مالی و خزانه</strong><small>درآمد، هزینه و دفتر کل</small></a>
              </div>
            </section>
            <nav className="game-bottom-nav" aria-label="پیمایش اصلی">
              <button type="button" className={activeTab === "home" ? "active" : ""} onClick={() => setActiveTab("home")}><span>⌂</span>خانه</button>
              <button type="button" className={activeTab === "club" ? "active" : ""} onClick={() => { setActiveTab("club"); if (session) { void loadPlayers(session.accessToken); void loadTrainingPlan(session.accessToken); void loadAcademy(session.accessToken); } }}><span>⚽</span>باشگاه</button>
              <button type="button" className={activeTab === "matches" ? "active" : ""} onClick={() => { setActiveTab("matches"); if (session) { void loadMatches(session.accessToken); void loadLeague(session.accessToken); } }}><span>🏆</span>لیگ</button>
              <button type="button" className={activeTab === "missions" ? "active" : ""} onClick={() => { setActiveTab("missions"); if (session) void loadCommunity(session.accessToken); }}><span>🎯</span>مأموریت</button>
              <button type="button" className={activeTab === "community" ? "active" : ""} onClick={() => { setActiveTab("community"); if (session) void loadCommunity(session.accessToken); }}><span>🤝</span>جامعه</button>
              <button type="button" className={activeTab === "market" ? "active" : ""} onClick={() => { setActiveTab("market"); if (session) { void loadMarket(session.accessToken); void loadOwnListings(session.accessToken); void loadStaff(session.accessToken); } }}><span>🛒</span>بازار</button>
              <button type="button" className={activeTab === "shop" ? "active" : ""} onClick={() => { setActiveTab("shop"); if (session) void loadShop(session.accessToken); }}><span>🏪</span>فروشگاه</button>
            </nav>
            {adminOverview && <><section hidden={activeTab !== "home"} className="training-plan" aria-labelledby="admin-heading">
              <h2 id="admin-heading">پنل مدیریت یازده</h2>
              <p className="muted">سطح دسترسی: {adminOverview.role === "super_admin" ? "مدیر ارشد" : "مدیر"}</p>
              <div className="prospects">
                <article className="prospect"><strong>کاربران</strong><span>{adminOverview.stats.users.toLocaleString("fa-IR")}</span></article>
                <article className="prospect"><strong>باشگاه‌ها</strong><span>{adminOverview.stats.clubs.toLocaleString("fa-IR")}</span></article>
                <article className="prospect"><strong>مسابقات</strong><span>{adminOverview.stats.matches.toLocaleString("fa-IR")}</span></article>
                <article className="prospect"><strong>اعلان‌های در صف</strong><span>{adminOverview.stats.notificationsPending.toLocaleString("fa-IR")}</span></article>
                <article className="prospect"><strong>اعلان‌های ناموفق</strong><span>{adminOverview.stats.notificationsFailed.toLocaleString("fa-IR")}</span></article>
              </div>
              <h3>اعلان‌های ناموفق تلگرام</h3>
              {adminOverview.failedNotifications.length === 0 ? <p className="muted">اعلان ناموفقی وجود ندارد.</p> : <div className="prospects">
                {adminOverview.failedNotifications.map((item) => <article className="prospect" key={item.id}>
                  <div><strong>مسابقه: {item.match_id}</strong><small>کاربر تلگرام: {item.telegram_user_id} · تلاش‌ها: {item.attempts}</small><small>{item.last_error ?? "بدون جزئیات خطا"}</small></div>
                  <button type="button" disabled={adminBusy} onClick={() => retryAdminNotification(item.id)}>ارسال مجدد</button>
                </article>)}
              </div>}
              <h3>آخرین اقدامات مدیریتی</h3>
              {adminOverview.recentAudit.length === 0 ? <p className="muted">هنوز اقدامی ثبت نشده است.</p> : <ul>
                {adminOverview.recentAudit.map((item) => <li key={item.id}>{item.action} · {item.target_type} · {new Date(item.created_at).toLocaleString("fa-IR")}</li>)}
              </ul>}
              {adminStatus && <p className="notice" role="status">{adminStatus}</p>}
            </section>
            {session && <AdminSpecialPlayerTools apiUrl={API_URL} accessToken={session.accessToken} />}</>}
            <section hidden={activeTab !== "missions"} className="academy" aria-labelledby="missions-heading">
              <h2 id="missions-heading">🎯 مأموریت‌های باشگاه</h2>
              <p className="muted">با انجام فعالیت‌های باشگاه، مأموریت‌ها را کامل کن و پاداش بگیر.</p>
              {missions.length === 0 ? <p className="muted">فعلاً مأموریتی در دسترس نیست.</p> : <div className="prospects">
                {missions.slice(0, 8).map((mission) => {
                  const complete = mission.progress >= mission.target_count;
                  const percent = Math.min(100, Math.round((mission.progress / Math.max(1, mission.target_count)) * 100));
                  return <article className="prospect" key={mission.id}>
                    <div className="mission-copy"><strong>🎯 {mission.title}</strong><p>{mission.description}</p><div className="mission-meter" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${percent}%` }} /></div><small>📈 {mission.progress} از {mission.target_count} · 🪙 پاداش {mission.reward_coins.toLocaleString("fa-IR")}</small></div>
                    <button type="button" disabled={communityBusy || !complete || Boolean(mission.claimedAt)} onClick={() => claimMission(mission.id)}>{mission.claimedAt ? "دریافت‌شده" : complete ? "دریافت پاداش" : "در حال انجام"}</button>
                  </article>;
                })}
              </div>}
              {communityStatus && <p className="notice" role="status">{communityStatus}</p>}
            </section>
            <section hidden={activeTab !== "community"} className="academy" aria-labelledby="community-heading">
              <h2 id="community-heading">🤝 جامعه باشگاه</h2>
              <p className="muted">اتحادیه‌ها و رقابت‌های گروهی را از این بخش دنبال کن؛ ساخت و ورود به چالش‌ها از داخل خود گروه تلگرام هم امکان‌پذیر است.</p>
              <nav className="section-subnav" aria-label="بخش‌های جامعه">
                <button type="button" className={communitySubTab === "unions" ? "active" : ""} onClick={() => setCommunitySubTab("unions")}>🤝 اتحادیه‌ها</button>
                <button type="button" className={communitySubTab === "games" ? "active" : ""} onClick={() => setCommunitySubTab("games")}>🎮 بازی گروهی</button>
              </nav>
              <div hidden={communitySubTab !== "unions"}>
                <h3>اتحادیه‌ها</h3>
                {unions.length === 0 ? <p className="muted">هنوز اتحادیه‌ای ثبت نشده است.</p> : <div className="prospects">
                  {unions.map((union) => <article className="prospect" key={union.id}>
                    <div><strong>{union.name} [{union.tag}]</strong><p>اعضا: {union.members?.[0]?.count ?? 0}</p></div>
                    <button type="button" disabled={communityBusy || union.leader_club_id === clubId} onClick={() => joinUnion(union.id)}>{union.leader_club_id === clubId ? "اتحادیهٔ شما" : "پیوستن"}</button>
                  </article>)}
                </div>}
                <form className="recruit-form" onSubmit={createUnion}>
                  <h3>ایجاد اتحادیه</h3>
                  <label>نام اتحادیه<input required minLength={3} maxLength={60} value={unionName} onChange={(event) => setUnionName(event.target.value)} /></label>
                  <label>نشان لاتین (۲ تا ۶ حرف/عدد)<input required minLength={2} maxLength={6} pattern="[A-Za-z0-9]{2,6}" value={unionTag} onChange={(event) => setUnionTag(event.target.value.toUpperCase())} /></label>
                  <button type="submit" disabled={communityBusy}>ایجاد اتحادیه</button>
                </form>
              </div>
              <div hidden={communitySubTab !== "games"}>
                {session && <GroupGames accessToken={session.accessToken} />}
                {!new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).has("groupChatId") && <p className="muted">برای مدیریت بازی‌های یک گروه، از دکمه «چالش‌های گروه» در همان گروه تلگرام وارد شو. نیازی به واردکردن شناسه گروه یا باشگاه نیست.</p>}
              </div>
              {communityStatus && <p className="notice" role="status">{communityStatus}</p>}
            </section>
            <nav className="section-subnav" hidden={activeTab !== "club"} aria-label="بخش‌های باشگاه">
              <button type="button" className={clubSubTab === "squad" ? "active" : ""} onClick={() => setClubSubTab("squad")}>⚽ ترکیب</button>
              <button type="button" className={clubSubTab === "tactics" ? "active" : ""} onClick={() => setClubSubTab("tactics")}>🧠 تاکتیک</button>
              <button type="button" className={clubSubTab === "academy" ? "active" : ""} onClick={() => { setClubSubTab("academy"); if (session) void loadAcademy(session.accessToken); }}>🎓 آکادمی</button>
              <button type="button" className={clubSubTab === "facilities" ? "active" : ""} onClick={() => { setClubSubTab("facilities"); if (session) void loadShop(session.accessToken); }}>🏟️ امکانات و تجهیزات</button>
              <button type="button" className={clubSubTab === "finance" ? "active" : ""} onClick={() => { setClubSubTab("finance"); if (session) void loadFinance(session.accessToken); }}>💰 مالی و خزانه</button>
            </nav>
            <section hidden={activeTab !== "club" || clubSubTab !== "finance"} className="academy finance-dashboard" aria-labelledby="finance-heading">
              <h2 id="finance-heading">💰 دفتر مالی باشگاه</h2>
              <div className="finance-balance-card">
                <small>موجودی ثبت‌شده در خزانه</small>
                <strong>{(clubFinance?.balance ?? clubProfile?.economy.balance ?? 0).toLocaleString("fa-IR")} سکه</strong>
                <span>{clubFinance?.updatedAt ? "آخرین به‌روزرسانی: " + new Date(clubFinance.updatedAt).toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tehran" }) : "موجودی از دفتر حسابداری باشگاه خوانده می‌شود."}</span>
              </div>
              {clubFinance?.periodTotals ? (
                <div className="finance-period-grid">
                  <article className="finance-period-card income"><small>درآمد {clubFinance.periodDays} روز اخیر</small><strong>{clubFinance.periodTotals.income.toLocaleString("fa-IR")}</strong><span>سکه</span></article>
                  <article className="finance-period-card expense"><small>هزینه {clubFinance.periodDays} روز اخیر</small><strong>{clubFinance.periodTotals.expenses.toLocaleString("fa-IR")}</strong><span>سکه</span></article>
                  <article className={`finance-period-card ${clubFinance.periodTotals.net >= 0 ? "positive" : "negative"}`}><small>خالص دوره</small><strong>{clubFinance.periodTotals.net > 0 ? "+" : clubFinance.periodTotals.net < 0 ? "−" : ""}{Math.abs(clubFinance.periodTotals.net).toLocaleString("fa-IR")}</strong><span>سکه</span></article>
                </div>
              ) : clubFinance && <p className="muted finance-empty">تعداد تراکنش‌های دوره از ظرفیت گزارش بیشتر است؛ برای جلوگیری از نمایش جمع ناقص، خلاصه درآمد و هزینه نمایش داده نمی‌شود.</p>}
              <div className="finance-list-heading"><h3>آخرین تراکنش‌ها</h3><span>{clubFinance ? `${clubFinance.periodTransactionCount.toLocaleString("fa-IR")} تراکنش در ۳۰ روز اخیر` : "دفتر کل باشگاه"}</span></div>
              {financeBusy && <p className="muted">در حال دریافت اطلاعات مالی…</p>}
              {financeStatus && <p className="notice" role="status">{financeStatus}</p>}
              {!financeBusy && !financeStatus && clubFinance && clubFinance.transactions.length === 0 && <p className="muted finance-empty">هنوز تراکنشی برای این باشگاه ثبت نشده است.</p>}
              <div className="finance-transaction-list">
                {(clubFinance?.transactions ?? []).map((transaction) => {
                  const amount = (transaction.entries ?? []).reduce((total, entry) => total + Number(entry.amount ?? 0), 0);
                  const memo = (transaction.entries ?? []).map((entry) => entry.memo).filter(Boolean).join("، ");
                  const amountSign = amount > 0 ? "+" : amount < 0 ? "−" : "";
                  const timestamp = new Date(transaction.created_at);
                  const dateLabel = Number.isNaN(timestamp.getTime()) ? "زمان نامشخص" : timestamp.toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tehran" });
                  return <article className={`finance-transaction ${amount > 0 ? "income" : amount < 0 ? "expense" : "neutral"}`} key={transaction.id}>
                    <div className="finance-transaction-copy">
                      <strong>{financeReasonLabel(transaction.reason)}</strong>
                      <small>{memo || "ثبت در دفتر کل باشگاه"}</small>
                      <time dateTime={transaction.created_at}>{dateLabel}</time>
                    </div>
                    <b className="finance-amount">{amountSign}{Math.abs(amount).toLocaleString("fa-IR")} سکه</b>
                  </article>;
                })}
              </div>
              <button type="button" className="secondary-button" disabled={financeBusy || !session} onClick={() => session && void loadFinance(session.accessToken)}>به‌روزرسانی دفتر مالی</button>
              <p className="muted">مبالغ از تراکنش‌های واقعی دفتر کل خوانده می‌شوند؛ این بخش درآمد یا هزینه تخمینی نمایش نمی‌دهد.</p>
            </section>
            <section hidden={activeTab !== "club" || clubSubTab !== "facilities"} className="academy" aria-labelledby="facilities-heading">
              <h2 id="facilities-heading">🏟️ امکانات و تجهیزات باشگاه</h2>
              <div className="club-topline"><div><span className="club-level">توسعه زیرساخت</span><p>سطح باشگاه {shopClubLevel} · هر ۱۰۰ اعتبار یک سطح جدید باز می‌کند</p></div><div className="wallet"><span>🪙 {shopBalance.toLocaleString("fa-IR")}</span><small>موجودی باشگاه</small></div></div>
              <h3>امکانات و زیرساخت‌ها</h3>
              <div className="prospects compact-list">
                {shopCatalog.filter((item) => item.category === "facility").map((item) => {
                  const level = shopFacilities.find((facility) => facility.facility_key === item.item_key)?.level ?? 0;
                  const cost = item.base_price * (level + 1);
                  const requiredLevel = item.required_club_level + level * item.upgrade_level_step;
                  const locked = shopClubLevel < requiredLevel;
                  return <article className="prospect compact-player" key={item.item_key}>
                    <div className="player-summary">
                      <strong>{item.title} · سطح {level}/{item.max_level}</strong><small>{item.description}</small>
                      <span className="player-stats"><b>🪙 {cost.toLocaleString("fa-IR")}</b><b>پیش‌نیاز سطح {requiredLevel}</b></span>
                      <details><summary>جزئیات اثر، هزینه و پیش‌نیاز هر سطح</summary><ul>{Array.from({ length: item.max_level }, (_, index) => {
                        const targetLevel = index + 1;
                        const required = item.required_club_level + index * item.upgrade_level_step;
                        return <li key={targetLevel}>سطح {targetLevel}: نیاز باشگاه {required} · هزینه {Number(item.base_price * targetLevel).toLocaleString("fa-IR")} سکه · {shopEffectsText(item.effect_profile, targetLevel)}</li>;
                      })}</ul></details>
                      {locked && <small>برای ساخت یا ارتقای بعدی، سطح باشگاه باید به {requiredLevel} برسد.</small>}
                    </div>
                    <button type="button" disabled={shopBusy || level >= item.max_level || shopBalance < cost || locked} onClick={() => purchaseShopItem(item.item_key)}>{locked ? "قفل تا سطح " + requiredLevel : level ? "ارتقا" : "ساخت"}</button>
                  </article>;
                })}
              </div>
              <h3>تجهیزات و اقلام مصرفی</h3>
              <div className="prospects compact-list">
                {shopCatalog.filter((item) => item.category === "equipment").map((item) => {
                  const quantity = shopInventory.find((entry) => entry.item_key === item.item_key)?.quantity ?? 0;
                  const requiredLevel = item.required_club_level;
                  const locked = shopClubLevel < requiredLevel;
                  return <article className="prospect compact-player" key={item.item_key}>
                    <div className="player-summary">
                      <strong>{item.title} · موجودی {quantity}</strong><small>{item.description}</small>
                      <span className="player-stats"><b>🪙 {item.base_price.toLocaleString("fa-IR")}</b><b>پیش‌نیاز سطح {requiredLevel}</b></span>
                      <details><summary>جزئیات اثر و نحوه استفاده</summary><p>{shopEffectsText(item.effect_profile)}</p><p>این قلم پس از خرید در موجودی ذخیره می‌شود و اثر آن هنگام استفاده اعمال می‌شود.</p></details>
                      {locked && <small>برای خرید، سطح باشگاه باید حداقل {requiredLevel} باشد.</small>}
                    </div>
                    <button type="button" disabled={shopBusy || locked || shopBalance < item.base_price} onClick={() => purchaseShopItem(item.item_key)}>{locked ? "قفل تا سطح " + requiredLevel : "خرید"}</button>
                  </article>;
                })}
              </div>
              {shopStatus && <p className="notice" role="status">{shopStatus}</p>}
            </section>
            <section hidden={activeTab !== "club" || clubSubTab !== "tactics"} className="training-plan" aria-labelledby="tactics-heading">
              <h2 id="tactics-heading">تاکتیک مسابقه</h2>
              <label>آرایش<select value={tactics.formation} onChange={(event) => setTactics((value) => ({ ...value, formation: event.target.value }))}>
                <option value="4-3-3">۴-۳-۳</option><option value="4-4-2">۴-۴-۲</option><option value="4-2-3-1">۴-۲-۳-۱</option><option value="3-5-2">۳-۵-۲</option><option value="5-3-2">۵-۳-۲</option>
              </select></label>
              <label>ذهنیت<select value={tactics.mentality} onChange={(event) => setTactics((value) => ({ ...value, mentality: event.target.value }))}>
                <option value="very_defensive">بسیار دفاعی</option><option value="defensive">دفاعی</option><option value="balanced">متعادل</option><option value="attacking">تهاجمی</option><option value="very_attacking">بسیار تهاجمی</option>
              </select></label>
              <label>سرعت بازی<select value={tactics.tempo} onChange={(event) => setTactics((value) => ({ ...value, tempo: event.target.value }))}>
                <option value="slow">آهسته</option><option value="normal">عادی</option><option value="fast">سریع</option>
              </select></label>
              <label>پرس<select value={tactics.pressing} onChange={(event) => setTactics((value) => ({ ...value, pressing: event.target.value }))}>
                <option value="low">کم</option><option value="standard">معمولی</option><option value="high">فشار بالا</option>
              </select></label>
              <button type="button" onClick={saveTactics}>ذخیره تاکتیک</button>
              {tacticsStatus && <p className="notice" role="status">{tacticsStatus}</p>}
            </section>
            <section hidden={activeTab !== "club" || clubSubTab !== "squad"} className="academy" aria-labelledby="squad-heading">
              <h2 id="squad-heading">فهرست بازیکنان</h2>
              <p className="muted">بازیکنان تحت قرارداد باشگاه؛ بازیکنانی که از آکادمی ارتقا می‌یابند در این فهرست دیده می‌شوند.</p>
              <div className="training-plan">
                <h3>برنامه تمرین روزانه</h3>
                <label>برنامه<select value={trainingPlan} onChange={(event) => setTrainingPlan(event.target.value)}>
                  <option value="balanced">متعادل: پیشرفت +۱، آمادگی −۲</option>
                  <option value="development">پیشرفت: رشد +۱، آمادگی −۴</option>
                  <option value="recovery">بازیابی: آمادگی +۵، بدون رشد</option>
                </select></label>
                <button type="button" onClick={saveTrainingPlan}>ذخیره برنامه</button>
                {trainingStatus && <p className="notice" role="status">{trainingStatus}</p>}
              </div>
              {players.length === 0 ? <p className="muted">هنوز بازیکنی در تیم اصلی ثبت نشده است. از آکادمی بازیکن جذب و ارتقا بده.</p> : <LineupPitchEditor
                players={players}
                selectedPlayerIds={selectedPlayerIds}
                formation={tactics.formation}
                onChange={setSelectedPlayerIds}
                onPlayerDetails={(player) => setSelectedPlayer(players.find((item) => item.id === player.id) ?? null)}
              />}
              {contractStatus && <p className="notice" role="status">{contractStatus}</p>}
              <p className="muted">بازیکنان داخل زمین: {selectedPlayerIds.length.toLocaleString("fa-IR")} از ۱۱</p>
              <button type="button" disabled={lineupBusy || selectedPlayerIds.length !== 11} onClick={saveLineup}>{lineupBusy ? "در حال ذخیره…" : "ذخیره ترکیب اصلی"}</button>
              {lineupStatus && <p className="notice" role="status">{lineupStatus}</p>}
            </section>
            <section hidden={activeTab !== "matches"} className="academy league-workspace" aria-labelledby="matches-heading">
              <h2 id="matches-heading">🏆 لیگ‌ها و مسابقات</h2>
              <nav className="match-center-tabs" aria-label="بخش‌های مسابقات">
                <button type="button" className={matchCenterTab === "pyramid" ? "active" : ""} aria-pressed={matchCenterTab === "pyramid"} onClick={() => setMatchCenterTab("pyramid")}>🏆 لیگ هرمی</button>
                <button type="button" className={matchCenterTab === "club" ? "active" : ""} aria-pressed={matchCenterTab === "club"} onClick={() => setMatchCenterTab("club")}>⚽ مسابقات باشگاه</button>
                <button type="button" className={matchCenterTab === "friendly" ? "active" : ""} aria-pressed={matchCenterTab === "friendly"} onClick={() => setMatchCenterTab("friendly")}>🤝 بازی دوستانه</button>
              </nav>
              {matchCenterTab === "pyramid" && <div className="match-center-panel">
              <div className="league-tier-banner">
                <div><span className="club-level">سطح فعلی باشگاه</span><strong>{leagueData?.tier?.name ?? "لیگ پایه"}</strong><small>مسابقات هر روز ساعت {leagueData?.settings?.kickoffTime ?? "۲۰:۰۰"} به وقت ایران</small></div>
                <span className="league-emblem">🏆</span>
              </div>
              <nav className="section-subnav league-subnav" aria-label="بخش‌های لیگ">
                <button type="button" className={leagueSubTab === "overview" ? "active" : ""} onClick={() => setLeagueSubTab("overview")}>نمای کلی</button>
                <button type="button" className={leagueSubTab === "table" ? "active" : ""} onClick={() => setLeagueSubTab("table")}>جدول</button>
                <button type="button" className={leagueSubTab === "schedule" ? "active" : ""} onClick={() => setLeagueSubTab("schedule")}>بازی‌ها</button>
                <button type="button" className={leagueSubTab === "scorers" ? "active" : ""} onClick={() => setLeagueSubTab("scorers")}>گلزنان</button>
                <button type="button" className={leagueSubTab === "players" ? "active" : ""} onClick={() => setLeagueSubTab("players")}>بهترین‌ها</button>
              </nav>
              {leagueSubTab === "overview" && <>
                {leagueBusy ? <p className="muted">در حال دریافت وضعیت لیگ…</p> : <>
                  {leagueData?.currentSeason?.status === "running" ? <article className="prospect league-status-card">
                    <div><strong>⚽ {leagueData.currentSeason.name}</strong><p>فصل {Number(leagueData.currentSeason.seasonNo).toLocaleString("fa-IR")} · ۸ باشگاه · ۱۴ هفته</p><small>لیگ فعال است؛ مسابقات طبق برنامه به‌صورت خودکار برگزار می‌شوند.</small></div>
                    {(() => {
                      const next = leagueData.matches.filter((m) => (m.homeClubId === clubId || m.awayClubId === clubId) && m.status === "scheduled").sort((a,b) => a.kickoffAt.localeCompare(b.kickoffAt))[0];
                      return next ? <div className="next-fixture"><img className="yz-fixture-ball yz-ball-spin" src="/assets/yazdah/football.svg" alt="" /><b>بازی بعدی</b><strong>{next.homeClubName} - {next.awayClubName}</strong><small>{new Date(next.kickoffAt).toLocaleString("fa-IR",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Tehran"})}</small></div> : <small>تمام مسابقات این فصل برگزار شده‌اند.</small>;
                    })()}
                  </article> : leagueData?.queue?.status === "waiting" ? <article className="prospect league-status-card">
                    <strong>⏳ باشگاه در صف انتظار لیگ قرار دارد</strong>
                    <p>جایگاه شما: {leagueData.queue.position.toLocaleString("fa-IR")} · تعداد منتظران: {leagueData.queue.waitingCount.toLocaleString("fa-IR")} از ۸ تیم</p>
                    <div className="league-progress"><span style={{width: String(Math.min(100,(leagueData.queue.waitingCount/8)*100))+"%"}} /></div>
                    <small>با تکمیل ۸ تیم در سطح {leagueData.tier?.name ?? "پایه"}، لیگ با شناسه مستقل تشکیل و برنامه بازی‌ها اعلام می‌شود.</small>
                    {leagueData.currentSeason?.status === "completed" && <small>فصل قبلی پایان یافته؛ جدول نهایی و آمار آن همچنان در همین بخش در دسترس است.</small>}
                  </article> : leagueData?.currentSeason?.status === "completed" ? <article className="prospect league-status-card">
                    <strong>🏁 فصل {Number(leagueData.currentSeason.seasonNo).toLocaleString("fa-IR")} به پایان رسید</strong>
                    <p>{leagueData.currentSeason.name} · جدول و آمار نهایی در بخش‌های دیگر قابل مشاهده است.</p>
                    <small>باشگاه در سطح فعلی {leagueData.tier?.name ?? "پایه"} قرار دارد و برای فصل بعدی منتظر تکمیل ۸ تیم است.</small>
                  </article> : <article className="prospect league-status-card">
                    <strong>🚀 ورود به رقابت‌های هرمی یازده</strong>
                    <p>برای تشکیل هر لیگ باید دقیقاً ۸ باشگاه در صف همان سطح ثبت‌نام کنند. تا آن زمان ثبت‌نام‌ها به‌ترتیب در صف باقی می‌مانند.</p>
                    <div className="player-stats"><b>🏅 سطح شروع: {leagueData?.tier?.name ?? "پایه"}</b><b>👥 ظرفیت هر لیگ: ۸ تیم</b></div>
                    <button type="button" disabled={leagueJoinBusy || !session} onClick={joinLeague}>{leagueJoinBusy ? "در حال ثبت‌نام…" : "ثبت‌نام در لیگ"}</button>
                  </article>}
                  {leagueData?.currentSeason && <div className="league-quick-table">
                    <strong>جدول فعلی</strong>
                    {leagueData.standings.slice(0,4).map((entry,index)=><div className="league-table-row" key={entry.clubId}><b>{(index+1).toLocaleString("fa-IR")}</b><span>{entry.clubName}</span><strong>{entry.points.toLocaleString("fa-IR")} امتیاز</strong></div>)}
                    <button type="button" className="secondary-button" onClick={()=>setLeagueSubTab("table")}>مشاهده جدول کامل</button>
                  </div>}
                  <p className="muted league-promotion-note">سطح پایه: دو تیم اول صعود می‌کنند و هیچ تیمی سقوط نمی‌کند · سطح قهرمانان: هیچ تیمی صعود نمی‌کند و دو تیم آخر سقوط می‌کنند · سطوح میانی: دو تیم اول صعود و دو تیم آخر سقوط می‌کنند.</p>
                </>}
              </>}
              {leagueSubTab === "table" && <div className="league-table">
                <h3>جدول رده‌بندی {leagueData?.currentSeason ? "· "+leagueData.currentSeason.name : ""}</h3>
                {!leagueData?.standings.length ? <p className="muted">جدول پس از تشکیل لیگ نمایش داده می‌شود.</p> : <>
                  <div className="league-table-head"><span>رتبه</span><span>باشگاه</span><span>بازی</span><span>تفاضل</span><b>امتیاز</b></div>
                  {leagueData.standings.map((entry,index)=><div className={entry.clubId===clubId?"league-table-row mine":"league-table-row"} key={entry.clubId}>
                    <b>{(index+1).toLocaleString("fa-IR")}</b><span>{entry.clubName}</span><small>{entry.played.toLocaleString("fa-IR")}</small><small>{entry.goalDifference.toLocaleString("fa-IR")}</small><strong>{entry.points.toLocaleString("fa-IR")}</strong>
                  </div>)}
                  <small className="muted">دو تیم اول صعود (به‌جز قهرمانان) · دو تیم آخر سقوط (به‌جز پایه)</small>
                </>}
              </div>}
              {leagueSubTab === "schedule" && <div className="league-schedule">
                <h3>برنامه و نتایج مسابقات</h3>
                {leagueData?.currentSeason ? <>
                  <div className="league-round-switch"><button type="button" disabled={leagueRound<=1} onClick={()=>setLeagueRound((n)=>Math.max(1,n-1))}>هفته قبل</button><strong>هفته {leagueRound.toLocaleString("fa-IR")} از ۱۴</strong><button type="button" disabled={leagueRound>=14} onClick={()=>setLeagueRound((n)=>Math.min(14,n+1))}>هفته بعد</button></div>
                  {leagueData.matches.filter((match)=>match.round===leagueRound).map((match)=><article className="prospect league-fixture" key={match.id}>
                    <small>{new Date(match.kickoffAt).toLocaleDateString("fa-IR",{dateStyle:"medium",timeZone:"Asia/Tehran"})}</small>
                    <strong>{match.homeClubName}</strong><b>{match.status==="completed" ? String(match.homeScore)+" - "+String(match.awayScore) : "- : -"}</b><strong>{match.awayClubName}</strong>
                    {match.status==="completed" && <button type="button" className="secondary-button" onClick={()=>setSelectedMatchSimulationId(match.id)}>🎬 تماشای شبیه‌سازی مسابقه</button>}
                  </article>)}
                </> : <p className="muted">با تشکیل لیگ، برنامه کامل ۱۴ هفته‌ای در این بخش قرار می‌گیرد.</p>}
              </div>}
              {leagueSubTab === "scorers" && <div className="league-table">
                <h3>🥅 بهترین گلزنان لیگ</h3>
                {!leagueData?.topScorers.length ? <p className="muted">پس از برگزاری مسابقات، آمار گلزنان ثبت می‌شود.</p> : leagueData.topScorers.slice(0,8).map((player,index)=><div className="league-table-row" key={player.playerId}><b>{(index+1).toLocaleString("fa-IR")}</b><span>{player.playerName}<small>{player.clubName}</small></span><strong>{player.goals.toLocaleString("fa-IR")} گل</strong></div>)}
              </div>}
              {leagueSubTab === "players" && <div className="league-table">
                <h3>⭐ بهترین بازیکنان لیگ</h3>
                {!leagueData?.bestPlayers.length ? <p className="muted">رتبه‌بندی بازیکنان پس از شروع مسابقات شکل می‌گیرد.</p> : leagueData.bestPlayers.slice(0,8).map((player,index)=><div className="league-table-row" key={player.playerId}><b>{(index+1).toLocaleString("fa-IR")}</b><span>{player.playerName}<small>{player.clubName} · {player.goals.toLocaleString("fa-IR")} گل</small></span><strong>{Number(player.averageRating).toLocaleString("fa-IR",{maximumFractionDigits:2})}</strong></div>)}
              </div>}
              {leagueStatus && <p className="notice" role="status">{leagueStatus}</p>}

              </div>}
              {matchCenterTab === "club" && <div className="match-center-panel">
                {matchStatus && <p className="notice" role="status">{matchStatus}</p>}
                <div className="league-other-matches">
                  <h3>مسابقات باشگاه</h3>
                  {matches.filter((match)=>!leagueData?.matches.some((leagueMatch)=>leagueMatch.id===match.id)).length === 0
                    ? <p className="muted">هنوز مسابقهٔ دیگری برای باشگاه ثبت نشده است.</p>
                    : matches.filter((match)=>!leagueData?.matches.some((leagueMatch)=>leagueMatch.id===match.id)).map((match)=>{
                      const home = match.home_club_id===clubId;
                      const opponent = home ? match.away_club_id : match.home_club_id;
                      const score = match.home_score===null || match.away_score===null ? "در انتظار نتیجه" : String(match.home_score)+" - "+String(match.away_score);
                      const canResolve = match.status==="scheduled" && new Date(match.kickoff_at).getTime()<=Date.now();
                      return <article className="prospect compact-player" key={match.id}>
                        <span>{(match.competition?.name ?? "مسابقه دوستانه") + " · " + (home ? "میزبان" : "میهمان") + " · حریف " + opponent.slice(0,6) + " · " + new Date(match.kickoff_at).toLocaleDateString("fa-IR") + " · " + score}</span>
                        {canResolve && <button type="button" disabled={matchBusyId===match.id} onClick={()=>resolveMatch(match.id)}>ثبت نتیجه</button>}
                        {match.status==="completed" && <button type="button" className="secondary-button" onClick={()=>setSelectedMatchSimulationId(match.id)}>🎬 بازپخش مسابقه</button>}
                      </article>;
                    })}
                </div>
              </div>}
              {matchCenterTab === "friendly" && <div className="match-center-panel">
                {session
                  ? <FriendlyMatches accessToken={session.accessToken} onMatchesChanged={() => { void loadMatches(session.accessToken); }} />
                  : <p className="muted">برای ثبت و پاسخ به درخواست‌های دوستانه، ابتدا وارد باشگاه شو.</p>}
              </div>}
              {selectedMatchSimulationId && <MatchSimulation key={selectedMatchSimulationId} matchId={selectedMatchSimulationId} accessToken={session?.accessToken ?? ""} onClose={()=>setSelectedMatchSimulationId("")} />}
            </section>
<nav className="section-subnav" hidden={activeTab !== "market"} aria-label="بخش‌های بازار">
              <button type="button" className={marketSubTab === "browse" ? "active" : ""} onClick={() => { setMarketSubTab("browse"); if (session) void loadMarket(session.accessToken); }}>📄 بازیکنان قراردادی</button>
              <button type="button" className={marketSubTab === "free" ? "active" : ""} onClick={() => { setMarketSubTab("free"); if (session) void loadMarket(session.accessToken); }}>🆓 بازیکنان آزاد</button>
              <button type="button" className={marketSubTab === "offers" ? "active" : ""} onClick={() => { setMarketSubTab("offers"); if (session) void loadMarket(session.accessToken); }}>🤝 پیشنهادها</button>
              <button type="button" className={marketSubTab === "my" ? "active" : ""} onClick={() => { setMarketSubTab("my"); if (session) { void loadPlayers(session.accessToken); void loadOwnListings(session.accessToken); } }}>📋 آگهی‌های من</button>
              <button type="button" className={marketSubTab === "staff" ? "active" : ""} onClick={() => { setMarketSubTab("staff"); if (session) { void loadStaff(session.accessToken); void loadStaffMarket(session.accessToken); } }}>🧑‍💼 کادر فنی</button>
            </nav>
            <section hidden={activeTab !== "market" || !["browse","my","free","offers"].includes(marketSubTab)} className="academy" aria-labelledby="market-heading">
              <h2 id="market-heading">بازار نقل‌وانتقالات</h2>
              <p className="muted">بازیکنان آزاد بدون رضایت‌نامه جذب می‌شوند؛ بازیکنان تحت قرارداد با پیشنهاد و توافق دو باشگاه منتقل می‌شوند.</p>
              <div hidden={marketSubTab !== "my"}>
                <h3>آگهی‌های فروش باشگاه</h3>
                {ownListings.length === 0 ? <p className="muted">آگهی فعالی ندارید.</p> : <div className="prospects">
                  {ownListings.map((listing) => { const player = players.find((item) => item.id === listing.player_id); return <article className="prospect" key={listing.id}>
                    <div><strong>{player?.full_name ?? "بازیکن"}</strong><p>{player?.position ?? "—"} · قدرت {player?.overall ?? "—"} · مبلغ رضایت‌نامه {Number(listing.asking_price).toLocaleString("fa-IR")} سکه</p></div>
                    <button type="button" disabled={marketBusy} onClick={() => withdrawListing(listing.id)}>برداشتن آگهی</button>
                  </article>; })}
                </div>}
                <h3>بازیکنان تحت قرارداد باشگاه</h3>
                {players.filter((player) => player.contract_type !== "appearance" && !ownListings.some((listing) => listing.player_id === player.id)).length === 0
                  ? <p className="muted">بازیکن قراردادی دیگری برای فروش ندارید.</p>
                  : <div className="prospects">{players.filter((player) => player.contract_type !== "appearance" && !ownListings.some((listing) => listing.player_id === player.id)).map((player) => <article className="prospect" key={player.id}>
                    <div><strong>{player.full_name}</strong><p>{player.position} · قدرت {player.overall} · پتانسیل {player.potential}</p></div>
                    <label>مبلغ رضایت‌نامه<input type="number" min={1} step={1} value={marketPrices[player.id] ?? ""} onChange={(event) => setMarketPrices((prices) => ({ ...prices, [player.id]: event.target.value }))} /></label>
                    <button type="button" disabled={marketBusy} onClick={() => listPlayer(player.id)}>صدور آگهی فروش</button>
                  </article>)}</div>}
              </div>
              <div hidden={marketSubTab !== "browse"}>
                <h3>بازیکنان تحت قرارداد سایر باشگاه‌ها</h3>
                <label className="market-filter">فیلتر پست بازیکن
                  <select value={marketPositionFilter} onChange={(event) => setMarketPositionFilter(event.target.value)}>
                    <option value="all">همه پست‌ها</option><option value="GK">دروازه‌بان</option><option value="CB">مدافع میانی</option><option value="LB">مدافع چپ</option><option value="RB">مدافع راست</option><option value="DM">هافبک دفاعی</option><option value="CM">هافبک میانی</option><option value="AM">هافبک هجومی</option><option value="LW">وینگر چپ</option><option value="RW">وینگر راست</option><option value="ST">مهاجم</option>
                  </select>
                </label>
                {marketListings.filter((listing) => marketPositionFilter === "all" || listing.player.position === marketPositionFilter).length === 0
                  ? <p className="muted">در حال حاضر بازیکن قراردادی آگهی‌شده‌ای وجود ندارد.</p>
                  : <div className="prospects compact-list">{marketListings.filter((listing) => marketPositionFilter === "all" || listing.player.position === marketPositionFilter).map((listing) => <article className="prospect compact-player" key={listing.id}>
                    <div className="player-summary"><strong>{countryFlag(listing.player.nationality_code)} {listing.player.full_name}</strong><span className="player-stats"><b>⚽ {listing.player.position}</b><b>⭐ {listing.player.overall}</b><b>📈 {listing.player.potential}</b><b>🪙 رضایت‌نامه {Number(listing.asking_price).toLocaleString("fa-IR")}</b></span><small>باشگاه مالک: {listing.seller.name}</small></div>
                    <div className="player-actions"><button type="button" className="secondary-button" onClick={() => { setSelectedMarketListing(listing); setMarketOfferAmount(String(listing.asking_price)); setMarketOfferType("transfer"); }}>جزئیات و پیشنهاد</button></div>
                  </article>)}</div>}
              </div>
              <div hidden={marketSubTab !== "free"}>
                <h3>بازیکنان آزاد</h3>
                <p className="muted">برای بازیکن آزاد رضایت‌نامه پرداخت نمی‌کنی؛ فقط دستمزد حضور او در هر مسابقه از موجودی باشگاه کسر می‌شود.</p>
                {freeAgents.length === 0 ? <p className="muted">فعلاً بازیکن آزادی در بازار نیست؛ با ثبت باشگاه‌های جدید، بازیکنان آزاد تازه به بازار اضافه می‌شوند.</p> : <div className="prospects compact-list">
                  {freeAgents.slice(0,40).map((player) => <article className="prospect compact-player" key={player.id}>
                    <div className="player-summary"><strong>{countryFlag(player.nationality_code)} {player.full_name}</strong><span className="player-stats"><b>⚽ {player.position}</b><b>⭐ {player.overall}</b><b>📈 {player.potential}</b><b>🪙 {Number(player.per_match_wage).toLocaleString("fa-IR")} در هر بازی</b></span><small>سطح: {player.ordinary_tier === "elite" ? "نخبه" : player.ordinary_tier === "prospect" ? "مستعد" : "پایه"} · بدون رضایت‌نامه</small></div>
                    <button type="button" disabled={marketBusy} onClick={() => signFreeAgent(player.id)}>جذب آزاد</button>
                  </article>)}
                </div>}
              </div>
              <div hidden={marketSubTab !== "offers"}>
                <h3>پیشنهادهای دریافتی و ارسالی</h3>
                {transferOffers.length === 0 ? <p className="muted">هنوز پیشنهادی ثبت نشده است.</p> : <div className="prospects">
                  {transferOffers.map((offer) => {
                    const incoming = offer.seller_club_id === clubId;
                    const typeLabel = offer.offer_type === "swap" ? "معاوضه" : offer.offer_type === "loan" ? "قرضی" : "انتقال قطعی";
                    return <article className="prospect" key={offer.id}>
                      <div><strong>{offer.player?.full_name ?? "بازیکن"} · {typeLabel}</strong><p>{incoming ? "از طرف " + (offer.buyer?.name ?? "باشگاه خریدار") : "به " + (offer.seller?.name ?? "باشگاه فروشنده")}</p><small>مبلغ پیشنهادی: {Number(offer.offer_amount).toLocaleString("fa-IR")} · {offer.status === "countered" ? "پیشنهاد متقابل: " + Number(offer.counter_amount ?? 0).toLocaleString("fa-IR") : offer.status === "pending" ? "در انتظار پاسخ" : offer.status === "completed" ? "نهایی‌شده" : offer.status === "rejected" ? "ردشده" : offer.status}</small>{offer.loan_days && <small>مدت قرض: {offer.loan_days} روز</small>}</div>
                      {incoming && offer.status === "pending" && <div className="player-actions">
                        <button type="button" disabled={marketBusy} onClick={() => respondTransferOffer(offer.id,"accept")}>تأیید پیشنهاد</button>
                        <button type="button" className="secondary-button" disabled={marketBusy} onClick={() => respondTransferOffer(offer.id,"reject")}>رد</button>
                        <label>مبلغ جدید<input type="number" min={1} value={counterAmounts[offer.id] ?? ""} onChange={(event) => setCounterAmounts((values) => ({ ...values,[offer.id]:event.target.value }))} /></label>
                        <button type="button" className="secondary-button" disabled={marketBusy} onClick={() => respondTransferOffer(offer.id,"counter")}>ارسال پیشنهاد متقابل</button>
                      </div>}
                      {!incoming && offer.status === "countered" && <button type="button" disabled={marketBusy} onClick={() => acceptTransferCounter(offer.id)}>پذیرش پیشنهاد متقابل</button>}
                    </article>;
                  })}
                </div>}
              </div>
              {marketStatus && <p className="notice" role="status">{marketStatus}</p>}
            </section>
            <section hidden={activeTab !== "market" || marketSubTab !== "staff"} className="academy" aria-labelledby="staff-heading">
              <h2 id="staff-heading">بازار جذب کادر فنی و مدیریتی</h2>
              <p className="muted">سرمربی، مربی، پزشک، بدنساز، مدیر فنی و مدیر نقل‌وانتقالات مانند بازیکن از بازار جذب می‌شوند. هیچ عضوی بدون پرداخت هزینه جذب و عقد قرارداد به باشگاه اضافه نمی‌شود.</p>
              <h3>کادر فعلی باشگاه</h3>
              {staff.length === 0 ? <p className="muted">کادر فنی هنوز عضوی ندارد.</p> : <div className="prospects">
                {staff.map((member) => {
                  const nextTier = staffNextTier(member.staff_tier);
                  const requiredLevel = nextTier ? staffTierRequirement(nextTier) : 100;
                  const upgradeCost = nextTier ? Number(member.weekly_wage) * (staffTierMultiplier(nextTier) - staffTierMultiplier(member.staff_tier)) : 0;
                  return <article className="prospect" key={member.id}>
                    <div>
                      <strong>{member.full_name}</strong>
                      <p>{({head_coach:"سرمربی",coach:"مربی",technical:"مدیر فنی",medical:"پزشک",fitness:"مربی بدنساز",transfer_director:"مدیر نقل‌وانتقالات"} as Record<string,string>)[member.staff_role] ?? member.staff_role} · {({ordinary:"معمولی",professional:"حرفه‌ای",legendary:"افسانه‌ای"} as Record<string,string>)[member.staff_tier]} · مهارت {member.skill}</p>
                      <small>هزینه جذب {Number(member.signing_fee).toLocaleString("fa-IR")} سکه · حقوق هفتگی: {Number(member.weekly_wage).toLocaleString("fa-IR")} · {member.released_at ? "فسخ‌شده" : `قرارداد تا ${member.contract_until ?? "نامشخص"}`}</small>
                      <details><summary>جزئیات اثر در سطوح مختلف</summary>
                        <p>سطح فعلی ({member.staff_tier === "ordinary" ? "معمولی" : member.staff_tier === "professional" ? "حرفه‌ای" : "افسانه‌ای"}): {shopEffectsText(member.effect_profile)}</p>
                        {nextTier && (() => {
                          const nextSkill = Math.min(100, member.skill + (nextTier === "professional" ? 10 : 15));
                          return <p>پس از ارتقا به {nextTier === "professional" ? "حرفه‌ای" : "افسانه‌ای"} · مهارت {nextSkill}: {shopEffectsText(staffEffectProfile(member.staff_role, nextSkill))}</p>;
                        })()}
                        {nextTier && <p>پیش‌نیاز ارتقا: سطح باشگاه {requiredLevel} · هزینه: {upgradeCost.toLocaleString("fa-IR")} سکه</p>}
                      </details>
                    </div>
                    <div className="button-stack">
                      {!member.released_at && nextTier && <button type="button" disabled={staffBusy || shopClubLevel < requiredLevel} onClick={() => upgradeStaff(member.id)}>ارتقا</button>}
                      {!member.released_at && <button type="button" disabled={staffBusy} onClick={() => releaseStaff(member.id)}>فسخ قرارداد</button>}
                    </div>
                  </article>;
                })}
              </div>}
              <h3>اعضای آزاد کادر برای جذب</h3>
              {staffMarket.length === 0 ? <p className="muted">در حال حاضر گزینه‌ای برای جذب وجود ندارد.</p> : <div className="prospects">
                {staffMarket.map((candidate) => {
                  const requiredLevel = candidate.required_club_level ?? staffTierRequirement(candidate.staff_tier);
                  const locked = shopClubLevel < requiredLevel;
                  return <article className="prospect" key={candidate.id}>
                    <div>
                      <strong>{candidate.full_name}</strong>
                      <p>{({head_coach:"سرمربی",coach:"مربی",technical:"مدیر فنی",medical:"پزشک",fitness:"مربی بدنساز",transfer_director:"مدیر نقل‌وانتقالات"} as Record<string,string>)[candidate.staff_role] ?? candidate.staff_role} · {({ordinary:"معمولی",professional:"حرفه‌ای",legendary:"افسانه‌ای"} as Record<string,string>)[candidate.staff_tier]} · مهارت {candidate.skill}</p>
                      <small>هزینه جذب: {Number(candidate.signing_fee).toLocaleString("fa-IR")} سکه · حقوق هفتگی: {Number(candidate.weekly_wage).toLocaleString("fa-IR")} · پیش‌نیاز سطح باشگاه: {requiredLevel}</small>
                      <details><summary>جزئیات اثر و شرایط جذب</summary><p>{shopEffectsText(candidate.effect_profile)}</p><p>برای جذب این سطح، باشگاه باید به سطح {requiredLevel} رسیده باشد.</p></details>
                    </div>
                    <button type="button" disabled={staffBusy || locked} onClick={() => signStaffMarketListing(candidate.id)}>{locked ? "قفل تا سطح " + requiredLevel : "جذب و عقد قرارداد"}</button>
                  </article>;
                })}
              </div>}
              {staffStatus && <p className="notice" role="status">{staffStatus}</p>}
            </section>
            <section hidden={activeTab !== "shop"} className="academy" aria-labelledby="shop-heading">
              <h2 id="shop-heading">🏪 فروشگاه باشگاه</h2>
              <div className="club-topline"><div><span className="club-level">خرید و ارتقای امکانات</span><h3>توسعه باشگاه</h3><p>سطح باشگاه {shopClubLevel} · اعتبار {shopReputation % 100}/100 تا سطح بعدی؛ هر ۱۰۰ اعتبار یک سطح</p></div><div className="wallet"><span>🪙 {shopBalance.toLocaleString("fa-IR")}</span><small>موجودی قابل خرید</small></div></div>
              <nav className="section-subnav" aria-label="دسته‌های فروشگاه">
                <button type="button" className={shopSubTab === "facilities" ? "active" : ""} onClick={() => setShopSubTab("facilities")}>🏟️ امکانات</button>
                <button type="button" className={shopSubTab === "equipment" ? "active" : ""} onClick={() => setShopSubTab("equipment")}>🎒 تجهیزات</button>
                <button type="button" className={shopSubTab === "packs" ? "active" : ""} onClick={() => setShopSubTab("packs")}>🎁 بسته‌ها</button>
              </nav>
              <div hidden={shopSubTab !== "facilities"}>
                <h3>🏟️ امکانات باشگاه</h3>
                <div className="prospects compact-list">
                  {shopCatalog.filter((item) => item.category === "facility").map((item) => {
                    const level = shopFacilities.find((facility) => facility.facility_key === item.item_key)?.level ?? 0;
                    const cost = item.base_price * (level + 1);
                    const requiredLevel = item.required_club_level + level * item.upgrade_level_step;
                    const locked = shopClubLevel < requiredLevel;
                    return <article className="prospect compact-player" key={item.item_key}>
                      <div className="player-summary">
                        <strong>{item.title} · سطح {level}/{item.max_level}</strong>
                        <small>{item.description}</small>
                        <span className="player-stats"><b>🪙 {cost.toLocaleString("fa-IR")}</b><b>📈 ارتقا دائمی</b></span>
                        <details><summary>جزئیات اثر، هزینه و پیش‌نیاز هر سطح</summary>
                          <ul>{Array.from({ length: item.max_level }, (_, index) => {
                            const targetLevel = index + 1;
                            const required = item.required_club_level + index * item.upgrade_level_step;
                            return <li key={targetLevel}>سطح {targetLevel}: نیاز باشگاه {required} · هزینه {Number(item.base_price * targetLevel).toLocaleString("fa-IR")} سکه · {shopEffectsText(item.effect_profile, targetLevel)}</li>;
                          })}</ul>
                        </details>
                        {locked && <small>برای ارتقای بعدی، سطح باشگاه باید به {requiredLevel} برسد.</small>}
                      </div>
                      <button type="button" disabled={shopBusy || level >= item.max_level || shopBalance < cost || locked} onClick={() => purchaseShopItem(item.item_key)}>{level ? "ارتقا" : locked ? "قفل تا سطح " + requiredLevel : "ساخت"}</button>
                    </article>;
                  })}
                </div>
              </div>
              <div hidden={shopSubTab !== "equipment"}>
                <h3>🎒 تجهیزات و اقلام</h3>
                <div className="prospects compact-list">
                  {shopCatalog.filter((item) => item.category === "equipment").map((item) => {
                    const quantity = shopInventory.find((entry) => entry.item_key === item.item_key)?.quantity ?? 0;
                    const requiredLevel = item.required_club_level;
                    const locked = shopClubLevel < requiredLevel;
                    const needsPlayer = ["training_equipment","medical_supplies","nutrition_pack","recovery_kit","travel_kit"].includes(item.item_key);
                    const selectedPlayerId = equipmentPlayerIds[item.item_key] ?? players[0]?.id ?? "";
                    return <article className="prospect compact-player" key={item.item_key}>
                      <div className="player-summary">
                        <strong>{item.title} · موجودی {quantity}</strong>
                        <small>{item.description}</small>
                        <span className="player-stats"><b>🪙 {item.base_price.toLocaleString("fa-IR")}</b><b>پیش‌نیاز سطح {requiredLevel}</b></span>
                        <details><summary>جزئیات اثر و نحوه استفاده</summary><p>{shopEffectsText(item.effect_profile)}</p><p>این قلم پس از خرید در موجودی ذخیره می‌شود و اثر آن هنگام استفاده اعمال می‌شود.</p></details>
                        {needsPlayer && <select aria-label={"بازیکن برای استفاده از " + item.title} value={selectedPlayerId} onChange={(event) => setEquipmentPlayerIds((current) => ({ ...current, [item.item_key]: event.target.value }))}>
                          <option value="">انتخاب بازیکن</option>
                          {players.map((player) => <option key={player.id} value={player.id}>{player.full_name} · قدرت {player.overall} · آمادگی {player.fitness}</option>)}
                        </select>}
                        {locked && <small>برای خرید، سطح باشگاه باید حداقل {requiredLevel} باشد.</small>}
                      </div>
                      <div className="button-stack">
                        <button type="button" disabled={shopBusy || locked || shopBalance < item.base_price} onClick={() => purchaseShopItem(item.item_key)}>{locked ? "قفل تا سطح " + requiredLevel : "خرید"}</button>
                        {quantity > 0 && <button type="button" disabled={shopBusy || (needsPlayer && !selectedPlayerId)} onClick={() => useShopItem(item.item_key, needsPlayer ? selectedPlayerId : undefined)}>استفاده</button>}
                      </div>
                    </article>;
                  })}
                </div>
              </div>
              <div hidden={shopSubTab !== "packs"}>
              <h3>🎁 بسته‌های بازیکن ویژه</h3>
              {shopPacks.length === 0 ? <p className="muted">بسته ویژه‌ای در حال حاضر برای فروش فعال نشده است.</p> : <div className="prospects compact-list">
                {shopPacks.map((pack) => <article className="prospect compact-player" key={pack.pack_key}>
                  <div className="player-summary"><strong>{pack.title}</strong><span className="player-stats"><b>✨ {pack.pack_key === "epic" ? "حماسی" : pack.pack_key === "legendary" ? "افسانه‌ای" : "آیکونیک"}</b><b>🪙 {pack.price.toLocaleString("fa-IR")}</b></span></div>
                  <button type="button" disabled={shopBusy || shopBalance < pack.price} onClick={() => openPlayerPack(pack.pack_key)}>بازکردن</button>
                </article>)}
              </div>}
              </div>
              {shopStatus && <p className="notice" role="status">{shopStatus}</p>}
            </section>
            <section hidden={activeTab !== "club" || clubSubTab !== "academy"} className="academy" aria-labelledby="academy-heading">
              <h2 id="academy-heading">🎓 آکادمی باشگاه</h2>
              {!academy.enabled ? <>
                <article className="prospect academy-locked">
                  <strong>🔒 آکادمی هنوز فعال نیست</strong>
                  <p>برای پرورش استعدادهای اختصاصی، سطح باشگاه باید حداقل ۳ باشد و هزینه فعال‌سازی پرداخت شود.</p>
                  <div className="player-stats"><b>🏅 سطح فعلی: {clubProfile?.level ?? 1} از ۳</b><b>🪙 هزینه فعال‌سازی: ۵۰٬۰۰۰ سکه</b></div>
                  <button type="button" className="academy-activate-button" disabled={academyBusy || !clubProfile || clubProfile.level < 3 || clubProfile.economy.balance < 50000} onClick={activateAcademy}>
                    {academyBusy ? "در حال فعال‌سازی…" : "🎓 فعال‌سازی آکادمی"}
                  </button>
                  <small className="academy-requirements">
                    {clubProfile && clubProfile.level < 3
                      ? `🔒 ابتدا سطح باشگاه را به ۳ برسان؛ سطح فعلی ${clubProfile.level} است.`
                      : (clubProfile?.economy.balance ?? 0) < 50000
                        ? `🪙 برای فعال‌سازی ${Math.max(0, 50000 - (clubProfile?.economy.balance ?? 0)).toLocaleString("fa-IR")} سکه دیگر نیاز داری.`
                        : "شرایط فعال‌سازی فراهم است؛ با زدن دکمه، ۵۰٬۰۰۰ سکه پرداخت می‌شود."}
                  </small>
                </article>
              </> : <>
                <div className="club-topline academy-topline">
                  <div><span className="club-level">سطح {academy.academy_level} آکادمی</span><h3>🌱 مرکز پرورش استعداد</h3><p>ظرفیت: {prospects.filter((p) => p.status === "training").length} از {academy.capacity} · رشد ماهانه: +{academyGrowth}</p></div>
                  <div className="wallet"><span>🎓 {prospects.filter((p) => p.status === "training").length}/{academy.capacity}</span><small>ظرفیت فعال</small></div>
                </div>
                <p className="muted">هر ماه ۱ تا ۳ استعداد با سطح و پتانسیل متفاوت معرفی می‌شود. کیفیت آن‌ها به سطح، اعتبار و کادر فنی باشگاه وابسته است.</p>
                {academyIntake > 0 && <p className="notice">✨ این ماه {academyIntake} استعداد جدید به آکادمی معرفی شد.</p>}
                {academy.academy_level < 5 && <button type="button" className="secondary-button" disabled={academyBusy || (clubProfile?.economy.balance ?? 0) < academy.academy_level * 40000} onClick={upgradeAcademy}>⬆️ ارتقای آکادمی · {((academy.academy_level) * 40000).toLocaleString("fa-IR")} سکه</button>}
                {prospects.filter((p) => p.status === "training").length === 0 ? <p className="muted">در حال حاضر استعداد فعالی وجود ندارد؛ با شروع ماه جدید، نسل بعدی معرفی می‌شود.</p> : <div className="prospects compact-list">
                  {prospects.filter((p) => p.status === "training").slice(0, 5).map((prospect) => <article className="prospect compact-player" key={prospect.id}>
                    <div className="player-summary">
                      <strong>{countryFlag(prospect.nationality_code)} {prospect.full_name}</strong>
                      <span className="player-stats"><b>⚽ {prospect.position}</b><b>⭐ {prospect.current_rating}</b><b>📈 {prospect.potential}</b><b>🎂 {new Date(prospect.birth_date).toLocaleDateString("fa-IR")}</b></span>
                    </div>
                    <div className="player-actions">
                      <button type="button" className="secondary-button" disabled={academyBusy} onClick={() => promoteProspect(prospect.id)}>ارتقا به تیم اصلی</button>
                      <input aria-label={`قیمت پیشنهادی ${prospect.full_name}`} type="number" min="1" placeholder="مبلغ سکه" value={marketPrices[`academy:${prospect.id}`] ?? ""} onChange={(event) => setMarketPrices((values) => ({ ...values, [`academy:${prospect.id}`]: event.target.value }))} />
                      <button type="button" disabled={academyBusy} onClick={() => createAcademyOffer(prospect.id, "sale")}>عرضه برای فروش</button>
                      <select aria-label="مدت قرض" value={academyLoanDays} onChange={(event) => setAcademyLoanDays(Number(event.target.value))}><option value={7}>۷ روز</option><option value={14}>۱۴ روز</option><option value={30}>۳۰ روز</option></select>
                      <button type="button" disabled={academyBusy} onClick={() => createAcademyOffer(prospect.id, "loan")}>پیشنهاد قرض</button>
                    </div>
                  </article>)}
                </div>}
                {academyOffers.length > 0 && <><h3>بازار استعدادها</h3><div className="prospects compact-list">
                  {academyOffers.slice(0, 5).map((offer) => <article className="prospect compact-player" key={offer.id}>
                    <div className="player-summary"><strong>{countryFlag(offer.player?.nationality_code)} {offer.player?.full_name ?? "استعداد آکادمی"}</strong>
                      <span className="player-stats"><b>{offer.offer_type === "sale" ? "انتقال قطعی" : `قرضی · ${offer.loan_days} روز`}</b><b>⭐ {offer.player?.current_rating ?? "—"}</b><b>📈 {offer.player?.potential ?? "—"}</b><b>🪙 {Number(offer.asking_price).toLocaleString("fa-IR")}</b></span>
                      <small>باشگاه عرضه‌کننده: {offer.seller?.name ?? "نامشخص"}</small></div>
                    <button type="button" disabled={academyBusy || (clubProfile?.economy.balance ?? 0) < offer.asking_price} onClick={() => acceptAcademyOffer(offer)}>{offer.offer_type === "sale" ? "خرید" : "قرض‌گرفتن"}</button>
                  </article>)}
                </div></>}
                {academyLoans.length > 0 && <><h3>قراردادهای قرضی فعال</h3><div className="prospects compact-list">
                  {academyLoans.map((loan) => <article className="prospect compact-player" key={loan.id}>
                    <div className="player-summary"><strong>{loan.player?.full_name ?? "بازیکن قرضی"}</strong><small>پایان قرارداد: {new Date(loan.ends_at).toLocaleDateString("fa-IR")}</small></div>
                    {loan.borrower_club_id === clubProfile?.id && <button type="button" disabled={academyBusy} onClick={() => returnAcademyLoan(loan.id)}>بازگشت زودتر</button>}
                    {loan.lender_club_id === clubProfile?.id && <small>بازگشت خودکار در موعد قرارداد</small>}
                  </article>)}
                </div></>}
              </>}
              {academyStatus && <p className="notice" role="status">{academyStatus}</p>}
            </section>
          </div>
        ) : session ? (
          <form onSubmit={submit}>
            <label>
              نام باشگاه
              <input required minLength={2} maxLength={60} value={clubName}
                onChange={(event) => setClubName(event.target.value)} placeholder="مثلاً شاهین تهران" />
            </label>
            <label>
              شناسه لاتین باشگاه
              <input required minLength={3} maxLength={40} pattern="[A-Za-z0-9][A-Za-z0-9-]{2,39}"
                value={clubSlug} onChange={(event) => setClubSlug(event.target.value)}
                placeholder="مثلاً tehran-shahin" />
            </label>
            <label>
              شهر <span>(اختیاری)</span>
              <input maxLength={100} value={city} onChange={(event) => setCity(event.target.value)} placeholder="تهران" />
            </label>
            <label>
              کد کشور دوحرفی <span>(اختیاری)</span>
              <input maxLength={2} pattern="[A-Za-z]{2}" value={countryCode}
                onChange={(event) => setCountryCode(event.target.value)} placeholder="IR" />
            </label>
            <button type="submit" disabled={busy}>
              {busy ? "در حال ثبت…" : "ساخت باشگاه و شروع بازی"}
            </button>
          </form>
        ) : (
          <div className="muted">
            {busy ? "در حال ورود امن به یازده…" : "برای شروع، مینی‌اپ را با دکمه ورود به باشگاه در گفت‌وگوی خصوصی ربات باز کن."}
          </div>
        )}
        {status && <p className="notice" role="status">{status}</p>}
        {selectedPlayer && <div className="modal-backdrop" role="presentation" onClick={() => setSelectedPlayer(null)}><section className="detail-modal" role="dialog" aria-modal="true" aria-labelledby="player-detail-title" onClick={(event) => event.stopPropagation()}><button type="button" className="modal-close" onClick={() => setSelectedPlayer(null)} aria-label="بستن">×</button><h2 id="player-detail-title">{countryFlag(selectedPlayer.nationality_code)} {selectedPlayer.full_name}</h2><div className="detail-grid"><span>⚽ پست<strong>{selectedPlayer.position}</strong></span><span>⭐ قدرت<strong>{selectedPlayer.overall}</strong></span><span>📈 پتانسیل<strong>{selectedPlayer.potential}</strong></span><span>⚡ آمادگی<strong>{selectedPlayer.fitness}</strong></span><span>💚 روحیه<strong>{selectedPlayer.morale}</strong></span><span>🪙 رضایت‌نامه<strong>{Number(selectedPlayer.release_clause).toLocaleString("fa-IR")}</strong></span></div><p className="muted">قرارداد: {selectedPlayer.contract_until ?? "نامشخص"} · دستمزد هفتگی: {Number(selectedPlayer.weekly_wage).toLocaleString("fa-IR")} سکه</p><form className="contract-form" onSubmit={(event) => { void renewPlayerContract(event, selectedPlayer.id); }}><label>تمدید تا<input required name="contractUntil" type="date" defaultValue={selectedPlayer.contract_until ?? ""} /></label><label>حقوق هفتگی<input required name="weeklyWage" type="number" min={0} max={100000000} defaultValue={selectedPlayer.weekly_wage} /></label><button type="submit">ثبت قرارداد</button></form></section></div>}
        {selectedMarketListing && <div className="modal-backdrop" role="presentation" onClick={() => setSelectedMarketListing(null)}><section className="detail-modal" role="dialog" aria-modal="true" aria-labelledby="market-detail-title" onClick={(event) => event.stopPropagation()}><button type="button" className="modal-close" onClick={() => setSelectedMarketListing(null)} aria-label="بستن">×</button><h2 id="market-detail-title">{countryFlag(selectedMarketListing.player.nationality_code)} {selectedMarketListing.player.full_name}</h2><div className="detail-grid"><span>⚽ پست<strong>{selectedMarketListing.player.position}</strong></span><span>⭐ قدرت<strong>{selectedMarketListing.player.overall}</strong></span><span>📈 پتانسیل<strong>{selectedMarketListing.player.potential}</strong></span><span>🪙 رضایت‌نامه<strong>{Number(selectedMarketListing.asking_price).toLocaleString("fa-IR")}</strong></span></div><p className="muted">باشگاه مالک: {selectedMarketListing.seller.name}. مبلغ رضایت‌نامه، قیمت قطعی نیست؛ باشگاه مالک پیشنهاد را تأیید یا مبلغ جدیدی اعلام می‌کند.</p>
          <label>نوع معامله<select value={marketOfferType} onChange={(event) => { const value = event.target.value as "transfer"|"swap"|"loan"; setMarketOfferType(value); if (value === "swap") setMarketOfferAmount("0"); if (value === "transfer" && selectedMarketListing) setMarketOfferAmount(String(selectedMarketListing.asking_price)); }}><option value="transfer">انتقال قطعی با پیشنهاد مبلغ</option><option value="swap">معاوضه بازیکن</option><option value="loan">جذب قرضی</option></select></label>
          <label>{marketOfferType === "loan" ? "مبلغ پیشنهادی قرض" : marketOfferType === "swap" ? "مابه‌التفاوت (اختیاری)" : "مبلغ پیشنهادی"}<input type="number" min={marketOfferType === "transfer" ? 1 : 0} value={marketOfferAmount} onChange={(event) => setMarketOfferAmount(event.target.value)} /></label>
          {marketOfferType === "swap" && <label>بازیکن پیشنهادی از باشگاه شما<select value={marketSwapPlayerId} onChange={(event) => setMarketSwapPlayerId(event.target.value)}><option value="">انتخاب بازیکن</option>{players.filter((player) => player.contract_type !== "appearance").map((player) => <option key={player.id} value={player.id}>{player.full_name} · {player.position} · {player.overall}</option>)}</select></label>}
          {marketOfferType === "loan" && <label>مدت قرض<select value={marketLoanDays} onChange={(event) => setMarketLoanDays(Number(event.target.value))}><option value={7}>۷ روز</option><option value={14}>۱۴ روز</option><option value={30}>۳۰ روز</option></select></label>}
          <button type="button" disabled={marketBusy || selectedMarketListing.seller.id === clubId} onClick={() => void buyListing(selectedMarketListing.id)}>{marketOfferType === "swap" ? "ارسال پیشنهاد معاوضه" : marketOfferType === "loan" ? "درخواست جذب قرضی" : "ارسال پیشنهاد خرید"}</button>
        </section></div>}
        {session && !clubId && <p className="muted">ورود انجام شده؛ ثبت باشگاه در حال تکمیل است.</p>}
        <footer>اطلاعات ورود فقط در سرور اعتبارسنجی می‌شود.</footer>
      </section>
      <style jsx>{`
        :global(*) { box-sizing: border-box; }
        :global(body) { margin: 0; background: #0b1220; color: #edf2f7; font-family: Tahoma, Arial, sans-serif; }
        .page { height: 100dvh; min-height: 0; display: flex; justify-content: center; overflow: hidden; padding: 8px 8px calc(76px + env(safe-area-inset-bottom)); background: radial-gradient(ellipse at 50% 0%, #173b6d 0%, #0b1220 52%); }
        .panel { width: min(100%, 560px); height: 100%; min-height: 0; border: 1px solid #263d5c; border-radius: 24px; background: linear-gradient(180deg, #12243b 0%, #101a2a 100%); padding: 12px; box-shadow: 0 24px 70px #0005; overflow: hidden; display:flex; flex-direction:column; } .panel > header { padding:4px 8px 8px; margin-bottom:8px; } .panel > header h1 { font-size:24px; } .panel > header .subtitle { display:none; } [hidden] { display:none !important; }
        header { margin-bottom: 16px; padding: 12px 10px 16px; border-bottom: 1px solid #2b4261; }
        .game-dashboard { margin: 12px 0 24px; }
        .panel > .success { flex:1; min-height:0; overflow:hidden; display:flex; flex-direction:column; }
        .panel > .success > p { display:none; }
        .panel > .success > h2 { display:none; }
        .panel > .success > .game-dashboard { flex:1; min-height:0; overflow:hidden; margin:4px 0 0; }
        .panel > .success > .game-bottom-nav { flex-shrink:0; }
        .compact-list { gap:6px; }
        .compact-player { min-height:62px; padding:8px 10px; gap:8px; }
        .player-summary { min-width:0; display:grid; gap:5px; }
        .player-summary strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .player-stats { display:flex; flex-wrap:wrap; gap:8px; color:#b9cce3; font-size:11px; }
        .player-actions { display:flex; align-items:center; gap:6px; flex-shrink:0; }
        .lineup-check { display:flex; align-items:center; gap:4px; font-size:10px; }
        .lineup-check input { width:16px; height:16px; }
        .secondary-button { background:#284767; border:1px solid #52749b; padding:8px 10px; font-size:11px; white-space:nowrap; }
        .list-toggle { width:100%; }
        .modal-backdrop { position:fixed; z-index:50; inset:0; display:grid; place-items:center; padding:18px; background:#020814c9; backdrop-filter:blur(8px); animation:tab-enter .18s ease-out both; }
        .detail-modal { position:relative; width:min(100%,420px); max-height:min(82dvh,680px); overflow:auto; padding:22px; border:1px solid #4a6e96; border-radius:22px; background:linear-gradient(160deg,#193554,#0e1a2b); box-shadow:0 25px 80px #000b; }
        .detail-modal h2 { margin:0 32px 18px 0; font-size:20px; }
        .modal-close { position:absolute; top:10px; left:10px; width:34px; height:34px; margin:0; padding:0; border-radius:50%; background:#ffffff18; font-size:24px; }
        .detail-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
        .detail-grid span { display:grid; gap:5px; padding:12px; border-radius:12px; background:#0b1728; color:#9fc4ec; font-size:12px; }
        .detail-grid strong { color:#fff; font-size:17px; }
        .contract-form { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
        .contract-form button { grid-column:1/-1; }
        .game-dashboard { display:flex; flex-direction:column; }
        .panel > .success > section:not([hidden]):not(.game-dashboard) { flex:1; min-height:0; overflow-y:hidden; overscroll-behavior:contain; scrollbar-width:none; padding:8px 2px 18px; }
        .panel > .success > section:not([hidden]):not(.game-dashboard)::-webkit-scrollbar { display:none; }
        .panel > .success > section:not([hidden]) > h2 { position:sticky; top:-8px; z-index:2; padding:10px 4px; margin:0 0 8px; background:#12243b; }
        .panel > .success > section:not([hidden]) .training-plan { padding:10px; margin:10px 0; }
        .panel > .success > section:not([hidden]) .prospects { gap:6px; }
        .panel > .success > section:not([hidden]) .prospect { padding:9px; }
        .panel > .success > section:not([hidden]) > .muted { font-size:12px; margin:4px 0 10px; }
        .panel > .success > section:not([hidden]) .recruit-form { gap:8px; margin-top:10px; padding-top:10px; }
        .panel > .success > section:not([hidden]) .recruit-form label { font-size:12px; }
        .panel > .success > section:not([hidden]) .recruit-form input,
        .panel > .success > section:not([hidden]) .recruit-form select { padding:9px; }
        .panel > .success > section:not([hidden]) .recruit-form button { padding:10px; }
        .panel > .success > .game-dashboard .stadium-hero { min-height:104px; margin:8px 0 12px; padding:12px; }
        .panel > .success > .game-dashboard .game-tile { min-height:64px; padding:9px; }
        .panel > .success > .game-dashboard .tile-icon { width:38px; height:38px; font-size:23px; }
        @media (max-height:700px) {
          .panel > .success > .game-dashboard .stadium-hero { min-height:82px; }
          .panel > .success > .game-dashboard .game-tile { min-height:54px; }
          .panel > .success > .game-dashboard .club-topline { padding:9px; }
          .panel > .success > .game-dashboard .club-topline h2 { font-size:16px; }
          .panel > .success > .game-dashboard .stadium-lights { font-size:38px; }
        }
        .club-topline { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:14px; border:1px solid #36577e; border-radius:18px; background:linear-gradient(120deg,#173b6d,#17243c); }
        .club-topline h2 { margin:6px 0 2px; font-size:20px; }
        .club-topline p { margin:0; color:#b9cbe0; font-size:12px; }
        .club-level { color:#ffcf5b; font-size:11px; font-weight:bold; }
        .wallet { display:grid; gap:4px; text-align:center; padding:10px; border-radius:12px; background:#0b1728; color:#ffe08a; font-weight:bold; white-space:nowrap; }
        .wallet small { color:#9fb2c8; font-size:10px; font-weight:normal; }
        .stadium-hero { position:relative; display:flex; align-items:center; gap:14px; min-height:128px; margin:12px 0 20px; padding:18px; overflow:hidden; text-decoration:none; color:#fff; border:1px solid #4d9cf4; border-radius:20px; background:radial-gradient(ellipse at 78% 18%,#63c8ff88,transparent 35%),linear-gradient(115deg,#103b78,#087e9a 55%,#10375d); box-shadow:inset 0 1px 0 #ffffff40,0 12px 25px #0003; }
        .stadium-lights { font-size:54px; filter:drop-shadow(0 0 16px #73caff); }
        .stadium-copy { display:grid; gap:5px; }
        .stadium-copy span,.stadium-copy small { color:#c5e7ff; font-size:11px; }
        .stadium-copy strong { font-size:19px; }
        .hero-arrow { margin-inline-start:auto; font-size:32px; }
        .dashboard-heading { display:flex; align-items:baseline; justify-content:space-between; margin:0 2px 10px; }
        .dashboard-heading h3 { margin:0; font-size:16px; }
        .dashboard-heading span { color:#8fa9c6; font-size:11px; }
        .game-tile-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
        .game-tile { min-height:76px; display:grid; grid-template-columns:48px 1fr; grid-template-rows:auto auto; align-content:center; align-items:center; column-gap:10px; padding:14px; border:1px solid #ffffff26; border-radius:17px; color:#fff; text-decoration:none; box-shadow:inset 0 1px 0 #ffffff24,0 7px 16px #0002; transition:transform .15s ease,border-color .15s ease; }
        .game-tile:active { transform:scale(.98); }
        .tile-icon { grid-row:span 2; display:grid; place-items:center; width:46px; height:46px; border-radius:14px; background:#06172a55; font-size:27px; }
        .game-tile strong { align-self:end; font-size:14px; }
        .game-tile small { align-self:start; margin-top:4px; color:#e2edfa; font-size:10px; line-height:1.6; }
        .tile-club { background:linear-gradient(135deg,#0759b9,#143b72); }
        .tile-stadium { background:linear-gradient(135deg,#087d50,#124d42); }
        .tile-market { background:linear-gradient(135deg,#7134b7,#38256f); }
        .tile-missions { background:linear-gradient(135deg,#c17a0b,#75421b); }
        .tile-competition { background:linear-gradient(135deg,#247c38,#15502f); }
        .tile-shop { background:linear-gradient(135deg,#ad267f,#60235f); }
        .tile-academy { background:linear-gradient(135deg,#087f9c,#164c82); }
        .tile-community { background:linear-gradient(135deg,#355a9c,#273d6e); }
        .market-filter { display:flex; align-items:center; gap:8px; margin:6px 0; color:#b9cce3; font-size:12px; }
        .market-filter select { max-width:190px; margin-inline-start:auto; padding:7px; font-size:12px; }
        .mission-copy { min-width:0; flex:1; }
        .mission-copy p { margin:5px 0; font-size:12px; color:#b9cce3; }
        .mission-meter { height:7px; margin:8px 0 5px; overflow:hidden; border-radius:99px; background:#091525; border:1px solid #3b5573; }
        .mission-meter span { display:block; height:100%; border-radius:99px; background:linear-gradient(90deg,#16c79a,#7ce7c5); transition:width .35s ease; }
        .section-subnav { display:flex; gap:6px; margin:4px 0 8px; padding:5px; border:1px solid #38516e; border-radius:14px; background:#0b1728; flex-shrink:0; }
        .section-subnav[hidden] { display:none; }
        .section-subnav button { flex:1; margin:0; padding:8px 5px; border:0; border-radius:10px; background:transparent; color:#b9cce3; font-size:11px; }
        .section-subnav button.active { background:#1c456b; color:#fff; box-shadow:inset 0 0 0 1px #6a9bd0; }
        .game-bottom-nav { position:fixed; z-index:20; bottom: max(8px, env(safe-area-inset-bottom)); left:50%; transform:translateX(-50%); width:min(calc(100% - 20px),540px); display:grid; grid-template-columns:repeat(6,1fr); gap:2px; padding:8px 6px; border:1px solid #4a6283; border-radius:20px; background:#0b1728f2; box-shadow:0 10px 35px #0009; backdrop-filter:blur(14px); }
        .game-bottom-nav button { display:grid; justify-items:center; gap:3px; margin:0; padding:6px 2px; border:0; border-radius:12px; background:transparent; color:#b9cce3; font-size:10px; font-weight:600; } .game-bottom-nav button span { font-size:20px; line-height:1.2; } .game-bottom-nav button.active { color:#20e5b0; background:#12a98222; text-shadow:0 0 14px #20e5b080; }
        .game-bottom-nav a span { font-size:20px; line-height:1.2; }
        @keyframes tab-enter { from { opacity:0; transform:translateY(8px) scale(.99); } to { opacity:1; transform:translateY(0) scale(1); } } .academy:not([hidden]),.training-plan:not([hidden]),.game-dashboard:not([hidden]) { animation:tab-enter .22s ease-out both; } .prospects { gap:7px; } .prospect { padding:10px; border-radius:13px; background:#172a42; border:1px solid #314b69; } @media (prefers-reduced-motion: reduce) { *,*::before,*::after { animation-duration:.01ms !important; transition-duration:.01ms !important; } } @media (min-width:700px) { .page { padding-top:8px; } .panel { padding:24px; } .game-tile-grid { gap:14px; } .game-tile { min-height:125px; } }
        header .eyebrow { letter-spacing:.02em; }
        h1 { font-size:30px; margin:0; }
        .eyebrow { color: #82b7ff; font-size: 13px; margin: 0 0 8px; }
        h1 { font-size: 36px; margin: 0; }
        .subtitle, .muted, footer { color: #a6b5c9; line-height: 1.8; }
        form { display: grid; gap: 16px; }
        label { display: grid; gap: 8px; font-size: 14px; }
        label span { color: #9aabc0; font-weight: normal; }
        input { width: 100%; background: #0b1422; border: 1px solid #34465f; border-radius: 12px; padding: 13px 14px; color: #fff; font: inherit; }
        select { width: 100%; background: #0b1422; border: 1px solid #34465f; border-radius: 12px; padding: 10px; color: #fff; font: inherit; }
        input:focus { outline: 2px solid #478ce6; border-color: transparent; }
        button { margin-top: 6px; padding: 14px; border: 0; border-radius: 12px; background: #3478db; color: white; font: inherit; font-weight: bold; cursor: pointer; }
        button:disabled { opacity: .6; cursor: wait; }
        .notice { background: #253247; border-radius: 10px; padding: 12px; line-height: 1.7; }
        .academy { margin-top: 20px; padding-top: 16px; border-top: 1px solid #28634f; }
        .academy h2 { margin: 0 0 8px; }
        .prospects { display: grid; gap: 10px; }
        .recruit-form { display: grid; gap: 10px; margin-top: 16px; padding-top: 16px; border-top: 1px solid #34465f; }
        .recruit-form h3 { margin: 0; }
        .recruit-form label { display: grid; gap: 6px; font-size: 13px; }
        .recruit-form input { padding: 10px; }
        .prospect { display: flex; gap: 12px; align-items: center; justify-content: space-between; padding: 12px; border: 1px solid #34465f; border-radius: 12px; background: #101a29; }
        .prospect p { margin: 6px 0; font-size: 13px; }
        .prospect small { color: #a6b5c9; }
        .prospect button { margin: 0; padding: 10px; font-size: 12px; flex-shrink: 0; }
        .academy { margin-top: 20px; padding-top: 16px; border-top: 1px solid #28634f; }
        .academy h2 { margin: 0 0 8px; }
        .prospects { display: grid; gap: 10px; }
        .prospect { display: flex; gap: 12px; align-items: center; justify-content: space-between; padding: 12px; border: 1px solid #34465f; border-radius: 12px; background: #101a29; }
        .prospect p { margin: 6px 0; font-size: 13px; }
        .prospect small { color: #a6b5c9; }
        .prospect button { margin: 0; padding: 10px; font-size: 12px; flex-shrink: 0; }
        .success { background: #163b32; border: 1px solid #28634f; border-radius: 14px; padding: 16px; overflow-wrap: anywhere; }
        code { font-size: 12px; }
        footer { border-top: 1px solid #263449; margin-top: 24px; padding-top: 16px; font-size: 12px; }

        /* Yazdah v2 visual system: compact, responsive, fixed-shell navigation. */
        :global(html), :global(body) { width:100%; height:100%; overflow:hidden; }
        :global(body) { background:#07111d; color:#f3f7fb; }
        .page { height:100dvh; min-height:0; padding: max(7px,env(safe-area-inset-top)) 7px calc(7px + env(safe-area-inset-bottom)); background:radial-gradient(ellipse at 50% -15%,#1d5870 0%,#102b3c 34%,#07111d 75%); }
        .panel { width:min(100%,620px); height:100%; padding:10px; border:1px solid #31546a; border-radius:22px; background:linear-gradient(155deg,#102b3c 0%,#0b1c2a 52%,#0a1724 100%); box-shadow:0 18px 55px #0008; }
        .panel > header { display:flex; align-items:center; gap:10px; padding:5px 7px 9px; margin:0 0 7px; border-bottom:1px solid #29485b; }
        .panel > header .eyebrow { order:2; margin:0; color:#79e0b2; font-size:10px; }
        .panel > header h1 { order:1; font-size:21px; line-height:1; letter-spacing:-1px; color:#f8fbff; }
        .panel > header .subtitle { display:none; }
        .panel > .success { flex:1; min-height:0; padding:0; border:0; border-radius:0; background:transparent; }
        .panel > .success > p, .panel > .success > h2 { display:none; }
        .panel > .success > .game-dashboard { margin:0; padding:0 1px 5px; gap:9px; }
        .club-topline { min-height:66px; padding:10px 12px; border:1px solid #3a7180; border-radius:16px; background:linear-gradient(110deg,#124d56,#173b58 62%,#263d63); box-shadow:inset 0 1px #ffffff18; }
        .club-topline h2 { margin:3px 0 1px; font-size:17px; }
        .club-topline p { font-size:10px; }
        .club-level { color:#8ce5b5; font-size:10px; }
        .wallet { padding:7px 9px; border:1px solid #476276; background:#0a1a29; font-size:12px; }
        .wallet small { font-size:9px; }
        .stadium-hero { min-height:76px; margin:0; padding:10px 13px; border-color:#397e8a; border-radius:15px; background:radial-gradient(ellipse at 75% 15%,#5ed8bd55,transparent 36%),linear-gradient(110deg,#126b69,#145078 60%,#203f68); }
        .stadium-lights { font-size:34px; }
        .stadium-copy { gap:2px; }
        .stadium-copy span,.stadium-copy small { font-size:9px; }
        .stadium-copy strong { font-size:14px; }
        .hero-arrow { font-size:24px; }
        .dashboard-heading { margin:0 2px 2px; }
        .dashboard-heading h3 { font-size:13px; }
        .dashboard-heading span { font-size:9px; }
        .game-tile-grid { flex:1; min-height:0; grid-template-columns:repeat(2,minmax(0,1fr)); grid-template-rows:repeat(4,minmax(0,1fr)); gap:7px; }
        .game-tile { min-height:0; grid-template-columns:38px minmax(0,1fr); column-gap:8px; align-content:center; padding:8px 10px; border-radius:14px; }
        .tile-icon { width:34px; height:34px; border-radius:11px; font-size:20px; }
        .game-tile strong { font-size:12px; }
        .game-tile small { margin-top:2px; font-size:9px; line-height:1.35; }
        .game-bottom-nav { bottom:max(5px,env(safe-area-inset-bottom)); width:min(calc(100% - 14px),600px); gap:1px; padding:5px 4px; border-color:#3a5a70; border-radius:16px; background:#081725f5; }
        .game-bottom-nav button { gap:1px; padding:4px 1px; font-size:9px; }
        .game-bottom-nav button span { font-size:17px; }
        .panel > .success > section:not([hidden]):not(.game-dashboard) { flex:1 1 auto; min-height:0; overflow-x:hidden; overflow-y:auto; overscroll-behavior:contain; scrollbar-width:none; padding:5px 2px 8px; }
        .panel > .success > section:not([hidden]):not(.game-dashboard)::-webkit-scrollbar { display:none; }
        .panel > .success > section:not([hidden]) > h2 { position:sticky; top:-5px; padding:7px 5px; margin:0 0 6px; border-bottom:1px solid #2b4d60; background:#102b3c; font-size:16px; }
        .section-subnav { gap:4px; margin:2px 0 6px; padding:4px; border-color:#31566b; background:#081a28; }
        .section-subnav button { padding:7px 3px; font-size:10px; }
        .prospects { gap:5px; }
        .prospect { padding:8px; border-color:#2b4c60; border-radius:12px; background:linear-gradient(110deg,#132e40,#102538); }
        .prospect p { margin:3px 0; font-size:11px; }
        .prospect small { font-size:10px; }
        .compact-player { min-height:48px; padding:6px 8px; }
        .player-summary { gap:3px; }
        .player-summary strong { font-size:11px; }
        .player-stats { gap:5px; font-size:9px; }
        .player-actions { gap:4px; flex-wrap:wrap; }
        .player-actions button,.prospect button,.secondary-button { padding:7px 8px; font-size:10px; }
        .academy { margin:0; padding:0; border:0; }
        .academy-locked { display:grid; gap:7px; padding:12px; }
        .academy-locked > strong { font-size:13px; }
        .academy-locked > p { margin:0; line-height:1.6; }
        .academy-locked .player-stats { display:grid; gap:5px; }
        .academy-activate-button { width:100%; margin:0; padding:11px; border:1px solid #69d7a4; border-radius:11px; background:linear-gradient(110deg,#0b986d,#087e78); color:#fff; font-size:12px; }
        .academy-activate-button:disabled { border-color:#456173; background:#294354; color:#c0d0da; opacity:1; }
        .academy-requirements { display:block; line-height:1.7; color:#b8d5df !important; }
        .academy-topline { min-height:58px; }
        .panel > .success > section:not([hidden]) .recruit-form { gap:7px; margin-top:8px; padding-top:8px; }
        .panel > .success > section:not([hidden]) .recruit-form label { gap:4px; font-size:11px; }
        .panel > .success > section:not([hidden]) .recruit-form input,
        .panel > .success > section:not([hidden]) .recruit-form select { padding:8px; font-size:12px; }
        .panel > .success > section:not([hidden]) .recruit-form button { padding:9px; }
        .training-plan { padding:9px; margin:6px 0; border:1px solid #2e5368; border-radius:13px; background:#10283a; }
        .training-plan h3 { margin:0 0 6px; font-size:13px; }
        .training-plan label { gap:4px; font-size:11px; }
        .training-plan select { padding:8px; font-size:12px; }
        .training-plan button { padding:9px; font-size:11px; }
        .notice { margin:6px 0; padding:8px 10px; font-size:11px; }
        .detail-modal { border-color:#4b8190; background:linear-gradient(155deg,#153b4a,#0b1d2b); }
        .league-workspace { display:flex; flex-direction:column; gap:5px; min-height:0; overflow:hidden !important; }
        .league-workspace > .league-tier-banner,.league-workspace > .league-subnav { flex-shrink:0; }
        .league-workspace .league-status-card,.league-workspace .league-table,.league-workspace .league-schedule,.league-workspace .league-quick-table { min-height:0; overflow:hidden; }
        .league-workspace .league-table,.league-workspace .league-schedule,.league-workspace .league-quick-table { gap:4px; padding:7px; }
        .league-workspace .league-table-row { min-height:29px; padding:3px 6px; }
        .league-workspace .league-fixture { min-height:37px; padding:5px 7px; }
        .league-workspace .league-promotion-note { flex-shrink:0; margin:2px; }

        .league-tier-banner { display:flex; align-items:center; justify-content:space-between; min-height:64px; padding:9px 12px; margin:0 0 6px; border:1px solid #3d7586; border-radius:15px; background:linear-gradient(115deg,#124e59,#183e5c 65%,#253c63); }
        .league-tier-banner > div { display:grid; gap:2px; }
        .league-tier-banner strong { font-size:17px; color:#f4fffb; }
        .league-tier-banner small { color:#b9d5df; font-size:9px; }
        .league-emblem { display:grid; place-items:center; width:42px; height:42px; border-radius:13px; background:#ffffff15; font-size:25px; }
        .league-subnav { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:3px; margin:0 0 7px; }
        .league-subnav button { min-width:0; padding:7px 2px; white-space:nowrap; font-size:9px; }
        .league-status-card { display:grid; gap:8px; padding:11px; }
        .league-status-card > strong { font-size:13px; }
        .league-status-card > p { margin:0; line-height:1.55; }
        .league-status-card > small { line-height:1.55; color:#b7d1dc; }
        .league-status-card > button { width:100%; padding:10px; }
        .league-progress { height:7px; overflow:hidden; border-radius:10px; background:#071725; }
        .league-progress span { display:block; height:100%; border-radius:inherit; background:linear-gradient(90deg,#27c58c,#7be1b0); }
        .next-fixture { display:grid; gap:4px; padding:8px; border:1px solid #3a6476; border-radius:10px; background:#0b1e2b; }
        .next-fixture b { color:#8ce5b5; font-size:10px; }
        .next-fixture strong { font-size:12px; }
        .next-fixture small { font-size:9px; }
        .league-quick-table,.league-table,.league-schedule { display:grid; gap:5px; padding:9px; border:1px solid #2d5064; border-radius:13px; background:#0c2030; }
        .league-quick-table > strong,.league-table h3,.league-schedule h3 { margin:0 0 3px; font-size:12px; }
        .league-table-row { display:grid; grid-template-columns:24px minmax(0,1fr) auto; align-items:center; gap:6px; min-height:34px; padding:5px 7px; border:1px solid #28485a; border-radius:8px; background:#112b3d; font-size:10px; }
        .league-table-row > b { color:#8de0b4; text-align:center; }
        .league-table-row > span { display:grid; gap:2px; min-width:0; overflow:hidden; text-overflow:ellipsis; }
        .league-table-row > span small { color:#a9c2ce; font-size:8px; }
        .league-table-row > strong { color:#f4d98b; white-space:nowrap; }
        .league-table-row.mine { border-color:#4b9a83; background:#123b3b; }
        .league-table-head { display:grid; grid-template-columns:24px minmax(0,1fr) 32px 38px 44px; gap:5px; padding:4px 7px; color:#9bb7c6; font-size:8px; }
        .league-table-head > :last-child { text-align:center; }
        .league-table .league-table-row { grid-template-columns:24px minmax(0,1fr) 32px 38px 44px; }
        .league-table .league-table-row > small,.league-table .league-table-row > strong { text-align:center; }
        .league-round-switch { display:grid; grid-template-columns:1fr auto 1fr; align-items:center; gap:5px; }
        .league-round-switch button { padding:7px 4px; font-size:9px; }
        .league-round-switch button:last-child { justify-self:end; }
        .league-round-switch strong { font-size:10px; }
        .league-fixture { display:grid; grid-template-columns:1fr auto 1fr; align-items:center; gap:5px; min-height:43px; padding:7px; }
        .league-fixture > small { grid-column:1/-1; color:#9bb7c6; font-size:8px; }
        .league-fixture > strong { font-size:10px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .league-fixture > strong:last-child { text-align:left; }
        .league-fixture > b { color:#f5d88b; font-size:12px; }
        .league-promotion-note { margin:5px 2px; font-size:9px; line-height:1.5; }
        .league-other-matches { display:grid; gap:5px; margin-top:7px; }
        .league-other-matches h3 { margin:0; font-size:11px; }
        @media (max-width:360px) {
          .league-subnav button { font-size:8px; padding:6px 1px; }
          .league-tier-banner { min-height:56px; padding:7px 9px; }
          .league-table-row { min-height:31px; padding:4px 5px; }
        }
        @media (max-height:700px) {
          .panel > header { padding:3px 6px 6px; margin-bottom:5px; }
          .panel > .success > .game-dashboard { gap:6px; }
          .club-topline { min-height:56px; padding:7px 9px; }
          .stadium-hero { min-height:62px; }
          .stadium-lights { font-size:28px; }
          .game-tile { padding:6px 8px; }
          .tile-icon { width:30px; height:30px; font-size:18px; }
          .game-bottom-nav { padding:4px; }
        }
        @media (max-width:360px) {
          .panel { padding:7px; border-radius:17px; }
          .game-tile { grid-template-columns:30px minmax(0,1fr); column-gap:6px; padding:6px; }
          .tile-icon { width:28px; height:28px; font-size:17px; }
          .game-tile strong { font-size:11px; }
          .game-tile small { font-size:8px; }
          .game-bottom-nav button { font-size:8px; }
        }

        /* YAZDAH GAME WORLD — immersive football game skin */
        :global(body) {
          background:#06130f;
          color:#f6f7ee;
          font-family:"Vazirmatn","Tahoma",sans-serif;
          background-image:radial-gradient(ellipse at 50% -18%,#347b57 0%,#102d23 36%,#06130f 78%);
        }
        .page {
          position:relative; isolation:isolate;
          background:
            linear-gradient(180deg,rgba(4,17,13,.26),rgba(4,15,12,.88)),
            url("https://images.unsplash.com/photo-1522778119026-d647f0596c20?auto=format&fit=crop&w=1400&q=85") center 35%/cover,
            radial-gradient(ellipse at 50% 0%,#347b57 0%,#102d23 48%,#06130f 100%);
          padding:10px 9px calc(82px + env(safe-area-inset-bottom));
        }
        .page:before,.page:after {
          content:"";position:fixed;inset:0;pointer-events:none;z-index:-1;
        }
        .page:before {
          background:repeating-linear-gradient(0deg,transparent 0 42px,rgba(255,255,255,.018) 43px 44px);
          mask-image:linear-gradient(transparent,#000 22%,#000 85%,transparent);
        }
        .page:after {
          background:radial-gradient(ellipse at 50% 8%,rgba(168,255,196,.13),transparent 42%);
          animation:stadiumGlow 7s ease-in-out infinite alternate;
        }
        .panel {
          position:relative;width:min(100%,650px);border:1px solid rgba(179,235,194,.28);
          border-radius:27px;padding:12px;
          background:linear-gradient(155deg,rgba(12,37,29,.94),rgba(5,19,17,.97) 62%,rgba(8,27,23,.96));
          box-shadow:0 28px 80px #000b,inset 0 1px rgba(255,255,255,.12),0 0 35px rgba(57,191,119,.08);
          backdrop-filter:blur(16px);
        }
        .panel:before {
          content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;
          background:linear-gradient(135deg,rgba(255,255,255,.08),transparent 22%,transparent 72%,rgba(214,175,79,.07));
        }
        .panel>header {
          position:relative;display:flex;align-items:center;justify-content:space-between;gap:12px;
          padding:7px 10px 12px;margin:0 0 9px;border-bottom:1px solid rgba(188,226,194,.18);
        }
        .panel>header h1 {
          order:1;margin:0;color:#ffe7a0;font-family:"Lalezar","Vazirmatn",Tahoma,sans-serif;
          font-size:34px;line-height:1;text-shadow:0 3px 0 #805b22,0 6px 18px #f4c35b55;letter-spacing:0;
        }
        .panel>header .eyebrow {
          order:2;margin:0;color:#a8e7bd;font-size:10px;font-weight:800;letter-spacing:.3px;
          padding:7px 10px;border:1px solid #6f9e7555;border-radius:999px;background:#b8efc012;
        }
        .panel>header .subtitle{display:none}
        .club-topline {
          position:relative;overflow:hidden;min-height:74px;padding:12px 14px;
          border:1px solid #c5a75b88;border-radius:18px;
          background:linear-gradient(112deg,#183f31 0%,#14543c 45%,#193c35 100%);
          box-shadow:0 9px 22px #0005,inset 0 1px #ffffff25,inset 0 -12px 25px #061b16aa;
        }
        .club-topline:after {
          content:"";position:absolute;inset:-55% -20%;pointer-events:none;
          background:linear-gradient(105deg,transparent 38%,#ffffff12 48%,transparent 58%);
          transform:translateX(-70%);animation:metalSweep 8s ease-in-out infinite;
        }
        .club-topline h2{font-family:"Lalezar","Vazirmatn",sans-serif;font-size:23px;line-height:1.1;color:#fff4d1;text-shadow:0 2px 8px #0008}
        .club-topline p{font-size:10px;color:#c5e5ce}
        .club-level{color:#ffe49a;font-weight:900}
        .wallet {
          border:1px solid #e6c46c88;border-radius:13px;background:linear-gradient(145deg,#59441d,#302712);
          color:#ffe7a2;box-shadow:inset 0 1px #ffffff25,0 5px 13px #0005;
        }
        .wallet span{font-weight:900}
        .stadium-hero {
          position:relative;isolation:isolate;overflow:hidden;min-height:142px;margin:2px 0 4px;padding:17px;
          border:1px solid #c6d9a577;border-radius:20px;
          background:
            linear-gradient(90deg,rgba(3,19,16,.9),rgba(7,39,28,.55) 58%,rgba(4,20,16,.15)),
            url("https://images.unsplash.com/photo-1508098682722-e99c643e7f0b?auto=format&fit=crop&w=1200&q=85") center 48%/cover,
            linear-gradient(120deg,#176747,#0c3025);
          box-shadow:0 12px 26px #0007,inset 0 1px #ffffff33;
          transform:perspective(900px) rotateX(1deg);
        }
        .stadium-hero:before {
          content:"";position:absolute;inset:0;z-index:-1;
          background:linear-gradient(180deg,rgba(255,255,255,.12),transparent 34%,rgba(0,0,0,.35));
        }
        .stadium-hero:after {
          content:"";position:absolute;top:-30%;left:10%;width:35%;height:160%;
          background:linear-gradient(90deg,transparent,#e9ffd522,transparent);transform:rotate(22deg);
          animation:stadiumBeam 6s ease-in-out infinite alternate;pointer-events:none;
        }
        .stadium-lights{font-size:48px;filter:drop-shadow(0 5px 9px #0009);animation:floatIcon 4s ease-in-out infinite}
        .stadium-copy strong{font-family:"Lalezar","Vazirmatn",sans-serif;font-size:23px;color:#fff1c7;text-shadow:0 2px 10px #000}
        .stadium-copy span{color:#c5f0d1;font-weight:800}
        .stadium-copy small{color:#e1eadb}
        .hero-arrow{font-size:32px;color:#ffe39a;text-shadow:0 2px 9px #000}
        .dashboard-heading{margin:4px 3px 3px}
        .dashboard-heading h3{font-family:"Lalezar","Vazirmatn",sans-serif;font-size:19px;color:#f6e5b3}
        .dashboard-heading span{color:#a7cbb2}
        .game-tile-grid{gap:9px}
        .game-tile {
          position:relative;isolation:isolate;overflow:hidden;min-height:88px;padding:11px;
          border:1px solid rgba(194,225,184,.24);border-radius:17px;
          background:linear-gradient(145deg,#1c4637 0%,#102d25 65%,#0b201b 100%);
          box-shadow:0 8px 17px #0006,inset 0 1px #ffffff1b,inset 0 -10px 18px #0003;
          transform:translateZ(0);transition:transform .22s ease,border-color .22s ease,filter .22s ease;
        }
        .game-tile:before {
          content:"";position:absolute;inset:0;z-index:-1;opacity:.5;
          background:radial-gradient(circle at 100% 0%,rgba(211,185,104,.2),transparent 52%);
        }
        .game-tile:after {
          content:"";position:absolute;right:-30px;bottom:-48px;width:110px;height:110px;border:1px solid #d6bd6b25;
          border-radius:50%;box-shadow:0 0 0 9px #d6bd6b0a,0 0 0 19px #d6bd6b08;z-index:-1;
        }
        .game-tile:active{transform:translateY(2px) scale(.985);filter:brightness(1.18)}
        .game-tile strong{font-family:"Lalezar","Vazirmatn",sans-serif;font-size:17px;color:#fff0c8;line-height:1.15}
        .game-tile small{font-size:9px;color:#b8d5c1}
        .tile-icon {
          width:43px;height:43px;border:1px solid #e7d28a55;border-radius:14px;
          background:linear-gradient(145deg,#d0ad5d,#705323 70%,#3e3019);
          box-shadow:0 6px 12px #0006,inset 0 1px #ffffff77,inset 0 -5px 8px #3b2b13aa;
          filter:drop-shadow(0 3px 4px #0007);font-size:24px;
        }
        .tile-stadium .tile-icon,.tile-competition .tile-icon{background:linear-gradient(145deg,#5fbf8a,#176747 72%,#0d3829)}
        .tile-market .tile-icon{background:linear-gradient(145deg,#77b7c8,#28687a 72%,#143a49)}
        .tile-missions .tile-icon{background:linear-gradient(145deg,#d9a65c,#865020 72%,#4b2b14)}
        .tile-community .tile-icon{background:linear-gradient(145deg,#a58bd0,#5c438a 72%,#30234d)}
        .game-bottom-nav {
          border:1px solid #b2d8ad55;border-radius:19px;
          background:linear-gradient(180deg,rgba(17,48,37,.97),rgba(5,20,16,.99));
          box-shadow:0 12px 30px #000a,inset 0 1px #ffffff18;
          backdrop-filter:blur(16px);
        }
        .game-bottom-nav button{color:#a8c8b1;font-weight:800;transition:color .2s,transform .2s}
        .game-bottom-nav button:active{transform:translateY(-2px)}
        .game-bottom-nav button[aria-current="page"],.game-bottom-nav button.active{color:#ffe39a;text-shadow:0 0 12px #e8c66c88}
        .game-bottom-nav button span{filter:drop-shadow(0 2px 4px #0008)}
        .panel > .success > section:not([hidden]) > h2 {
          background:linear-gradient(90deg,#123b2b,#0d2b21);color:#ffe6a1;
          border-bottom:1px solid #b79b5555;border-radius:12px;
          font-family:"Lalezar","Vazirmatn",sans-serif;font-size:21px;
          text-shadow:0 2px 8px #0007;
        }
        .section-subnav{border:1px solid #b4d2a533;background:#071b14;border-radius:13px}
        .section-subnav button,.league-subnav button {
          border:1px solid #b5d6a52b;border-radius:10px;background:linear-gradient(145deg,#1d4b37,#102b22);
          color:#d7e9d8;font-weight:800;
        }
        .section-subnav button:focus-visible,.league-subnav button:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid #f3d37e;outline-offset:2px}
        .prospect,.compact-player,.training-plan,.league-status-card,.league-quick-table,.league-table,.league-schedule,.detail-modal {
          border-color:#a9c98a38!important;
          background:linear-gradient(145deg,#173b2d,#0d261e)!important;
          box-shadow:0 7px 17px #0004,inset 0 1px #ffffff0d;
        }
        .prospect strong,.compact-player strong,.training-plan h3,.league-status-card>strong{color:#f5e6b9}
        button:not(.game-bottom-nav button) {
          transition:transform .18s ease,filter .18s ease,box-shadow .18s ease;
        }
        button:not(:disabled):active{transform:translateY(1px) scale(.985);filter:brightness(1.12)}
        input,select,textarea {
          border-color:#739b7955!important;border-radius:11px!important;
          background:#071b14!important;color:#f3f5e9!important;
        }
        .notice{border-radius:12px}
        .detail-modal{box-shadow:0 24px 70px #000b,inset 0 1px #ffffff20}
        @keyframes stadiumGlow{from{opacity:.55}to{opacity:1}}
        @keyframes stadiumBeam{from{transform:translateX(-25%) rotate(22deg);opacity:.2}to{transform:translateX(110%) rotate(22deg);opacity:.8}}
        @keyframes floatIcon{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}
        @keyframes metalSweep{0%,60%{transform:translateX(-90%)}100%{transform:translateX(110%)}}
        @media (prefers-reduced-motion:reduce){
          *,*:before,*:after{animation-duration:.01ms!important;animation-iteration-count:1!important;scroll-behavior:auto!important;transition-duration:.01ms!important}
        }
        @media (max-width:420px){
          .panel{border-radius:22px;padding:9px}
          .stadium-hero{min-height:126px;padding:13px}
          .game-tile{min-height:78px;padding:8px}
          .game-tile strong{font-size:15px}
          .tile-icon{width:37px;height:37px;font-size:21px}
        }

        .match-center-tabs {
          display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:7px;
          margin:3px 0 9px; padding:6px; border:1px solid #b4d2a533;
          border-radius:14px; background:#071b14;
        }
        .match-center-tabs button {
          min-width:0; min-height:42px; padding:8px 7px; border:1px solid #b5d6a52b;
          border-radius:10px; background:linear-gradient(145deg,#1d4b37,#102b22);
          color:#d7e9d8; font-size:12px; font-weight:900; line-height:1.35;
        }
        .match-center-tabs button.active {
          border-color:#d5b86d; background:linear-gradient(145deg,#725b2a,#3a321d);
          color:#fff0bd; box-shadow:inset 0 1px #ffffff30,0 4px 12px #0005;
        }
        .match-center-panel { display:grid; align-content:start; gap:8px; min-width:0; }
        .league-workspace { overflow-x:hidden; overflow-y:auto !important; }
        .league-workspace .league-status-card,
        .league-workspace .league-table,
        .league-workspace .league-schedule,
        .league-workspace .league-quick-table { overflow:visible !important; }
        .league-workspace .league-other-matches { overflow:visible; }
        .league-workspace .league-subnav { grid-template-columns:repeat(auto-fit,minmax(76px,1fr)); }
        @media (max-width:480px) {
          .match-center-tabs { grid-template-columns:repeat(2,minmax(0,1fr)); gap:5px; padding:5px; }
          .match-center-tabs button { min-height:39px; padding:7px 4px; font-size:10px; }
        }
      `}</style>
    </main>
  );
}
