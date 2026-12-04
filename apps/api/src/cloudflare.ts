import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { verifyTelegramInitData } from "./telegram-auth.js";
import { safeGroupDraftPools } from "./group-game-state.js";

type TelegramSectionBody = { telegramUserId?: number; section?: string };
type TelegramCreateBody = {
  telegramUserId?: number; firstName?: string; lastName?: string;
  username?: string; name?: string; slug?: string;
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8" },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function logSupabaseError(stage: string, error: unknown): void {
  const value = isRecord(error) ? error : {};
  console.error("[telegram-clubs] database operation failed", {
    stage,
    code: typeof value.code === "string" ? value.code : undefined,
    message: typeof value.message === "string" ? value.message : String(error),
    details: typeof value.details === "string" ? value.details : undefined,
    hint: typeof value.hint === "string" ? value.hint : undefined,
  });
}

function sameSecret(actual: string, expected: string): boolean {
  if (actual.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < actual.length; i++) mismatch |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return mismatch === 0;
}

async function handleTelegramSection(request: Request, supabase: any, internalSecret: string): Promise<Response> {
  const supplied = request.headers.get("x-bot-internal-secret");
  if (!supplied) return json({ error: "bot_auth_required" }, 401);
  if (!sameSecret(supplied, internalSecret)) return json({ error: "bot_auth_invalid" }, 401);

  let body: TelegramSectionBody;
  try {
    const parsed: unknown = await request.json();
    if (!isRecord(parsed)) return json({ error: "telegram_section_input_invalid" }, 400);
    body = parsed as TelegramSectionBody;
  } catch {
    return json({ error: "telegram_section_input_invalid" }, 400);
  }

  const allowedSections = ["overview", "squad", "matches", "finance", "missions", "staff", "academy", "tactics"];
  if (typeof body.telegramUserId !== "number" || !Number.isSafeInteger(body.telegramUserId) || typeof body.section !== "string" || !allowedSections.includes(body.section)) {
    return json({ error: "telegram_section_input_invalid" }, 400);
  }

  const { data: user, error: userError } = await supabase.from("game_users")
    .select("id").eq("telegram_user_id", body.telegramUserId).maybeSingle();
  if (userError) { logSupabaseError("start.user_lookup", userError); return json({ error: "telegram_user_lookup_failed" }, 500); }
  if (!user) return json({ error: "telegram_user_not_registered" }, 404);

  const { data: membership, error: membershipError } = await supabase.from("club_memberships")
    .select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
  if (membershipError) { logSupabaseError("start.owner_membership_lookup", membershipError); return json({ error: "club_lookup_failed" }, 500); }
  if (!membership) return json({ error: "club_not_found" }, 404);

  const section = body.section;
  const clubId = membership.club_id;
  if (section === "overview") {
    const [club, economy, players, matches] = await Promise.all([
      supabase.from("clubs").select("name,slug,level,reputation,city").eq("id", clubId).single(),
      supabase.from("club_economy").select("balance").eq("club_id", clubId).single(),
      supabase.from("players").select("id", { count: "exact", head: true }).eq("club_id", clubId),
      supabase.from("matches").select("id", { count: "exact", head: true }).or(`home_club_id.eq.${clubId},away_club_id.eq.${clubId}`),
    ]);
    const error = club.error ?? economy.error ?? players.error ?? matches.error;
    if (error || !club.data || !economy.data) { if (club.error) logSupabaseError("start.club_overview.club", club.error); if (economy.error) logSupabaseError("start.club_overview.economy", economy.error); if (players.error) logSupabaseError("start.club_overview.players", players.error); if (matches.error) logSupabaseError("start.club_overview.matches", matches.error); if (!error) console.error("[telegram-clubs] start overview returned missing required data", { clubFound: Boolean(club.data), economyFound: Boolean(economy.data) }); return json({ error: "club_overview_load_failed" }, 500); }
    return json({ section, club: club.data, balance: economy.data.balance, playerCount: players.count ?? 0, matchCount: matches.count ?? 0 });
  }
  if (section === "squad") {
    const [players, lineup] = await Promise.all([
      supabase.from("players").select("id,full_name,position,overall,fitness,morale,squad_slot:club_squad_slots(slot_no)").eq("club_id", clubId).order("overall", { ascending: false }).limit(30),
      supabase.from("club_tactics").select("formation").eq("club_id", clubId).maybeSingle(),
    ]);
    if (players.error || lineup.error) return json({ error: "squad_load_failed" }, 500);
    return json({ section, players: players.data ?? [], formation: lineup.data?.formation ?? null });
  }
  if (section === "matches") {
    const [matches, league] = await Promise.all([
      supabase.from("matches").select("id,competition_id,home_club_id,away_club_id,kickoff_at,status,home_score,away_score,competition:competitions(name)")
        .or(`home_club_id.eq.${clubId},away_club_id.eq.${clubId}`).order("kickoff_at", { ascending: false }).limit(8),
      supabase.rpc("get_pyramid_league_dashboard", { p_club_id: clubId }),
    ]);
    if (matches.error || league.error) return json({ error: "matches_load_failed" }, 500);
    return json({ section, clubId, matches: matches.data ?? [], league: league.data ?? null });
  }
  if (section === "finance") {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const [economy, ledger, recentLedger] = await Promise.all([
      supabase.from("club_economy").select("balance,updated_at").eq("club_id", clubId).single(),
      supabase.from("ledger_transactions").select("id,reason,created_at,entries:ledger_entries(amount,memo)", { count: "exact" })
        .eq("club_id", clubId).gte("created_at", since).order("created_at", { ascending: false }).limit(1000),
      supabase.from("ledger_transactions").select("id,reason,created_at,entries:ledger_entries(amount,memo)")
        .eq("club_id", clubId).order("created_at", { ascending: false }).limit(5),
    ]);
    if (economy.error || ledger.error || recentLedger.error) return json({ error: "club_finance_load_failed" }, 500);
    const periodTransactions = ledger.data ?? [];
    const totals = periodTransactions.reduce((sum: { income: number; expenses: number; net: number }, transaction: any) => {
      const amount = (transaction.entries ?? []).reduce((value: number, entry: any) => value + Number(entry.amount ?? 0), 0);
      if (amount > 0) sum.income += amount;
      else if (amount < 0) sum.expenses += Math.abs(amount);
      sum.net += amount;
      return sum;
    }, { income: 0, expenses: 0, net: 0 });
    const periodComplete = ledger.count !== null && ledger.count <= periodTransactions.length;
    return json({
      section,
      balance: economy.data.balance,
      updatedAt: economy.data.updated_at,
      periodDays: 30,
      periodTransactionCount: ledger.count ?? periodTransactions.length,
      periodTotals: periodComplete ? totals : null,
      transactions: recentLedger.data ?? [],
    });
  }
  if (section === "missions") {
    const { data, error } = await supabase.from("mission_definitions").select("id,title,description,target_count,reward_coins,progress:club_mission_progress(progress,claimed_at)")
      .eq("active", true).eq("progress.club_id", clubId).order("id").limit(20);
    if (error) return json({ error: "missions_load_failed" }, 500);
    return json({ section, missions: (data ?? []).map((mission: any) => ({
      id: mission.id, title: mission.title, targetCount: mission.target_count, reward: mission.reward_coins,
      progress: mission.progress?.[0]?.progress ?? 0, claimed: Boolean(mission.progress?.[0]?.claimed_at),
    })) });
  }
  if (section === "staff") {
    const { data, error } = await supabase.from("club_staff").select("full_name,staff_role,staff_tier,skill,weekly_wage,released_at")
      .eq("club_id", clubId).is("released_at", null).order("hired_at", { ascending: false }).limit(12);
    if (error) return json({ error: "staff_load_failed" }, 500);
    return json({ section, staff: data ?? [] });
  }
  if (section === "academy") {
    const { data, error } = await supabase.from("academy_players").select("full_name,position,potential,development,status")
      .eq("club_id", clubId).order("created_at", { ascending: false }).limit(12);
    if (error) return json({ error: "academy_load_failed" }, 500);
    return json({ section, prospects: data ?? [] });
  }
  const { data, error } = await supabase.from("club_tactics").select("formation,mentality,tempo,pressing").eq("club_id", clubId).maybeSingle();
  if (error) return json({ error: "tactics_load_failed" }, 500);
  return json({ section, tactics: data ?? null });


}

async function handleTelegramWebAppAuth(
  request: Request,
  supabase: any,
  botToken: string,
  sessionSecret: string,
  allowedOrigins: string[],
): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins.includes(origin)) return json({ error: "origin_not_allowed" }, 403);
  const headers = new Headers({ "content-type": "application/json; charset=utf-8", "vary": "Origin" });
  if (origin) headers.set("access-control-allow-origin", origin);

  let body: unknown;
  try { body = await request.json(); } catch { return new Response(JSON.stringify({ error: "init_data_required" }), { status: 400, headers }); }
  if (!isRecord(body) || typeof body.initData !== "string" || body.initData.length > 8192) {
    return new Response(JSON.stringify({ error: "init_data_required" }), { status: 400, headers });
  }

  let telegramUser;
  try { telegramUser = verifyTelegramInitData(body.initData, botToken); }
  catch { return new Response(JSON.stringify({ error: "telegram_auth_failed" }), { status: 401, headers }); }

  const { data, error } = await supabase.from("game_users").upsert({
    telegram_user_id: telegramUser.id,
    username: telegramUser.username ?? null,
    first_name: telegramUser.first_name,
    last_name: telegramUser.last_name ?? null,
    language_code: telegramUser.language_code ?? "fa",
    updated_at: new Date().toISOString(),
  }, { onConflict: "telegram_user_id" })
    .select("id, telegram_user_id, username, first_name, last_name, language_code").single();

  if (error || !data) {
    if (error) logSupabaseError("miniapp.telegram_auth.user_upsert", error);
    return new Response(JSON.stringify({ error: "account_initialization_failed" }), { status: 500, headers });
  }

  const payload = Buffer.from(JSON.stringify({
    sub: data.id,
    exp: Math.floor(Date.now() / 1000) + 15 * 60,
  })).toString("base64url");
  const signature = createHmac("sha256", sessionSecret).update(payload).digest("base64url");
  return new Response(JSON.stringify({ user: data, accessToken: `${payload}.${signature}`, expiresIn: 900 }), {
    status: 200, headers,
  });
}

async function handleTelegramClubCreate(request: Request, supabase: any, internalSecret: string): Promise<Response> {
  const supplied = request.headers.get("x-bot-internal-secret");
  if (!supplied) return json({ error: "bot_auth_required" }, 401);
  if (!sameSecret(supplied, internalSecret)) return json({ error: "bot_auth_invalid" }, 401);

  let body: TelegramCreateBody;
  try {
    const parsed: unknown = await request.json();
    if (!isRecord(parsed)) return json({ error: "club_name_or_slug_invalid" }, 400);
    body = parsed as TelegramCreateBody;
  } catch {
    return json({ error: "club_name_or_slug_invalid" }, 400);
  }

  const { telegramUserId, firstName, lastName, username, name, slug } = body;
  if (typeof telegramUserId !== "number" || !Number.isSafeInteger(telegramUserId) || typeof firstName !== "string" || !firstName.trim() ||
      typeof name !== "string" || name.trim().length < 2 || name.trim().length > 60 ||
      typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{2,39}$/i.test(slug)) {
    return json({ error: "club_name_or_slug_invalid" }, 400);
  }

  const { data: user, error: userError } = await supabase.from("game_users").upsert({
    telegram_user_id: telegramUserId,
    username: typeof username === "string" ? username : null,
    first_name: firstName.trim(),
    last_name: typeof lastName === "string" ? lastName : null,
    language_code: "fa",
    updated_at: new Date().toISOString(),
  }, { onConflict: "telegram_user_id" }).select("id").single();
  if (userError || !user) { if (userError) logSupabaseError("club_create.user_upsert", userError); else console.error("[telegram-clubs] club_create.user_upsert returned no user"); return json({ error: "account_initialization_failed" }, 500); }

  const { data: clubId, error } = await supabase.rpc("create_club_for_user", {
    p_user_id: user.id, p_name: name.trim(), p_slug: slug.toLowerCase(),
    p_logo_url: null, p_country_code: null, p_city: null,
  });
  if (error) {
    logSupabaseError("club_create.create_club_for_user", error);
    if (error.code === "23505") return json({ error: "club_conflict_or_already_owned" }, 409);
    if (error.code === "22023") return json({ error: "club_name_or_slug_invalid" }, 400);
    return json({ error: "club_creation_failed" }, 500);
  }
  return json({ clubId }, 201);
}


function workerSessionUserId(authorization: string | null, sessionSecret: string): string | null {
  if (!authorization?.startsWith("Bearer ")) return null;
  const [payload, signature, extra] = authorization.slice(7).split(".");
  if (!payload || !signature || extra) return null;
  try {
    const expected = createHmac("sha256", sessionSecret).update(payload).digest();
    const supplied = Buffer.from(signature, "base64url");
    if (supplied.length !== expected.length) return null;
    let mismatch = 0;
    for (let index = 0; index < expected.length; index += 1) mismatch |= expected[index]! ^ supplied[index]!;
    if (mismatch !== 0) return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: string; exp?: number };
    if (typeof claims.sub !== "string" || !claims.sub || !Number.isSafeInteger(claims.exp) || claims.exp! <= Math.floor(Date.now() / 1000)) return null;
    return claims.sub;
  } catch { return null; }
}

function addCors(response: Response, request: Request, allowedOrigins: string[]): Response {
  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins.includes(origin)) return json({ error: "origin_not_allowed" }, 403);
  const headers = new Headers(response.headers);
  headers.set("vary", "Origin");
  if (origin) headers.set("access-control-allow-origin", origin);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function workerOwnedClubId(supabase: any, userId: string): Promise<string | null> {
  const { data, error } = await supabase.from("club_memberships")
    .select("club_id").eq("user_id", userId).eq("role", "owner").maybeSingle();
  if (error) throw error;
  return data?.club_id ?? null;
}

async function workerTelegramMember(botToken: string | undefined, chatId: number, telegramUserId: number): Promise<{ ok: boolean; admin: boolean }> {
  if (!botToken) return { ok: false, admin: false };
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, user_id: telegramUserId }),
    });
    const body = await response.json().catch(() => ({})) as { ok?: boolean; result?: { status?: string; is_member?: boolean } };
    const status = body.result?.status;
    const member = ["creator", "administrator", "member"].includes(status ?? "") || (status === "restricted" && body.result?.is_member === true);
    return { ok: Boolean(response.ok && body.ok && member), admin: status === "creator" || status === "administrator" };
  } catch { return { ok: false, admin: false }; }
}

function safeWorkerGroupGameState(game: Record<string, any>, userId: string): Record<string, any> {
  const state = structuredClone(game.state ?? {});
  const type = String(game.game_type ?? "");
  const round = Number(state.round ?? 1);
  if (type === "quiz" || type === "survival") {
    const question = state.questions?.[round - 1];
    state.currentQuestion = question ? { id: String(question.id ?? ""), category: String(question.category ?? ""), prompt: String(question.prompt ?? ""), options: Array.isArray(question.options) ? question.options : [] } : null;
    state.myAnswerSubmitted = Boolean(state.answers?.[userId]);
    delete state.questions; delete state.answers;
  } else if (type === "guess") {
    const player = state.players?.[round - 1];
    const clueLevel = Number(state.hintLevels?.[userId] ?? 1);
    const clues = Array.isArray(player?.clues) ? player.clues : [];
    state.currentPlayer = player ? { clues: clues.slice(0, clueLevel), clueLevel, totalClues: clues.length, round } : null;
    state.myAnswerSubmitted = Boolean(state.answers?.[userId]);
    delete state.hintLevels; delete state.players; delete state.answers;
  } else if (type === "cards") {
    state.myHand = state.hands?.[userId] ?? [];
    state.myUsedCardIds = state.used?.[userId] ?? [];
    state.mySelectionSubmitted = Boolean(state.selected?.[userId]);
    delete state.hands; delete state.deck; delete state.selected; delete state.used;
  } else if (type === "penalty") {
    const users = state.users ?? [];
    const actions = state.actions ?? {};
    state.myActionSubmitted = Boolean(actions[userId]);
    state.actionCount = Object.keys(actions).length;
    state.roundResults = Array.isArray(state.roundResults) ? state.roundResults : [];
    state.myRole = (users[0] === userId) === (round % 2 === 1) ? "shooter" : "keeper";
    delete state.actions;
  } else if (type === "draft") {
    state.availablePools = safeGroupDraftPools(state);
    delete state.pools;
    delete state.goalkeeper; delete state.defender; delete state.midfielder; delete state.attacker;
  }
  return state;
}

async function updateGroupGameTelegramDeliveryState(
  supabase: any,
  gameId: string,
  chatId: number,
  options: { messageId?: number; renderedAt?: string; ephemeralMessages?: unknown[]; resetNotice?: boolean } = {},
): Promise<void> {
  const { error } = await supabase.rpc("update_group_game_telegram_delivery_state", {
    p_game_id: gameId,
    p_chat_id: chatId,
    p_message_id: options.messageId ?? null,
    p_rendered_at: options.renderedAt ?? null,
    p_ephemeral_messages: options.ephemeralMessages ?? null,
    p_reset_notice: options.resetNotice ?? false,
  });
  if (error) logSupabaseError("group_game.telegram_delivery_state", error);
}

const workerNativeApiPaths = new Set([
    "GET /", "GET /health", "GET /clubs/me", "POST /clubs", "GET /clubs/me/players", "GET /market",
    "GET /clubs/me/transfer-listings", "POST /clubs/me/transfer-listings",
    "POST /market/buy", "POST /clubs/me/transfer-listings/withdraw",
    "GET /market/free-agents", "POST /market/free-agents/sign", "GET /market/staff", "POST /market/staff/sign",
    "GET /clubs/me/transfer-offers", "POST /market/offers", "POST /clubs/me/transfer-offers/respond", "POST /market/offers/accept-counter",
    "GET /clubs/search", "GET /clubs/me/friendlies", "POST /clubs/me/friendlies", "GET /clubs/me/matches", "GET /clubs/me/finance", "GET /clubs/me/league", "POST /clubs/me/league/join", "GET /clubs/me/missions", "POST /clubs/me/missions/claim", "GET /clubs/me/academy",
    "POST /clubs/me/academy/activate", "POST /clubs/me/academy/upgrade", "POST /clubs/me/academy/promote", "POST /clubs/me/academy/offers", "POST /clubs/me/academy/loans/return",
    "GET /clubs/me/shop", "POST /clubs/me/shop/purchase", "POST /clubs/me/shop/use", "GET /clubs/me/special-player-packs", "POST /clubs/me/special-player-packs/open",
    "GET /clubs/me/staff", "POST /clubs/me/staff/upgrade", "POST /clubs/me/staff/release", "GET /clubs/me/training-plan", "POST /clubs/me/training-plan",
    "POST /clubs/me/tactics", "POST /clubs/me/lineup", "POST /clubs/me/players/renew-contract", "GET /clubs/me/group-challenges",
    "GET /unions", "POST /clubs/me/unions", "POST /clubs/me/unions/join", "POST /market/academy/buy", "POST /market/academy/loan",
    "POST /internal/telegram-groups/register", "GET /internal/telegram-groups/league", "POST /internal/telegram-groups/league/create", "POST /internal/telegram-groups/league/join", "GET /internal/telegram-groups/games", "POST /internal/telegram-groups/games", "POST /internal/telegram-groups/games/join", "POST /internal/telegram-groups/games/manage", "GET /internal/telegram-groups/games/state", "POST /internal/telegram-groups/games/action", "POST /internal/telegram-groups/games/message",
    "GET /internal/telegram-groups/shop", "POST /internal/telegram-groups/shop/purchase", "POST /internal/telegram-groups/shop/open-pack",
  ]);

export function isWorkerApiRouteImplemented(method: string, path: string): boolean {
  const verb = method.toUpperCase();
  const dynamicRoute =
    (verb === "POST" && /^\/clubs\/me\/matches\/[0-9a-f-]{36}\/resolve$/i.test(path)) ||
    (verb === "GET" && /^\/clubs\/me\/matches\/[0-9a-f-]{36}\/simulation$/i.test(path)) ||
    (verb === "POST" && /^\/clubs\/me\/friendlies\/[0-9a-f-]{36}\/respond$/i.test(path));
  return workerNativeApiPaths.has(verb + " " + path) || path.startsWith("/groups/") || dynamicRoute;
}

async function handleWorkerApiRoute(request: Request, supabase: any, sessionSecret: string, allowedOrigins: string[], internalSecret?: string, botToken?: string): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  const method = request.method.toUpperCase();
  const friendlyResponseMatch = path.match(/^\/clubs\/me\/friendlies\/([0-9a-f-]{36})\/respond$/i);
  const matchSimulationMatch = path.match(/^\/clubs\/me\/matches\/([0-9a-f-]{36})\/simulation$/i);
  if (!isWorkerApiRouteImplemented(method, path)) return null;
  if (method === "GET" && (path === "/" || path === "/health")) {
    if (!supabase) return addCors(json({ status: "unavailable", service: "yazdah-api", database: "not_configured" }, 503), request, allowedOrigins);
    const { error } = await supabase.from("game_users").select("id").limit(1);
    if (error) {
      logSupabaseError("health.database_probe", error);
      return addCors(json({ status: "unavailable", service: "yazdah-api", database: "unreachable" }, 503), request, allowedOrigins);
    }
    return addCors(json({ status: "ok", service: "yazdah-api", database: "ok" }), request, allowedOrigins);
  }
  if (!supabase) return addCors(json({ error: "database_not_configured" }, 503), request, allowedOrigins);

  if (method === "GET" && path === "/internal/telegram-groups/shop") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    const searchParams = new URL(request.url).searchParams;
    const chatId = Number(searchParams.get("chatId"));
    const telegramUserId = Number(searchParams.get("telegramUserId"));
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(telegramUserId)) return addCors(json({ error: "telegram_group_input_invalid" }, 400), request, allowedOrigins);
    if (!botToken) return addCors(json({ error: "telegram_membership_check_unavailable" }, 503), request, allowedOrigins);
    const permission = await workerTelegramMember(botToken, chatId, telegramUserId);
    if (!permission.ok) return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    const { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.shop.user", userError); return addCors(json({ error: "game_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const { data: group, error: groupError } = await supabase.from("telegram_game_groups")
      .select("title,linked_by_user_id").eq("telegram_chat_id", chatId).maybeSingle();
    if (groupError) { logSupabaseError("telegram_group.shop.group", groupError); return addCors(json({ error: "telegram_group_lookup_failed" }, 500), request, allowedOrigins); }
    if (!group) return addCors(json({ error: "telegram_group_not_linked" }, 404), request, allowedOrigins);
    const { data: walletBalance, error: walletError } = await supabase.rpc("ensure_group_wallet", { p_chat_id: chatId, p_user_id: user.id });
    if (walletError) { logSupabaseError("telegram_group.shop.wallet", walletError); return addCors(json({ error: "group_wallet_load_failed" }, 500), request, allowedOrigins); }

    let union: { id: string; name: string; tag: string } | null = null;
    if (group.linked_by_user_id) {
      const { data: linkedClub, error: linkedClubError } = await supabase.from("club_memberships")
        .select("club_id").eq("user_id", group.linked_by_user_id).eq("role", "owner").maybeSingle();
      if (linkedClubError) { logSupabaseError("telegram_group.shop.union.club", linkedClubError); return addCors(json({ error: "group_union_lookup_failed" }, 500), request, allowedOrigins); }
      if (linkedClub) {
        const { data: unionMembership, error: unionMembershipError } = await supabase.from("club_union_members")
          .select("union_id").eq("club_id", linkedClub.club_id).maybeSingle();
        if (unionMembershipError) { logSupabaseError("telegram_group.shop.union.membership", unionMembershipError); return addCors(json({ error: "group_union_lookup_failed" }, 500), request, allowedOrigins); }
        if (unionMembership) {
          const { data: unionData, error: unionError } = await supabase.from("club_unions")
            .select("id,name,tag").eq("id", unionMembership.union_id).maybeSingle();
          if (unionError) { logSupabaseError("telegram_group.shop.union", unionError); return addCors(json({ error: "group_union_lookup_failed" }, 500), request, allowedOrigins); }
          union = unionData;
        }
      }
    }

    const [catalog, inventory, cards] = await Promise.all([
      supabase.from("group_shop_catalog").select("item_key,scope,category,title,description,price,item_type,effect,max_level,sort_order")
        .eq("active", true).order("sort_order").order("price"),
      supabase.from("group_shop_inventory").select("item_key,level,quantity")
        .eq("telegram_chat_id", chatId).eq("user_id", user.id),
      supabase.from("group_card_inventory").select("card_id,quantity,card:group_legend_cards(full_name,rarity,position_group)")
        .eq("telegram_chat_id", chatId).eq("user_id", user.id).order("acquired_at", { ascending: false }).limit(5),
    ]);
    if (catalog.error || inventory.error || cards.error) {
      logSupabaseError("telegram_group.shop", catalog.error ?? inventory.error ?? cards.error);
      return addCors(json({ error: "group_shop_load_failed" }, 500), request, allowedOrigins);
    }
    const inventoryMap = new Map((inventory.data ?? []).map((item: any) => [item.item_key, item]));
    const visibleCatalog = (catalog.data ?? [])
      .filter((item: any) => item.scope === "group" || (item.scope === "union" && Boolean(union)))
      .map((item: any) => {
        const owned = inventoryMap.get(item.item_key) as any;
        return { ...item, owned_level: Number(owned?.level ?? 0), owned_quantity: Number(owned?.quantity ?? 0) };
      });
    return addCors(json({
      balance: Number(walletBalance ?? 0),
      groupTitle: group.title,
      union,
      catalog: visibleCatalog,
      cards: cards.data ?? [],
    }), request, allowedOrigins);
  }

  if (method === "POST" && (path === "/internal/telegram-groups/shop/purchase" || path === "/internal/telegram-groups/shop/open-pack")) {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    let payload: unknown;
    try { payload = await request.json(); } catch { return addCors(json({ error: "shop_input_invalid" }, 400), request, allowedOrigins); }
    if (!isRecord(payload) || !Number.isSafeInteger(payload.telegramChatId) || !Number.isSafeInteger(payload.telegramUserId)) {
      return addCors(json({ error: "shop_input_invalid" }, 400), request, allowedOrigins);
    }
    const chatId = payload.telegramChatId as number;
    const telegramUserId = payload.telegramUserId as number;
    if (!botToken) return addCors(json({ error: "telegram_membership_check_unavailable" }, 503), request, allowedOrigins);
    const permission = await workerTelegramMember(botToken, chatId, telegramUserId);
    if (!permission.ok) return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    const { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.shop.user", userError); return addCors(json({ error: "game_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);

    let itemKey: string | null = null;
    if (path.endsWith("/open-pack")) {
      const packKey = payload.packKey;
      itemKey = packKey === "epic" ? "group_epic_player_pack" : packKey === "legendary" ? "group_legendary_player_pack" : null;
      if (packKey === "iconic") return addCors(json({ error: "special_pack_requires_premium_currency" }, 409), request, allowedOrigins);
    } else if (typeof payload.itemKey === "string") {
      itemKey = payload.itemKey;
    }
    if (!itemKey || !/^[a-z0-9_]{2,60}$/.test(itemKey)) return addCors(json({ error: "shop_input_invalid" }, 400), request, allowedOrigins);
    const idempotencyKey = typeof payload.idempotencyKey === "string" && payload.idempotencyKey.trim().length > 0 && payload.idempotencyKey.length <= 160
      ? payload.idempotencyKey.trim()
      : crypto.randomUUID();
    const { data, error } = await supabase.rpc("purchase_group_shop_item", {
      p_chat_id: chatId,
      p_user_id: user.id,
      p_item_key: itemKey,
      p_idempotency_key: idempotencyKey,
    });
    if (error) {
      logSupabaseError("telegram_group.shop.purchase", error);
      const message = String(error.message ?? "");
      if (message.includes("group_shop_union_required")) return addCors(json({ error: "group_shop_union_required" }, 403), request, allowedOrigins);
      if (message.includes("group_shop_insufficient_funds")) return addCors(json({ error: "group_shop_insufficient_funds" }, 409), request, allowedOrigins);
      if (message.includes("group_shop_max_level")) return addCors(json({ error: "group_shop_max_level" }, 409), request, allowedOrigins);
      if (message.includes("group_shop_already_owned")) return addCors(json({ error: "group_shop_already_owned" }, 409), request, allowedOrigins);
      if (message.includes("group_shop_card_pool_empty")) return addCors(json({ error: "group_shop_card_pool_empty" }, 404), request, allowedOrigins);
      if (error.code === "P0002") return addCors(json({ error: "group_shop_item_unavailable" }, 404), request, allowedOrigins);
      if (error.code === "22023") return addCors(json({ error: "group_shop_input_invalid" }, 400), request, allowedOrigins);
      return addCors(json({ error: "group_shop_purchase_failed" }, 500), request, allowedOrigins);
    }
    return addCors(json({ purchase: Array.isArray(data) ? data[0] : data }), request, allowedOrigins);
  }

  if (method === "POST" && path === "/internal/telegram-groups/games") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    let payload: unknown;
    try { payload = await request.json(); } catch { return addCors(json({ error: "group_game_input_invalid" }, 400), request, allowedOrigins); }
    if (!isRecord(payload) || !Number.isSafeInteger(payload.telegramChatId) || !Number.isSafeInteger(payload.telegramUserId) ||
        typeof payload.gameType !== "string" || !["draft","penalty","cards","quiz","guess","survival"].includes(payload.gameType) ||
        !Number.isSafeInteger(payload.entryFee ?? 0) || Number(payload.entryFee ?? 0) < 0 || Number(payload.entryFee ?? 0) > 1000000 ||
        !Number.isSafeInteger(payload.maxParticipants ?? 2) || Number(payload.maxParticipants ?? 2) < 2 || Number(payload.maxParticipants ?? 2) > 30 ||
        (["draft","penalty","cards"].includes(payload.gameType) && Number(payload.maxParticipants ?? 2) !== 2)) {
      return addCors(json({ error: "group_game_input_invalid" }, 400), request, allowedOrigins);
    }
    const chatId = payload.telegramChatId as number;
    const telegramUserId = payload.telegramUserId as number;
    if (!botToken) return addCors(json({ error: "telegram_membership_check_unavailable" }, 503), request, allowedOrigins);
    const memberResponse = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, user_id: telegramUserId }),
    });
    const memberBody = await memberResponse.json().catch(() => ({})) as { ok?: boolean; result?: { status?: string; is_member?: boolean } };
    if (!memberResponse.ok || !memberBody.ok || !["creator","administrator","member"].includes(memberBody.result?.status ?? "")) {
      return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    }
    const { data: group, error: groupError } = await supabase.from("telegram_game_groups").select("telegram_chat_id").eq("telegram_chat_id", chatId).maybeSingle();
    if (groupError) { logSupabaseError("telegram_group.games.create.group", groupError); return addCors(json({ error: "telegram_group_lookup_failed" }, 500), request, allowedOrigins); }
    if (!group) return addCors(json({ error: "telegram_group_not_linked" }, 404), request, allowedOrigins);
    const { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.games.create.user", userError); return addCors(json({ error: "telegram_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const { data: membership, error: clubError } = await supabase.from("club_memberships").select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
    if (clubError) { logSupabaseError("telegram_group.games.create.club", clubError); return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins); }
    if (!membership) return addCors(json({ error: "club_required_before_group_game" }, 409), request, allowedOrigins);
    const { data, error } = await supabase.rpc("create_group_game", {
      p_chat_id: chatId, p_creator_user_id: user.id, p_game_type: payload.gameType,
      p_entry_fee: Number(payload.entryFee ?? 0), p_max_participants: Number(payload.maxParticipants ?? 2),
      p_title: typeof payload.title === "string" ? payload.title.trim().slice(0,80) : null,
    });
    if (error) { logSupabaseError("telegram_group.games.create.rpc", error); return addCors(json({ error: "group_game_create_failed" }, 500), request, allowedOrigins); }
    const { data: created } = await supabase.from("group_games").select("prize_pool,max_participants").eq("id", data).single();
    return addCors(json({ gameId: data, gameType: payload.gameType, entryFee: Number(payload.entryFee ?? 0),
      prizePool: created?.prize_pool ?? 0, maxParticipants: created?.max_participants ?? Number(payload.maxParticipants ?? 2) }, 201), request, allowedOrigins);
  }

  if (method === "GET" && path === "/internal/telegram-groups/games") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    const search = new URL(request.url).searchParams;
    const chatId = Number(search.get("chatId"));
    const telegramUserId = Number(search.get("telegramUserId"));
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(telegramUserId)) return addCors(json({ error: "telegram_chat_id_invalid" }, 400), request, allowedOrigins);
    if (!botToken) return addCors(json({ error: "telegram_membership_check_unavailable" }, 503), request, allowedOrigins);
    const memberResponse = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, user_id: telegramUserId }),
    });
    const memberBody = await memberResponse.json().catch(() => ({})) as { ok?: boolean; result?: { status?: string } };
    if (!memberResponse.ok || !memberBody.ok || !["creator","administrator","member"].includes(memberBody.result?.status ?? "")) {
      return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    }
    const { data: user } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    const { data, error } = await supabase.from("group_games")
      .select("id,game_type,title,entry_fee,prize_pool,max_participants,status,current_round,created_at,created_by_user_id")
      .eq("telegram_chat_id", chatId).in("status", ["open", "active"]).order("created_at", { ascending: false }).limit(12);
    if (error) { logSupabaseError("telegram_group.games.list", error); return addCors(json({ error: "group_games_load_failed" }, 500), request, allowedOrigins); }
    const ids = (data ?? []).map((game: any) => game.id);
    let counts: Record<string, number> = {};
    if (ids.length) {
      const participants = await supabase.from("group_game_participants").select("game_id").in("game_id", ids);
      if (participants.error) { logSupabaseError("telegram_group.games.participants", participants.error); return addCors(json({ error: "group_games_load_failed" }, 500), request, allowedOrigins); }
      counts = (participants.data ?? []).reduce((result: Record<string, number>, row: any) => {
        result[row.game_id] = (result[row.game_id] ?? 0) + 1;
        return result;
      }, {});
    }
    return addCors(json({ games: (data ?? []).map((game: any) => ({
      ...game, participant_count: counts[game.id] ?? 0, isCreator: Boolean(user && game.created_by_user_id === user.id),
    })) }), request, allowedOrigins);
  }


  if (method === "GET" && path === "/internal/telegram-groups/games/state") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    const search = new URL(request.url).searchParams;
    const chatId = Number(search.get("chatId"));
    const telegramUserId = Number(search.get("telegramUserId"));
    const gameId = search.get("gameId") ?? "";
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(telegramUserId) || !uuid.test(gameId)) {
      return addCors(json({ error: "group_game_state_input_invalid" }, 400), request, allowedOrigins);
    }
    const permission = await workerTelegramMember(botToken, chatId, telegramUserId);
    if (!permission.ok) return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    const { data: user, error: userError } = await supabase.from("game_users")
      .select("id,telegram_user_id,first_name").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.games.state.user", userError); return addCors(json({ error: "game_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const [gameResult, participantsResult] = await Promise.all([
      supabase.from("group_games").select("id,telegram_chat_id,game_type,title,created_by_user_id,entry_fee,prize_pool,max_participants,status,current_round,deadline_at,winner_user_id,state,settings,created_at")
        .eq("id", gameId).eq("telegram_chat_id", chatId).maybeSingle(),
      supabase.from("group_game_participants").select("user_id,club_id,formation,score,status,picks,joined_at").eq("game_id", gameId).order("joined_at"),
    ]);
    if (gameResult.error || participantsResult.error) {
      logSupabaseError("telegram_group.games.state", gameResult.error ?? participantsResult.error);
      return addCors(json({ error: "group_game_state_load_failed" }, 500), request, allowedOrigins);
    }
    if (!gameResult.data) return addCors(json({ error: "group_game_not_found" }, 404), request, allowedOrigins);
    const participants = participantsResult.data ?? [];
    const isParticipant = participants.some((participant: any) => participant.user_id === user.id);
    const participantIds = participants.map((participant: any) => participant.user_id);
    const usersResult = participantIds.length
      ? await supabase.from("game_users").select("id,telegram_user_id,first_name").in("id", participantIds)
      : { data: [], error: null };
    if (usersResult.error) { logSupabaseError("telegram_group.games.state.users", usersResult.error); return addCors(json({ error: "group_game_state_load_failed" }, 500), request, allowedOrigins); }
    const game = gameResult.data;
    const currentTurnId = typeof game.state?.currentTurn === "string" ? game.state.currentTurn : null;
    const currentTurnUser = (usersResult.data ?? []).find((item: any) => item.id === currentTurnId);
    const safeState = safeWorkerGroupGameState(game, user.id);
    if (game.game_type === "survival" || game.game_type === "quiz") {
      const eligibleParticipants = game.game_type === "survival"
        ? participants.filter((participant: any) => participant.status === "active")
        : participants;
      const answers = game.state?.answers ?? {};
      safeState.activeCount = eligibleParticipants.length;
      safeState.answeredCount = eligibleParticipants.filter((participant: any) => Boolean(answers[participant.user_id])).length;
      safeState.myAnswerSubmitted = Boolean(answers[user.id]);
    }
    return addCors(json({
      game: { ...game, state: safeState },
      participants: participants.map((participant: any) => {
        const participantUser = (usersResult.data ?? []).find((item: any) => item.id === participant.user_id);
        return {
          user_id: participant.user_id,
          telegram_user_id: participantUser?.telegram_user_id ?? null,
          first_name: participantUser?.first_name ?? "بازیکن",
          score: participant.score,
          status: participant.status,
          formation: participant.formation,
          isMe: participant.user_id === user.id,
        };
      }),
      isCreator: game.created_by_user_id === user.id,
      isParticipant,
      currentUserId: user.id,
      currentTurnTelegramUserId: currentTurnUser?.telegram_user_id ?? null,
      currentTurnName: currentTurnUser?.first_name ?? null,
    }), request, allowedOrigins);
  }

  if (method === "POST" && path === "/internal/telegram-groups/games/message") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    let payload: unknown;
    try { payload = await request.json(); } catch { return addCors(json({ error: "group_game_message_input_invalid" }, 400), request, allowedOrigins); }
    if (!isRecord(payload) || typeof payload.gameId !== "string" || !Number.isSafeInteger(payload.telegramChatId) ||
        !Number.isSafeInteger(payload.messageId) || !["main","ephemeral","clear_ephemeral"].includes(String(payload.kind))) {
      return addCors(json({ error: "group_game_message_input_invalid" }, 400), request, allowedOrigins);
    }
    const { error } = await supabase.rpc("track_group_game_telegram_message", {
      p_game_id: payload.gameId,
      p_chat_id: payload.telegramChatId,
      p_message_id: payload.messageId,
      p_kind: payload.kind,
    });
    if (error) {
      logSupabaseError("telegram_group.games.message_track", error);
      return addCors(json({ error: "group_game_message_track_failed" }, 500), request, allowedOrigins);
    }
    return addCors(json({ tracked: true }), request, allowedOrigins);
  }

  if (method === "POST" && path === "/internal/telegram-groups/games/action") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    let payload: any;
    try { payload = await request.json(); } catch { return addCors(json({ error: "group_game_action_input_invalid" }, 400), request, allowedOrigins); }
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!isRecord(payload) || !Number.isSafeInteger(payload.telegramChatId) || !Number.isSafeInteger(payload.telegramUserId) ||
        typeof payload.gameId !== "string" || !uuid.test(payload.gameId) ||
        !["draft_pick","submit","hint"].includes(String(payload.actionType))) {
      return addCors(json({ error: "group_game_action_input_invalid" }, 400), request, allowedOrigins);
    }
    if (payload.actionType === "draft_pick" && (typeof payload.cardId !== "string" || payload.cardId.length > 80)) {
      return addCors(json({ error: "draft_card_invalid" }, 400), request, allowedOrigins);
    }
    if (payload.actionType === "submit" && !isRecord(payload.action)) {
      return addCors(json({ error: "group_game_action_input_invalid" }, 400), request, allowedOrigins);
    }
    const chatId = payload.telegramChatId as number;
    const telegramUserId = payload.telegramUserId as number;
    const permission = await workerTelegramMember(botToken, chatId, telegramUserId);
    if (!permission.ok) return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    const { data: user, error: userError } = await supabase.from("game_users").select("id")
      .eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.games.action.user", userError); return addCors(json({ error: "game_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const { data: game, error: gameError } = await supabase.from("group_games").select("id,game_type")
      .eq("id", payload.gameId).eq("telegram_chat_id", chatId).maybeSingle();
    if (gameError) { logSupabaseError("telegram_group.games.action.game", gameError); return addCors(json({ error: "group_game_lookup_failed" }, 500), request, allowedOrigins); }
    if (!game) return addCors(json({ error: "group_game_not_found" }, 404), request, allowedOrigins);
    let rpc: string;
    let args: Record<string, unknown>;
    if (payload.actionType === "draft_pick") {
      rpc = "pick_group_draft_player";
      args = { p_game_id: payload.gameId, p_user_id: user.id, p_card_id: payload.cardId, p_auto: false };
    } else if (payload.actionType === "hint") {
      rpc = "reveal_group_guess_hint";
      args = { p_game_id: payload.gameId, p_user_id: user.id };
    } else if (game.game_type === "penalty") {
      rpc = "submit_group_penalty_action";
      args = { p_game_id: payload.gameId, p_user_id: user.id, p_action: payload.action, p_auto: false };
    } else if (game.game_type === "survival") {
      rpc = "submit_group_survival_action";
      args = { p_game_id: payload.gameId, p_user_id: user.id, p_action: payload.action, p_auto: false };
    } else {
      rpc = "submit_group_game_action";
      args = { p_game_id: payload.gameId, p_user_id: user.id, p_action: payload.action, p_auto: false };
    }
    const { data, error } = await supabase.rpc(rpc, args);
    if (error) {
      logSupabaseError("telegram_group.games.action.rpc", error);
      return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
    }
    return addCors(json({ result: data }), request, allowedOrigins);
  }

  if (method === "POST" && path === "/internal/telegram-groups/games/manage") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    let payload: unknown;
    try { payload = await request.json(); } catch { return addCors(json({ error: "group_game_manage_input_invalid" }, 400), request, allowedOrigins); }
    if (!isRecord(payload) || !Number.isSafeInteger(payload.telegramChatId) || !Number.isSafeInteger(payload.telegramUserId) ||
        typeof payload.gameId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.gameId) ||
        !["start","cancel"].includes(String(payload.action))) return addCors(json({ error: "group_game_manage_input_invalid" }, 400), request, allowedOrigins);
    const chatId = payload.telegramChatId as number;
    const telegramUserId = payload.telegramUserId as number;
    if (!botToken) return addCors(json({ error: "telegram_membership_check_unavailable" }, 503), request, allowedOrigins);
    const memberResponse = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, user_id: telegramUserId }),
    });
    const memberBody = await memberResponse.json().catch(() => ({})) as { ok?: boolean; result?: { status?: string } };
    if (!memberResponse.ok || !memberBody.ok || !["creator","administrator","member"].includes(memberBody.result?.status ?? "")) {
      return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    }
    const { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.games.manage.user", userError); return addCors(json({ error: "telegram_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const { data: game, error: gameError } = await supabase.from("group_games").select("id,created_by_user_id")
      .eq("id", payload.gameId).eq("telegram_chat_id", chatId).maybeSingle();
    if (gameError) { logSupabaseError("telegram_group.games.manage.game", gameError); return addCors(json({ error: "group_game_lookup_failed" }, 500), request, allowedOrigins); }
    if (!game) return addCors(json({ error: "group_game_not_found" }, 404), request, allowedOrigins);
    if (payload.action === "cancel" && game.created_by_user_id !== user.id) return addCors(json({ error: "group_game_creator_required" }, 403), request, allowedOrigins);
    const rpc = payload.action === "start" ? "start_group_game" : "cancel_group_game";
    const { data, error } = await supabase.rpc(rpc, { p_game_id: payload.gameId, p_actor_user_id: user.id });
    if (error) {
      logSupabaseError("telegram_group.games.manage.rpc", error);
      const errorKey = error.message === "group_game_needs_two_players" ? "group_game_not_ready" : error.message || "group_game_manage_failed";
      return addCors(json({ error: errorKey }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
    }
    return addCors(json({ managed: true, action: payload.action, result: data ?? null }), request, allowedOrigins);
  }

  if (method === "POST" && path === "/internal/telegram-groups/games/join") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    let payload: unknown;
    try { payload = await request.json(); } catch { return addCors(json({ error: "group_game_join_input_invalid" }, 400), request, allowedOrigins); }
    if (!isRecord(payload) || !Number.isSafeInteger(payload.telegramChatId) || !Number.isSafeInteger(payload.telegramUserId) ||
        typeof payload.gameId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.gameId)) {
      return addCors(json({ error: "group_game_join_input_invalid" }, 400), request, allowedOrigins);
    }
    const chatId = payload.telegramChatId as number;
    const telegramUserId = payload.telegramUserId as number;
    if (!botToken) return addCors(json({ error: "telegram_membership_check_unavailable" }, 503), request, allowedOrigins);
    const membershipResponse = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, user_id: telegramUserId }),
    });
    const membershipBody = await membershipResponse.json().catch(() => ({})) as { ok?: boolean; result?: { status?: string; is_member?: boolean } };
    const memberStatus = membershipBody.result?.status;
    if (!membershipResponse.ok || !membershipBody.ok || !["creator", "administrator", "member"].includes(memberStatus ?? "")) {
      return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    }
    const { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.games.join.user", userError); return addCors(json({ error: "game_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const { data: membership, error: clubError } = await supabase.from("club_memberships").select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
    if (clubError) { logSupabaseError("telegram_group.games.join.club", clubError); return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins); }
    if (!membership) return addCors(json({ error: "club_required_before_group_game" }, 409), request, allowedOrigins);
    const { data: game, error: gameError } = await supabase.from("group_games").select("id").eq("id", payload.gameId).eq("telegram_chat_id", chatId).maybeSingle();
    if (gameError) { logSupabaseError("telegram_group.games.join.game", gameError); return addCors(json({ error: "group_game_lookup_failed" }, 500), request, allowedOrigins); }
    if (!game) return addCors(json({ error: "group_game_not_found" }, 404), request, allowedOrigins);
    const { data, error } = await supabase.rpc("join_group_game", {
      p_game_id: payload.gameId, p_user_id: user.id, p_club_id: membership.club_id, p_formation: "1-2-1",
    });
    if (error) {
      logSupabaseError("telegram_group.games.join.rpc", error);
      if (error.code === "P0002") return addCors(json({ error: "group_game_not_found" }, 404), request, allowedOrigins);
      if (error.code === "23505" || error.code === "22023") return addCors(json({ error: error.message }, 409), request, allowedOrigins);
      return addCors(json({ error: "group_game_join_failed" }, 500), request, allowedOrigins);
    }
    return addCors(json({ joined: true, result: data }), request, allowedOrigins);
  }

  if (method === "POST" && (path === "/internal/telegram-groups/league/create" || path === "/internal/telegram-groups/league/join")) {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    let payload: unknown;
    try { payload = await request.json(); } catch { return addCors(json({ error: "local_league_input_invalid" }, 400), request, allowedOrigins); }
    if (!isRecord(payload) || !Number.isSafeInteger(payload.telegramChatId) || !Number.isSafeInteger(payload.telegramUserId)) {
      return addCors(json({ error: "local_league_input_invalid" }, 400), request, allowedOrigins);
    }
    const chatId = payload.telegramChatId as number;
    const telegramUserId = payload.telegramUserId as number;
    if (!botToken) return addCors(json({ error: "telegram_membership_check_unavailable" }, 503), request, allowedOrigins);
    const memberResponse = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, user_id: telegramUserId }),
    });
    const memberBody = await memberResponse.json().catch(() => ({})) as { ok?: boolean; result?: { status?: string } };
    const memberStatus = memberBody.result?.status ?? "";
    if (!memberResponse.ok || !memberBody.ok || !["creator","administrator","member"].includes(memberStatus)) {
      return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    }
    if (path.endsWith("/create") && !["creator","administrator"].includes(memberStatus)) {
      return addCors(json({ error: "telegram_group_admin_required" }, 403), request, allowedOrigins);
    }
    let { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.local_league.user", userError); return addCors(json({ error: "telegram_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user && path.endsWith("/create")) {
      const firstName = typeof payload.firstName === "string" ? payload.firstName.trim().slice(0,80) : "مدیر گروه";
      const created = await supabase.from("game_users").insert({ telegram_user_id: telegramUserId, first_name: firstName || "مدیر گروه" }).select("id").single();
      user = created.data;
      userError = created.error;
      if (userError) { logSupabaseError("telegram_group.local_league.user_create", userError); return addCors(json({ error: "telegram_user_create_failed" }, 500), request, allowedOrigins); }
    }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const { data: group, error: groupError } = await supabase.from("telegram_game_groups").select("telegram_chat_id").eq("telegram_chat_id", chatId).maybeSingle();
    if (groupError) { logSupabaseError("telegram_group.local_league.group", groupError); return addCors(json({ error: "telegram_group_lookup_failed" }, 500), request, allowedOrigins); }
    if (!group) return addCors(json({ error: "telegram_group_not_linked" }, 404), request, allowedOrigins);

    if (path.endsWith("/create")) {
      const format = payload.format === "knockout" ? "knockout" : payload.format === "round_robin" ? "round_robin" : null;
      if (!format) return addCors(json({ error: "local_league_format_invalid" }, 400), request, allowedOrigins);
      const { data: existing, error: existingError } = await supabase.from("group_local_leagues")
        .select("telegram_chat_id,status").eq("telegram_chat_id", chatId).maybeSingle();
      if (existingError) { logSupabaseError("telegram_group.local_league.existing", existingError); return addCors(json({ error: "local_league_lookup_failed" }, 500), request, allowedOrigins); }
      if (existing?.status === "registration" || existing?.status === "running") return addCors(json({ error: "local_league_already_configured" }, 409), request, allowedOrigins);
      const { data, error } = await supabase.rpc("activate_group_local_league", {
        p_chat_id: chatId, p_actor_user_id: user.id, p_format: format,
      });
      if (error) {
        logSupabaseError("telegram_group.local_league.create", error);
        if (error.code === "23505") return addCors(json({ error: "local_league_already_configured" }, 409), request, allowedOrigins);
        return addCors(json({ error: "local_league_create_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ league: data, format }), request, allowedOrigins);
    }

    const { data: membership, error: clubError } = await supabase.from("club_memberships")
      .select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
    if (clubError) { logSupabaseError("telegram_group.local_league.club", clubError); return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins); }
    if (!membership) return addCors(json({ error: "club_required_before_local_league" }, 409), request, allowedOrigins);
    const { data, error } = await supabase.rpc("join_group_local_league", {
      p_chat_id: chatId, p_user_id: user.id, p_club_id: membership.club_id,
    });
    if (error) {
      logSupabaseError("telegram_group.local_league.join", error);
      if (error.code === "P0002") return addCors(json({ error: "local_league_not_configured" }, 404), request, allowedOrigins);
      if (error.code === "42501") return addCors(json({ error: "local_league_club_not_owned" }, 403), request, allowedOrigins);
      if (error.code === "23505") return addCors(json({ error: error.message.includes("club_already_joined") ? "local_league_club_already_joined" : "local_league_already_joined" }, 409), request, allowedOrigins);
      if (error.code === "22023") return addCors(json({ error: error.message.includes("registration_closed") ? "local_league_registration_closed" : "local_league_join_invalid" }, 409), request, allowedOrigins);
      return addCors(json({ error: "local_league_join_failed" }, 500), request, allowedOrigins);
    }
    return addCors(json({ result: data }), request, allowedOrigins);
  }

  if (method === "GET" && path === "/internal/telegram-groups/league") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    const chatId = Number(new URL(request.url).searchParams.get("chatId"));
    if (!Number.isSafeInteger(chatId)) return addCors(json({ error: "telegram_chat_id_invalid" }, 400), request, allowedOrigins);
    const { data: group, error: groupError } = await supabase.from("telegram_game_groups")
      .select("telegram_chat_id,title").eq("telegram_chat_id", chatId).maybeSingle();
    if (groupError) { logSupabaseError("telegram_group.league.group", groupError); return addCors(json({ error: "telegram_group_lookup_failed" }, 500), request, allowedOrigins); }
    if (!group) return addCors(json({ registered: false, league: null, entries: [], standings: [], results: [] }), request, allowedOrigins);
    const { data: league, error: leagueError } = await supabase.from("group_local_leagues")
      .select("enabled,competition_id,activated_at,format,status,registration_deadline_at,started_at,cancelled_at").eq("telegram_chat_id", chatId).maybeSingle();
    if (leagueError) { logSupabaseError("telegram_group.league.config", leagueError); return addCors(json({ error: "local_league_load_failed" }, 500), request, allowedOrigins); }
    if (!league) return addCors(json({ registered: true, groupTitle: group.title, league: null, entries: [], standings: [], results: [] }), request, allowedOrigins);
    const { data: entries, error: entriesError } = await supabase.from("group_local_league_entries")
      .select("club_id,joined_at,club:clubs(name,slug)").eq("telegram_chat_id", chatId).order("joined_at");
    if (entriesError) { logSupabaseError("telegram_group.league.entries", entriesError); return addCors(json({ error: "local_league_entries_load_failed" }, 500), request, allowedOrigins); }
    let standings: any[] = [];
    let results: any[] = [];
    let upcomingMatches: any[] = [];
    let bracket: any[] = [];
    let topPlayers: any[] = [];
    let rewards: any[] = [];
    let treasury: any = null;
    if (league.competition_id) {
      const [table, matches, fixtures, bracketRows, players, rewardRows, hostTreasury] = await Promise.all([
        supabase.from("competition_entries").select("club_id,points,played,wins,draws,losses,goals_for,goals_against,club:clubs(name,slug)")
          .eq("competition_id", league.competition_id).order("points", { ascending: false }).order("goals_for", { ascending: false }),
        supabase.from("matches").select("home_club_id,away_club_id,kickoff_at,status,home_score,away_score,competition_round,home:clubs!matches_home_club_id_fkey(name),away:clubs!matches_away_club_id_fkey(name)")
          .eq("competition_id", league.competition_id).eq("status", "completed").order("kickoff_at", { ascending: false }).limit(12),
        supabase.from("matches").select("home_club_id,away_club_id,kickoff_at,status,home_score,away_score,competition_round,home:clubs!matches_home_club_id_fkey(name),away:clubs!matches_away_club_id_fkey(name)")
          .eq("competition_id", league.competition_id).in("status", ["scheduled","live"]).order("kickoff_at").limit(24),
        supabase.from("group_local_league_bracket_slots").select("round_no,match_no,home_club_id,away_club_id,match_id,winner_club_id,resolved,kickoff_at,home:clubs!group_local_league_bracket_slots_home_club_id_fkey(name),away:clubs!group_local_league_bracket_slots_away_club_id_fkey(name),winner:clubs!group_local_league_bracket_slots_winner_club_id_fkey(name)")
          .eq("competition_id", league.competition_id).order("round_no").order("match_no"),
        supabase.from("group_local_league_player_stats").select("player_id,club_id,goals,appearances,rating_total,player_of_match_count,player:players(full_name,position),club:clubs(name,slug)")
          .eq("competition_id", league.competition_id).order("goals", { ascending: false }).order("rating_total", { ascending: false }).limit(50),
        supabase.from("group_local_league_rewards").select("reward_type,group_currency,coins,club:clubs(name,slug),player:players(full_name)")
          .eq("competition_id", league.competition_id).order("created_at", { ascending: false }).limit(20),
        supabase.from("group_local_league_treasuries").select("balance,total_earned").eq("telegram_chat_id", chatId).maybeSingle(),
      ]);
      const failed = [table,matches,fixtures,bracketRows,players,rewardRows,hostTreasury].find((item:any)=>item.error);
      if (failed) { logSupabaseError("telegram_group.league.dashboard",failed.error); return addCors(json({ error: "local_league_results_load_failed" }, 500), request, allowedOrigins); }
      standings=table.data??[]; results=matches.data??[]; upcomingMatches=fixtures.data??[];
      bracket=bracketRows.data??[];
      const playerRows=players.data??[];
      topPlayers=[...playerRows].sort((a:any,b:any)=>
        (Number(b.rating_total)/Math.max(1,Number(b.appearances)))-(Number(a.rating_total)/Math.max(1,Number(a.appearances))) ||
        Number(b.player_of_match_count)-Number(a.player_of_match_count) || Number(b.goals)-Number(a.goals)
      ).slice(0,10);
      rewards=rewardRows.data??[]; treasury=hostTreasury.data??null;
    }
    return addCors(json({ registered: true, groupTitle: group.title, league, entries: entries ?? [], standings, results, upcomingMatches, bracket, topPlayers, rewards, treasury }), request, allowedOrigins);
  }

  if (method === "POST" && path === "/internal/telegram-groups/register") {
    const supplied = request.headers.get("x-bot-internal-secret") ?? "";
    if (!internalSecret || !sameSecret(supplied, internalSecret)) {
      return addCors(json({ error: "bot_auth_invalid" }, 401), request, allowedOrigins);
    }
    let payload: unknown;
    try { payload = await request.json(); } catch { return addCors(json({ error: "telegram_group_input_invalid" }, 400), request, allowedOrigins); }
    if (!isRecord(payload) || !Number.isSafeInteger(payload.telegramChatId) ||
        typeof payload.title !== "string" || payload.title.trim().length < 1 || payload.title.trim().length > 200) {
      return addCors(json({ error: "telegram_group_input_invalid" }, 400), request, allowedOrigins);
    }
    const chatId = payload.telegramChatId as number;
    const { data: existing, error: lookupError } = await supabase.from("telegram_game_groups")
      .select("telegram_chat_id,linked_by_user_id").eq("telegram_chat_id", chatId).maybeSingle();
    if (lookupError) { logSupabaseError("telegram_group.register.lookup", lookupError); return addCors(json({ error: "telegram_group_lookup_failed" }, 500), request, allowedOrigins); }
    const write = existing
      ? await supabase.from("telegram_game_groups").update({ title: payload.title.trim() }).eq("telegram_chat_id", chatId)
      : await supabase.from("telegram_game_groups").insert({ telegram_chat_id: chatId, title: payload.title.trim(), linked_by_user_id: null });
    if (write.error) { logSupabaseError("telegram_group.register.write", write.error); return addCors(json({ error: "telegram_group_register_failed" }, 500), request, allowedOrigins); }
    return addCors(json({ registered: true, alreadyRegistered: Boolean(existing), telegramChatId: chatId }), request, allowedOrigins);
  }

  if (method === "GET" && path === "/unions") {
    const { data, error } = await supabase.from("club_unions")
      .select("id,name,tag,leader_club_id,created_at,members:club_union_members(count)")
      .order("created_at", { ascending: false }).limit(100);
    if (error) {
      logSupabaseError("miniapp.unions", error);
      return addCors(json({ error: "unions_load_failed" }, 500), request, allowedOrigins);
    }
    return addCors(json({ unions: data ?? [] }), request, allowedOrigins);
  }

  const userId = workerSessionUserId(request.headers.get("authorization"), sessionSecret);
  if (!userId) return addCors(json({ error: "session_invalid_or_expired" }, 401), request, allowedOrigins);

  if (method === "GET" && path === "/clubs/search") {
    const query = String(new URL(request.url).searchParams.get("q") ?? "").trim();
    if (query.length < 2 || query.length > 80) {
      return addCors(json({ error: "club_search_query_invalid" }, 400), request, allowedOrigins);
    }
    let ownClubId: string | null;
    try {
      ownClubId = await workerOwnedClubId(supabase, userId);
    } catch (error) {
      logSupabaseError("miniapp.club_search.ownership", error);
      return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins);
    }
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const safeQuery = query.replace(/[%_]/g, "");
    const searches = await Promise.all([
      uuidPattern.test(query)
        ? supabase.from("clubs").select("id,name,slug,city").eq("is_test", false).eq("id", query).limit(5)
        : supabase.from("clubs").select("id,name,slug,city").eq("is_test", false).ilike("name", `%${safeQuery}%`).limit(10),
      supabase.from("clubs").select("id,name,slug,city").eq("is_test", false).ilike("slug", `%${safeQuery}%`).limit(10),
    ]);
    const searchError = searches.find((result: any) => result.error)?.error;
    if (searchError) {
      logSupabaseError("miniapp.club_search", searchError);
      return addCors(json({ error: "club_search_failed" }, 500), request, allowedOrigins);
    }
    const unique = new Map<string, any>();
    for (const result of searches) {
      for (const club of result.data ?? []) {
        if (club.id !== ownClubId) unique.set(club.id, club);
      }
    }
    return addCors(json({ clubs: [...unique.values()].slice(0, 10) }), request, allowedOrigins);
  }

  if (method === "GET" && path === "/clubs/me/friendlies") {
    let clubId: string | null;
    try {
      clubId = await workerOwnedClubId(supabase, userId);
    } catch (error) {
      logSupabaseError("miniapp.friendlies.ownership", error);
      return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins);
    }
    if (!clubId) return addCors(json({ error: "club_not_found" }, 404), request, allowedOrigins);
    const { data: requests, error } = await supabase.from("friendly_match_requests")
      .select("id,requester_user_id,requester_club_id,opponent_club_id,mode,kickoff_at,status,match_id,responded_at,created_at")
      .or(`requester_club_id.eq.${clubId},opponent_club_id.eq.${clubId}`)
      .order("created_at", { ascending: false }).limit(40);
    if (error) {
      logSupabaseError("miniapp.friendlies.list", error);
      return addCors(json({ error: "friendly_requests_load_failed" }, 500), request, allowedOrigins);
    }
    const clubIds = [...new Set((requests ?? []).flatMap((item: any) => [item.requester_club_id, item.opponent_club_id]))];
    const { data: clubs, error: clubsError } = clubIds.length
      ? await supabase.from("clubs").select("id,name,slug").in("id", clubIds)
      : { data: [], error: null };
    if (clubsError) {
      logSupabaseError("miniapp.friendlies.club_names", clubsError);
      return addCors(json({ error: "friendly_club_names_load_failed" }, 500), request, allowedOrigins);
    }
    const clubMap = new Map((clubs ?? []).map((club: any) => [club.id, club]));
    return addCors(json({
      clubId,
      requests: (requests ?? []).map((item: any) => ({
        ...item,
        requesterClubName: (clubMap.get(item.requester_club_id) as any)?.name ?? "باشگاه",
        opponentClubName: (clubMap.get(item.opponent_club_id) as any)?.name ?? "باشگاه",
        direction: item.requester_club_id === clubId ? "outgoing" : "incoming",
      })),
    }), request, allowedOrigins);
  }

  if (method === "POST" && path === "/clubs/me/friendlies") {
    let payload: unknown;
    try { payload = await request.json(); } catch { payload = null; }
    if (!isRecord(payload)) return addCors(json({ error: "friendly_request_input_invalid" }, 400), request, allowedOrigins);
    let clubId: string | null;
    try {
      clubId = await workerOwnedClubId(supabase, userId);
    } catch (error) {
      logSupabaseError("miniapp.friendlies.ownership", error);
      return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins);
    }
    if (!clubId) return addCors(json({ error: "club_not_found" }, 404), request, allowedOrigins);
    const mode = payload.mode;
    if (mode !== "immediate" && mode !== "scheduled") {
      return addCors(json({ error: "friendly_mode_invalid" }, 400), request, allowedOrigins);
    }
    let opponentClubId = typeof payload.opponentClubId === "string" ? payload.opponentClubId : "";
    if (!opponentClubId && typeof payload.opponentQuery === "string") {
      const query = payload.opponentQuery.trim();
      if (query.length < 2 || query.length > 80) return addCors(json({ error: "club_search_query_invalid" }, 400), request, allowedOrigins);
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const safeQuery = query.replace(/[%_]/g, "");
      const { data: found, error: searchError } = uuidPattern.test(query)
        ? await supabase.from("clubs").select("id,name").eq("id", query).eq("is_test", false).limit(2)
        : await supabase.from("clubs").select("id,name").eq("is_test", false).ilike("name", `%${safeQuery}%`).limit(2);
      if (searchError) {
        logSupabaseError("miniapp.friendlies.opponent_search", searchError);
        return addCors(json({ error: "club_search_failed" }, 500), request, allowedOrigins);
      }
      if (!found?.length) return addCors(json({ error: "friendly_opponent_not_found" }, 404), request, allowedOrigins);
      if (found.length > 1) return addCors(json({ error: "club_search_ambiguous", clubs: found }), request, allowedOrigins);
      opponentClubId = found[0]!.id;
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(opponentClubId)) {
      return addCors(json({ error: "friendly_opponent_invalid" }, 400), request, allowedOrigins);
    }
    const { data: opponent, error: opponentError } = await supabase.from("clubs")
      .select("id").eq("id", opponentClubId).eq("is_test", false).maybeSingle();
    if (opponentError) {
      logSupabaseError("miniapp.friendlies.opponent", opponentError);
      return addCors(json({ error: "friendly_opponent_lookup_failed" }, 500), request, allowedOrigins);
    }
    if (!opponent || opponentClubId === clubId) return addCors(json({ error: "friendly_opponent_not_found" }, 404), request, allowedOrigins);

    let kickoffAt: string | null = null;
    if (mode === "scheduled") {
      const timestamp = typeof payload.kickoffAt === "string" ? Date.parse(payload.kickoffAt) : Number.NaN;
      if (!Number.isFinite(timestamp) || timestamp < Date.now() + 5 * 60_000 || timestamp > Date.now() + 30 * 86400_000) {
        return addCors(json({ error: "friendly_kickoff_invalid" }, 400), request, allowedOrigins);
      }
      kickoffAt = new Date(timestamp).toISOString();
    }
    const { data, error } = await supabase.rpc("create_friendly_match_request", {
      p_user_id: userId, p_opponent_club_id: opponentClubId, p_mode: mode, p_kickoff_at: kickoffAt,
    });
    if (error) {
      logSupabaseError("miniapp.friendlies.create", error);
      if (error.code === "23505" || error.message.includes("friendly_daily_limit_reached")) {
        return addCors(json({ error: "friendly_daily_limit_reached" }, 409), request, allowedOrigins);
      }
      if (error.code === "P0002") return addCors(json({ error: error.message }, 404), request, allowedOrigins);
      if (error.code === "22023") return addCors(json({ error: error.message }, 400), request, allowedOrigins);
      if (error.code === "42501") return addCors(json({ error: error.message }, 403), request, allowedOrigins);
      return addCors(json({ error: "friendly_request_create_failed" }, 500), request, allowedOrigins);
    }
    return addCors(json({ request: data }, 201), request, allowedOrigins);
  }

  if (method === "POST" && friendlyResponseMatch) {
    let payload: unknown;
    try { payload = await request.json(); } catch { payload = null; }
    if (!isRecord(payload) || typeof payload.accept !== "boolean") {
      return addCors(json({ error: "friendly_response_invalid" }, 400), request, allowedOrigins);
    }
    const requestId = friendlyResponseMatch[1]!;
    const { data, error } = await supabase.rpc("respond_friendly_match_request", {
      p_request_id: requestId, p_user_id: userId, p_accept: payload.accept,
    });
    if (error) {
      logSupabaseError("miniapp.friendlies.respond", error);
      if (error.code === "P0002") return addCors(json({ error: error.message }, 404), request, allowedOrigins);
      if (error.code === "42501") return addCors(json({ error: "friendly_response_not_authorized" }, 403), request, allowedOrigins);
      if (error.message.includes("friendly_daily_limit_reached")) return addCors(json({ error: "friendly_daily_limit_reached" }, 409), request, allowedOrigins);
      if (error.code === "22023" || error.code === "23505") return addCors(json({ error: error.message }, 409), request, allowedOrigins);
      return addCors(json({ error: "friendly_response_failed" }, 500), request, allowedOrigins);
    }
    const result = data as Record<string, unknown>;
    let resolved: unknown = null;
    if (result.immediate === true && typeof result.matchId === "string") {
      const resolution = await supabase.rpc("resolve_match", { p_match_id: result.matchId });
      if (!resolution.error) resolved = resolution.data;
      else logSupabaseError("miniapp.friendlies.immediate_resolution_deferred", resolution.error);
    }
    return addCors(json({ result, match: resolved, resolutionPending: result.immediate === true && !resolved }), request, allowedOrigins);
  }

  if (method === "GET" && matchSimulationMatch) {
    const matchId = matchSimulationMatch[1]!;
    const { data: match, error: matchError } = await supabase.from("matches")
      .select("id,competition_id,home_club_id,away_club_id,kickoff_at,status,home_score,away_score,match_data")
      .eq("id", matchId).maybeSingle();
    if (matchError) {
      logSupabaseError("miniapp.match_simulation.match", matchError);
      return addCors(json({ error: "match_simulation_load_failed" }, 500), request, allowedOrigins);
    }
    if (!match) return addCors(json({ error: "match_not_found" }, 404), request, allowedOrigins);
    const { data: membership, error: membershipError } = await supabase.from("club_memberships")
      .select("club_id").eq("user_id", userId).eq("role", "owner")
      .in("club_id", [match.home_club_id, match.away_club_id]).limit(1).maybeSingle();
    if (membershipError) {
      logSupabaseError("miniapp.match_simulation.ownership", membershipError);
      return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins);
    }
    if (!membership) return addCors(json({ error: "match_not_owned" }, 403), request, allowedOrigins);
    if (match.status !== "completed") return addCors(json({ error: "match_not_completed" }, 409), request, allowedOrigins);
    const [home, away, competition] = await Promise.all([
      supabase.from("clubs").select("name").eq("id", match.home_club_id).maybeSingle(),
      supabase.from("clubs").select("name").eq("id", match.away_club_id).maybeSingle(),
      match.competition_id
        ? supabase.from("competitions").select("name,competition_type,season").eq("id", match.competition_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    if (home.error || away.error || competition.error) {
      logSupabaseError("miniapp.match_simulation.metadata", home.error ?? away.error ?? competition.error);
      return addCors(json({ error: "match_simulation_metadata_failed" }, 500), request, allowedOrigins);
    }
    const matchData = (match.match_data ?? {}) as Record<string, unknown>;
    return addCors(json({
      match: {
        id: match.id, status: match.status, kickoffAt: match.kickoff_at,
        homeScore: match.home_score, awayScore: match.away_score,
        homeName: home.data?.name ?? "میزبان", awayName: away.data?.name ?? "میهمان",
        competition: competition.data,
        simulation: (matchData.simulation as Record<string, unknown> | undefined) ?? null,
      },
    }), request, allowedOrigins);
  }

  const groupMatch = path.match(/^\/groups\/(-?\d+)\/(games|wallet|missions|local-league)(?:\/([^/]+))?(?:\/([^/]+))?$/);
  if (groupMatch) {
    const chatId = Number(groupMatch[1]);
    const resource = groupMatch[2] ?? "";
    const resourceId = groupMatch[3] ?? "";
    const action = groupMatch[4] ?? "";
    if (!Number.isSafeInteger(chatId)) return addCors(json({ error: "telegram_chat_id_invalid" }, 400), request, allowedOrigins);
    const { data: user, error: userError } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (userError) { logSupabaseError("group_api.user", userError); return addCors(json({ error: "game_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "game_user_not_found" }, 404), request, allowedOrigins);
    const permission = await workerTelegramMember(botToken, chatId, Number(user.telegram_user_id));
    if (!permission.ok) return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    const getOwnedClub = async () => {
      const { data, error } = await supabase.from("club_memberships").select("club_id").eq("user_id", userId).eq("role", "owner").maybeSingle();
      if (error) throw error;
      return data?.club_id ?? null;
    };
    const verifyGame = async (gameId: string) => {
      const { data, error } = await supabase.from("group_games").select("id").eq("id", gameId).eq("telegram_chat_id", chatId).maybeSingle();
      if (error) throw error;
      return Boolean(data);
    };
    if (method === "GET" && resource === "games" && !resourceId) {
      const [games, wallet, missionDefs] = await Promise.all([
        supabase.from("group_games").select("id,telegram_chat_id,game_type,title,created_by_user_id,entry_fee,prize_pool,max_participants,status,current_round,deadline_at,winner_user_id,created_at")
          .eq("telegram_chat_id", chatId).in("status", ["open","active","completed"]).order("created_at", { ascending: false }).limit(30),
        supabase.from("group_wallets").select("balance").eq("telegram_chat_id", chatId).eq("user_id", userId).maybeSingle(),
        supabase.from("group_mission_definitions").select("id,title,description,cadence,scope,event_type,target_count,reward_coins").eq("active", true).order("cadence"),
      ]);
      const failed = [games, wallet, missionDefs].find((item) => item.error);
      if (failed?.error) { logSupabaseError("group_api.overview", failed.error); return addCors(json({ error: "group_games_load_failed" }, 500), request, allowedOrigins); }
      const ids = (games.data ?? []).map((game: any) => game.id);
      let rows: any[] = [];
      if (ids.length) {
        const result = await supabase.from("group_game_participants").select("game_id,user_id,score,status,formation").in("game_id", ids);
        if (result.error) return addCors(json({ error: "group_game_participants_load_failed" }, 500), request, allowedOrigins);
        rows = result.data ?? [];
      }
      const resultGames = (games.data ?? []).map((game: any) => ({
        ...game, participants: rows.filter((row) => row.game_id === game.id).map((row) =>
          game.game_type === "cards" && game.status === "active" && row.user_id !== userId ? { ...row, score: 0 } : row),
        isCreator: game.created_by_user_id === userId,
      }));
      return addCors(json({ games: resultGames, walletBalance: wallet.data?.balance ?? 0, missions: missionDefs.data ?? [] }), request, allowedOrigins);
    }
    if (method === "GET" && resource === "wallet") {
      const [wallet, transactions] = await Promise.all([
        supabase.from("group_wallets").select("balance").eq("telegram_chat_id", chatId).eq("user_id", userId).maybeSingle(),
        supabase.from("group_currency_transactions").select("id,amount,balance_after,reason,created_at").eq("telegram_chat_id", chatId).eq("user_id", userId).order("created_at", { ascending: false }).limit(30),
      ]);
      if (wallet.error || transactions.error) return addCors(json({ error: "group_wallet_load_failed" }, 500), request, allowedOrigins);
      return addCors(json({ balance: wallet.data?.balance ?? 0, transactions: transactions.data ?? [] }), request, allowedOrigins);
    }
    if (method === "GET" && resource === "missions") {
      const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).map((part) => [part.type, part.value]));
      const week = new Date(Date.UTC(Number(parts.year), Number(parts.month)-1, Number(parts.day)));
      week.setUTCDate(week.getUTCDate()-((week.getUTCDay()+6)%7));
      const periods: Record<string,string> = { daily: `${parts.year}-${parts.month}-${parts.day}`, weekly: week.toISOString().slice(0,10), monthly: `${parts.year}-${parts.month}`, collective: "all-time" };
      const [defs, progress, claims, wallet] = await Promise.all([
        supabase.from("group_mission_definitions").select("id,title,description,cadence,scope,event_type,target_count,reward_coins").eq("active", true),
        supabase.from("group_mission_progress").select("mission_id,period_key,subject_key,progress,claimed_at").eq("telegram_chat_id", chatId),
        supabase.from("group_mission_claims").select("mission_id,period_key,claimed_at").eq("telegram_chat_id", chatId).eq("user_id", userId),
        supabase.from("group_wallets").select("balance").eq("telegram_chat_id", chatId).eq("user_id", userId).maybeSingle(),
      ]);
      if ([defs,progress,claims,wallet].some((item) => item.error)) return addCors(json({ error: "group_missions_progress_load_failed" }, 500), request, allowedOrigins);
      const missions = (defs.data ?? []).map((mission: any) => {
        const periodKey = periods[mission.cadence] ?? "all-time";
        const subjectKey = mission.scope === "group" ? "group" : userId;
        const row = (progress.data ?? []).find((item: any) => item.mission_id === mission.id && item.period_key === periodKey && item.subject_key === subjectKey);
        const claim = (claims.data ?? []).find((item: any) => item.mission_id === mission.id && item.period_key === periodKey);
        return { ...mission, progress: row?.progress ?? 0, claimedAt: claim?.claimed_at ?? null, periodKey };
      });
      return addCors(json({ missions, walletBalance: wallet.data?.balance ?? 0 }), request, allowedOrigins);
    }
    if (method === "GET" && resource === "local-league") {
      const { data: linked, error: linkedError } = await supabase.from("telegram_game_groups").select("telegram_chat_id").eq("telegram_chat_id", chatId).maybeSingle();
      if (linkedError) return addCors(json({ error: "telegram_group_lookup_failed" }, 500), request, allowedOrigins);
      if (!linked) return addCors(json({ league: null, entries: [], standings: [], isAdmin: permission.admin, currentUserId: userId, groupLinked: false }), request, allowedOrigins);
      const { data: league, error: leagueError } = await supabase.from("group_local_leagues").select("telegram_chat_id,enabled,activated_by_user_id,activated_at,competition_id,format,status,registration_deadline_at,started_at,cancelled_at").eq("telegram_chat_id", chatId).maybeSingle();
      if (leagueError) return addCors(json({ error: "local_league_load_failed" }, 500), request, allowedOrigins);
      if (!league) return addCors(json({ league: null, entries: [], standings: [], isAdmin: permission.admin, currentUserId: userId, groupLinked: true }), request, allowedOrigins);
      const [entries, standings, upcomingMatches, recentResults, bracket, topPlayers, rewards, treasury] = await Promise.all([
        supabase.from("group_local_league_entries").select("user_id,club_id,joined_at,club:clubs(name,slug)").eq("telegram_chat_id", chatId).order("joined_at"),
        league.competition_id ? supabase.from("competition_entries").select("club_id,points,played,wins,draws,losses,goals_for,goals_against,club:clubs(name,slug)").eq("competition_id", league.competition_id).order("points", { ascending: false }).order("goals_for", { ascending: false }).order("goals_against", { ascending: true }) : Promise.resolve({ data: [], error: null }),
        league.competition_id ? supabase.from("matches").select("id,competition_round,kickoff_at,status,home_score,away_score,home_club_id,away_club_id,home:clubs!matches_home_club_id_fkey(name),away:clubs!matches_away_club_id_fkey(name)").eq("competition_id", league.competition_id).in("status", ["scheduled","live"]).order("kickoff_at", { ascending: true }).limit(24) : Promise.resolve({ data: [], error: null }),
        league.competition_id ? supabase.from("matches").select("id,competition_round,kickoff_at,status,home_score,away_score,home_club_id,away_club_id,home:clubs!matches_home_club_id_fkey(name),away:clubs!matches_away_club_id_fkey(name)").eq("competition_id", league.competition_id).eq("status", "completed").order("kickoff_at", { ascending: false }).limit(12) : Promise.resolve({ data: [], error: null }),
        league.competition_id ? supabase.from("group_local_league_bracket_slots").select("round_no,match_no,home_club_id,away_club_id,match_id,winner_club_id,resolved,kickoff_at,home:clubs!group_local_league_bracket_slots_home_club_id_fkey(name),away:clubs!group_local_league_bracket_slots_away_club_id_fkey(name),winner:clubs!group_local_league_bracket_slots_winner_club_id_fkey(name)").eq("competition_id", league.competition_id).order("round_no").order("match_no") : Promise.resolve({ data: [], error: null }),
        league.competition_id ? supabase.from("group_local_league_player_stats").select("player_id,club_id,user_id,appearances,goals,rating_total,player_of_match_count,player:players(full_name,position),club:clubs(name,slug)").eq("competition_id", league.competition_id).order("goals", { ascending: false }).order("rating_total", { ascending: false }).limit(10) : Promise.resolve({ data: [], error: null }),
        league.competition_id ? supabase.from("group_local_league_rewards").select("id,user_id,club_id,player_id,reward_type,group_currency,coins,created_at,club:clubs(name,slug),player:players(full_name)").eq("competition_id", league.competition_id).order("created_at", { ascending: false }).limit(20) : Promise.resolve({ data: [], error: null }),
        supabase.from("group_local_league_treasuries").select("balance,total_earned,updated_at").eq("telegram_chat_id", chatId).maybeSingle(),
      ]);
      const failed = [entries,standings,upcomingMatches,recentResults,bracket,topPlayers,rewards,treasury].find((item:any) => item.error);
      if (failed) { logSupabaseError("group.local_league.dashboard", failed.error); return addCors(json({ error: "local_league_entries_load_failed" }, 500), request, allowedOrigins); }
      const playerRows = topPlayers.data ?? [];
      const rankedPlayers = [...playerRows].sort((a: any,b: any) =>
        (Number(b.rating_total)/Math.max(1,Number(b.appearances))) - (Number(a.rating_total)/Math.max(1,Number(a.appearances))) ||
        Number(b.player_of_match_count)-Number(a.player_of_match_count) || Number(b.goals)-Number(a.goals)
      ).slice(0,10);
      const rankedScorers = [...playerRows].sort((a: any,b: any) =>
        Number(b.goals)-Number(a.goals) ||
        (Number(b.rating_total)/Math.max(1,Number(b.appearances))) - (Number(a.rating_total)/Math.max(1,Number(a.appearances)))
      ).slice(0,10);
      return addCors(json({
        league, entries: entries.data ?? [], standings: standings.data ?? [],
        upcomingMatches: upcomingMatches.data ?? [], recentResults: recentResults.data ?? [],
        bracket: bracket.data ?? [], topPlayers: rankedPlayers, topScorers: rankedScorers, rewards: rewards.data ?? [],
        treasury: treasury.data ?? null, isAdmin: permission.admin, currentUserId: userId, groupLinked: true
      }), request, allowedOrigins);
    }
    if (method === "GET" && resource === "games" && resourceId) {
      if (!await verifyGame(resourceId)) return addCors(json({ error: "group_game_not_found" }, 404), request, allowedOrigins);
      const [gameResult, participantsResult] = await Promise.all([
        supabase.from("group_games").select("id,telegram_chat_id,game_type,title,created_by_user_id,entry_fee,prize_pool,max_participants,status,current_round,deadline_at,winner_user_id,state,settings,created_at").eq("id", resourceId).single(),
        supabase.from("group_game_participants").select("user_id,club_id,formation,score,status,picks,joined_at").eq("game_id", resourceId).order("joined_at"),
      ]);
      if (gameResult.error || participantsResult.error) return addCors(json({ error: "group_game_load_failed" }, 500), request, allowedOrigins);
      const game = gameResult.data;
      const participants = participantsResult.data ?? [];
      return addCors(json({
        game: { ...game, state: safeWorkerGroupGameState(game, userId) },
        participants: participants.map((participant: any) => ({ ...participant,
          score: game.game_type === "cards" && game.status === "active" && participant.user_id !== userId ? 0 : participant.score,
          picks: game.status === "completed" && ["draft","cards"].includes(game.game_type) ? participant.picks : [],
          isMe: participant.user_id === userId,
        })),
        isCreator: game.created_by_user_id === userId,
        isParticipant: participants.some((participant: any) => participant.user_id === userId),
        currentUserId: userId,
      }), request, allowedOrigins);
    }

    if (method === "POST") {
      let payload: any = {};
      try { payload = await request.json(); } catch { return addCors(json({ error: "request_body_invalid" }, 400), request, allowedOrigins); }
      const clubId = await getOwnedClub();
      const gameId = resource === "games" ? resourceId : "";
      if (resource === "games" && gameId && !await verifyGame(gameId)) return addCors(json({ error: "group_game_not_found" }, 404), request, allowedOrigins);
      if (resource === "games" && gameId && action === "join") {
        if (!clubId) return addCors(json({ error: "club_required_before_group_game" }, 409), request, allowedOrigins);
        const formation = payload.formation ?? "1-2-1";
        if (!["1-1-2","1-2-1","2-1-1","2-2"].includes(formation)) return addCors(json({ error: "group_formation_invalid" }, 400), request, allowedOrigins);
        const { data, error } = await supabase.rpc("join_group_game", { p_game_id: gameId, p_user_id: userId, p_club_id: clubId, p_formation: formation });
        if (error) return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
        return addCors(json(data), request, allowedOrigins);
      }
      if (resource === "games" && gameId && action === "cancel") {
        const { data, error } = await supabase.rpc("cancel_group_game", { p_game_id: gameId, p_actor_user_id: userId });
        if (error) return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
        return addCors(json(data), request, allowedOrigins);
      }
      if (resource === "games" && gameId && action === "start") {
        const { error } = await supabase.rpc("start_group_game", { p_game_id: gameId, p_actor_user_id: userId });
        if (error) return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
        return addCors(json({ started: true }), request, allowedOrigins);
      }
      if (resource === "games" && gameId && action === "draft-pick") {
        if (typeof payload.cardId !== "string" || payload.cardId.length > 80) return addCors(json({ error: "draft_card_invalid" }, 400), request, allowedOrigins);
        const { data, error } = await supabase.rpc("pick_group_draft_player", { p_game_id: gameId, p_user_id: userId, p_card_id: payload.cardId, p_auto: false });
        if (error) return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
        return addCors(json(data), request, allowedOrigins);
      }
      if (resource === "games" && gameId && action === "action") {
        const { data, error } = await supabase.rpc("submit_group_game_action", { p_game_id: gameId, p_user_id: userId, p_action: payload, p_auto: false });
        if (error) return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
        return addCors(json(data), request, allowedOrigins);
      }
      if (resource === "games" && gameId && action === "hint") {
        const { data, error } = await supabase.rpc("reveal_group_guess_hint", { p_game_id: gameId, p_user_id: userId });
        if (error) return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
        return addCors(json({ clueLevel: data }), request, allowedOrigins);
      }
      if (resource === "missions" && resourceId && action === "claim") {
        const { data, error } = await supabase.rpc("claim_group_mission", { p_chat_id: chatId, p_user_id: userId, p_mission_id: resourceId });
        if (error) return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : error.code === "42501" ? 403 : 409), request, allowedOrigins);
        return addCors(json(data), request, allowedOrigins);
      }
      if (resource === "local-league" && ["activate","join","disable"].includes(resourceId)) {
        if (["activate","disable"].includes(resourceId) && !permission.admin) return addCors(json({ error: "telegram_group_admin_required" }, 403), request, allowedOrigins);
        const linked = await supabase.from("telegram_game_groups").select("telegram_chat_id").eq("telegram_chat_id", chatId).maybeSingle();
        if (linked.error || !linked.data) return addCors(json({ error: "telegram_group_not_linked" }, linked.error ? 500 : 404), request, allowedOrigins);
        if (resourceId === "activate") {
          const { data, error } = await supabase.rpc("activate_group_local_league", { p_chat_id: chatId, p_actor_user_id: userId, p_format: payload.format === "knockout" ? "knockout" : "round_robin" });
          if (error) return addCors(json({ error: error.message }, error.code === "23505" ? 409 : 500), request, allowedOrigins);
          if (botToken) {
            try {
              const meResponse = await fetch("https://api.telegram.org/bot" + botToken + "/getMe");
              const meBody = await meResponse.json() as { ok?: boolean; result?: { username?: string } };
              const username = meBody.result?.username;
              if (meBody.ok && username) {
                const joinUrl = "https://t.me/" + username + "?start=" + encodeURIComponent("league_" + chatId);
                await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    chat_id: chatId,
                    text: "🏆 لیگ محلی این گروه ایجاد شد!\nنوع لیگ: " + (payload.format === "knockout" ? "حذفی" : "دوره‌ای") + "\nمهلت ثبت‌نام: ۲۴ ساعت\nحداقل شرکت‌کننده: ۴ باشگاه\nزمان مسابقات: هر شب ساعت ۲۳:۰۰\n\nهر عضو گروه که مالک باشگاه در یازده باشد می‌تواند ثبت‌نام کند.",
                    reply_markup: { inline_keyboard: [[{ text: "⚽ ورود به لیگ محلی", url: joinUrl }]] }
                  })
                });
              }
            } catch (notifyError) { console.error("[local-league] group announcement failed", notifyError); }
          }
          return addCors(json({ league: data }), request, allowedOrigins);
        }
        if (resourceId === "join") {
          if (!clubId) return addCors(json({ error: "club_required_before_local_league" }, 409), request, allowedOrigins);
          const { data, error } = await supabase.rpc("join_group_local_league", { p_chat_id: chatId, p_user_id: userId, p_club_id: clubId });
          if (error) return addCors(json({ error: error.message }, error.code === "42501" ? 403 : 409), request, allowedOrigins);
          return addCors(json(data), request, allowedOrigins);
        }
        if (resourceId === "start") {
          const { data, error } = await supabase.rpc("start_group_local_league", { p_chat_id: chatId });
          if (error) return addCors(json({ error: error.message }, error.code === "P0002" ? 404 : 409), request, allowedOrigins);
          return addCors(json({ started: true, competitionId: data }), request, allowedOrigins);
        }
        const { data, error } = await supabase.from("group_local_leagues").update({ enabled: false, status: "cancelled", cancelled_at: new Date().toISOString() }).eq("telegram_chat_id", chatId).eq("status", "registration").is("competition_id", null).select("telegram_chat_id,enabled,competition_id,status").maybeSingle();
        if (error || !data) return addCors(json({ error: "local_league_already_started_or_not_configured" }, 409), request, allowedOrigins);
        return addCors(json({ league: data }), request, allowedOrigins);
      }
      return addCors(json({ error: "group_route_not_found" }, 404), request, allowedOrigins);
    }
    return addCors(json({ error: "group_route_not_found" }, 404), request, allowedOrigins);
  }

  try {
    if (method === "GET" && path === "/clubs/me") {
      const { data: membership, error: membershipError } = await supabase.from("club_memberships")
        .select("club_id, role").eq("user_id", userId).eq("role", "owner").maybeSingle();
      if (membershipError) {
        logSupabaseError("miniapp.club_me.membership", membershipError);
        return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins);
      }
      if (!membership) return addCors(json({ club: null }), request, allowedOrigins);
      const [club, economy, tactics] = await Promise.all([
        supabase.from("clubs").select("id,name,slug,logo_url,country_code,city,founded_at,level,reputation,created_at").eq("id", membership.club_id).single(),
        supabase.from("club_economy").select("balance").eq("club_id", membership.club_id).single(),
        supabase.from("club_tactics").select("formation,mentality,tempo,pressing").eq("club_id", membership.club_id).single(),
      ]);
      if (club.error || economy.error || tactics.error) {
        if (club.error) logSupabaseError("miniapp.club_me.club", club.error);
        if (economy.error) logSupabaseError("miniapp.club_me.economy", economy.error);
        if (tactics.error) logSupabaseError("miniapp.club_me.tactics", tactics.error);
        return addCors(json({ error: "club_profile_load_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ club: { ...club.data, role: membership.role, economy: economy.data, tactics: tactics.data } }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs") {
      const existingClubId = await workerOwnedClubId(supabase, userId);
      if (existingClubId) return addCors(json({ error: "club_already_exists", clubId: existingClubId }, 409), request, allowedOrigins);
      let body: unknown;
      try { body = await request.json(); } catch { return addCors(json({ error: "club_name_or_slug_invalid" }, 400), request, allowedOrigins); }
      if (!isRecord(body)) return addCors(json({ error: "club_name_or_slug_invalid" }, 400), request, allowedOrigins);
      const { name, slug, logoUrl, countryCode, city } = body;
      if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 60 ||
          typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{2,39}$/i.test(slug) ||
          (logoUrl !== undefined && (typeof logoUrl !== "string" || logoUrl.length > 2048)) ||
          (countryCode !== undefined && (typeof countryCode !== "string" || !/^[A-Za-z]{2}$/.test(countryCode))) ||
          (city !== undefined && (typeof city !== "string" || city.trim().length > 100))) {
        return addCors(json({ error: "club_name_or_slug_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("create_club_for_user", {
        p_user_id: userId, p_name: name.trim(), p_slug: slug.toLowerCase(),
        p_logo_url: logoUrl ?? null, p_country_code: countryCode?.toUpperCase() ?? null, p_city: city?.trim() ?? null,
      });
      if (error) {
        logSupabaseError("miniapp.club_create", error);
        if (error.code === "23505") return addCors(json({ error: "club_conflict_or_already_owned" }, 409), request, allowedOrigins);
        if (error.code === "22023") return addCors(json({ error: "club_input_invalid" }, 400), request, allowedOrigins);
        return addCors(json({ error: "club_creation_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ clubId: data }, 201), request, allowedOrigins);
    }

    const clubId = await workerOwnedClubId(supabase, userId);
    if (!clubId) return addCors(json({ error: "club_not_found" }, 404), request, allowedOrigins);

    if (method === "GET" && path === "/clubs/me/league") {
      const { data, error } = await supabase.rpc("get_pyramid_league_dashboard", { p_club_id: clubId });
      if (error) { logSupabaseError("miniapp.league.dashboard", error); return addCors(json({ error: "league_dashboard_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ league: data ?? null }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/league/join") {
      const { data, error } = await supabase.rpc("join_pyramid_league", { p_user_id: userId, p_club_id: clubId });
      if (error) {
        logSupabaseError("miniapp.league.join", error);
        if (error.code === "42501") return addCors(json({ error: "league_club_not_owned" }, 403), request, allowedOrigins);
        if (error.code === "23505") return addCors(json({ error: error.message.includes("already_in_season") ? "league_club_already_in_season" : "league_already_queued" }, 409), request, allowedOrigins);
        return addCors(json({ error: "league_join_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ result: data }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/matches") {
      const { data, error } = await supabase.from("matches")
        .select("id,competition_id,home_club_id,away_club_id,kickoff_at,status,home_score,away_score,competition:competitions(name,competition_type,season)")
        .or("home_club_id.eq." + clubId + ",away_club_id.eq." + clubId)
        .order("kickoff_at", { ascending: false }).limit(30);
      if (error) { logSupabaseError("miniapp.matches", error); return addCors(json({ error: "matches_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ matches: data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/finance") {
      const [economy, ledger] = await Promise.all([
        supabase.from("club_economy").select("balance, updated_at").eq("club_id", clubId).single(),
        supabase.from("ledger_transactions").select("id, reason, created_at, entries:ledger_entries(amount, memo)")
          .eq("club_id", clubId).order("created_at", { ascending: false }).limit(50),
      ]);
      if (economy.error || ledger.error) {
        logSupabaseError("miniapp.club_finance", economy.error ?? ledger.error);
        return addCors(json({ error: "club_finance_load_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ balance: economy.data.balance, updatedAt: economy.data.updated_at, transactions: ledger.data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/missions") {
      const { data, error } = await supabase.from("mission_definitions")
        .select("id,title,description,mission_type,target_count,reward_coins,progress:club_mission_progress(progress,claimed_at)")
        .eq("active", true).eq("progress.club_id", clubId).order("id");
      if (error) { logSupabaseError("miniapp.missions", error); return addCors(json({ error: "missions_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ missions: (data ?? []).map((mission: any) => ({
        ...mission, progress: mission.progress?.[0]?.progress ?? 0, claimedAt: mission.progress?.[0]?.claimed_at ?? null,
      })) }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/academy") {
      const returned = await supabase.rpc("return_due_academy_loans");
      if (returned.error) logSupabaseError("miniapp.academy.return_due", returned.error);
      const intake = await supabase.rpc("refresh_academy_intake", { p_club_id: clubId });
      if (intake.error) { logSupabaseError("miniapp.academy.intake", intake.error); return addCors(json({ error: "academy_intake_failed" }, 500), request, allowedOrigins); }
      const [academy, prospects, offers, loans] = await Promise.all([
        supabase.from("club_academies").select("enabled,academy_level,capacity,last_intake_month").eq("club_id", clubId).maybeSingle(),
        supabase.from("academy_players").select("id,full_name,birth_date,nationality_code,position,potential,current_rating,development,status,created_at,transfer_value,target_club_id,loan_until")
          .eq("club_id", clubId).order("created_at", { ascending: false }).limit(100),
        supabase.from("academy_transfer_listings")
          .select("id,prospect_id,offer_type,asking_price,loan_days,created_at,player:academy_players(id,full_name,position,current_rating,potential,nationality_code),seller:clubs!academy_transfer_listings_seller_club_id_fkey(id,name,slug)")
          .eq("status", "listed").neq("seller_club_id", clubId).order("created_at", { ascending: false }).limit(20),
        supabase.from("academy_player_loans")
          .select("id,prospect_id,lender_club_id,borrower_club_id,ends_at,status,player:academy_players(id,full_name,position,current_rating,potential)")
          .eq("status", "active").or("lender_club_id.eq." + clubId + ",borrower_club_id.eq." + clubId).order("ends_at").limit(20),
      ]);
      const error = academy.error ?? prospects.error ?? offers.error ?? loans.error;
      if (error) {
        if (academy.error) logSupabaseError("miniapp.academy.config", academy.error);
        if (prospects.error) logSupabaseError("miniapp.academy.players", prospects.error);
        if (offers.error) logSupabaseError("miniapp.academy.market", offers.error);
        if (loans.error) logSupabaseError("miniapp.academy.loans", loans.error);
        return addCors(json({ error: "academy_load_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ academy: academy.data ?? { enabled: false, academy_level: 1, capacity: 5, last_intake_month: null },
        intake: intake.data, prospects: prospects.data ?? [], offers: offers.data ?? [], loans: loans.data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/shop") {
      const [catalog, facilities, inventory, packs, economy, club] = await Promise.all([
        supabase.from("shop_catalog").select("item_key,category,title,description,base_price,max_level,effect_profile,required_club_level,upgrade_level_step").eq("active", true).order("category").order("base_price"),
        supabase.from("club_facilities").select("facility_key,level").eq("club_id", clubId),
        supabase.from("club_inventory").select("item_key,quantity").eq("club_id", clubId),
        supabase.from("special_player_packs").select("pack_key,title,price,active").eq("active", true).order("price"),
        supabase.from("club_economy").select("balance").eq("club_id", clubId).single(),
        supabase.from("clubs").select("level,reputation").eq("id", clubId).single(),
      ]);
      const error = catalog.error ?? facilities.error ?? inventory.error ?? packs.error ?? economy.error ?? club.error;
      if (error) { logSupabaseError("miniapp.shop", error); return addCors(json({ error: "shop_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ catalog: catalog.data ?? [], facilities: facilities.data ?? [], inventory: inventory.data ?? [], packs: packs.data ?? [], balance: economy.data.balance, clubLevel: club.data.level, reputation: club.data.reputation }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/special-player-packs") {
      const [packs, economy] = await Promise.all([
        supabase.from("special_player_packs").select("pack_key,title,price,active").eq("active", true).order("price"),
        supabase.from("club_economy").select("balance").eq("club_id", clubId).single(),
      ]);
      if (packs.error || economy.error) { logSupabaseError("miniapp.special_packs", packs.error ?? economy.error); return addCors(json({ error: "special_packs_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ packs: packs.data ?? [], balance: economy.data.balance }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/staff") {
      const { data, error } = await supabase.from("club_staff")
        .select("id,full_name,staff_role,staff_tier,specialty,skill,weekly_wage,signing_fee,generated_source,effect_profile,contract_until,hired_at,released_at")
        .eq("club_id", clubId).order("hired_at", { ascending: false }).limit(100);
      if (error) { logSupabaseError("miniapp.staff", error); return addCors(json({ error: "staff_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ staff: data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/market/free-agents") {
      const { data, error } = await supabase.from("players")
        .select("id,full_name,nationality_code,position,overall,potential,ordinary_tier,player_class,per_match_wage")
        .is("club_id", null).eq("contract_type", "appearance")
        .order("overall", { ascending: false }).limit(100);
      if (error) { logSupabaseError("miniapp.market.free_agents", error); return addCors(json({ error: "free_agents_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ players: data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/market/staff") {
      const { data, error } = await supabase.from("staff_market_listings")
        .select("id,full_name,staff_role,staff_tier,specialty,skill,weekly_wage,signing_fee,effect_profile")
        .eq("status", "available").order("staff_tier", { ascending: false }).order("skill", { ascending: false }).limit(80);
      if (error) { logSupabaseError("miniapp.market.staff", error); return addCors(json({ error: "staff_market_load_failed" }, 500), request, allowedOrigins); }
      const requiredLevel = (tier: string) => tier === "legendary" ? 5 : tier === "professional" ? 3 : 1;
      return addCors(json({ listings: (data ?? []).map((listing: any) => ({ ...listing, required_club_level: requiredLevel(listing.staff_tier) })) }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/transfer-offers") {
      const { data, error } = await supabase.from("transfer_offers")
        .select("id,listing_id,player_id,buyer_club_id,seller_club_id,offer_type,offer_amount,swap_player_id,loan_days,counter_amount,status,created_at,player:players!transfer_offers_player_id_fkey(full_name,position,overall),buyer:clubs!transfer_offers_buyer_club_id_fkey(name),seller:clubs!transfer_offers_seller_club_id_fkey(name),swap_player:players!transfer_offers_swap_player_id_fkey(full_name)")
        .or("buyer_club_id.eq." + clubId + ",seller_club_id.eq." + clubId)
        .order("created_at", { ascending: false }).limit(50);
      if (error) { logSupabaseError("miniapp.transfer_offers", error); return addCors(json({ error: "transfer_offers_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ offers: data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/training-plan") {
      const { data, error } = await supabase.from("club_training_preferences").select("plan").eq("club_id", clubId).maybeSingle();
      if (error) { logSupabaseError("miniapp.training_plan", error); return addCors(json({ error: "training_plan_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ plan: data?.plan ?? "balanced" }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/group-challenges") {
      const { data, error } = await supabase.from("group_challenges")
        .select("id,telegram_chat_id,challenger_club_id,opponent_club_id,match_id,requested_kickoff_at,status,created_at")
        .or("challenger_club_id.eq." + clubId + ",opponent_club_id.eq." + clubId)
        .order("created_at", { ascending: false }).limit(50);
      if (error) { logSupabaseError("miniapp.group_challenges", error); return addCors(json({ error: "group_challenges_list_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ challenges: data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/players") {
      const { data, error } = await supabase.from("players")
        .select("id,full_name,birth_date,nationality_code,position,overall,potential,fitness,morale,contract_until,weekly_wage,contract_type,per_match_wage,player_class,ordinary_tier,release_clause,acquisition_source,squad_slot:club_squad_slots(slot_no)")
        .eq("club_id", clubId).order("overall", { ascending: false }).order("full_name", { ascending: true });
      if (error) { logSupabaseError("miniapp.players", error); return addCors(json({ error: "players_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ players: data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/market") {
      const { data, error } = await supabase.from("transfer_listings")
        .select("id,asking_price,listed_at,expires_at,player:players(id,full_name,position,overall,potential,nationality_code),seller:clubs!transfer_listings_seller_club_id_fkey(id,name,slug)")
        .eq("status", "listed").or("expires_at.is.null,expires_at.gt." + new Date().toISOString())
        .order("listed_at", { ascending: false }).limit(50);
      if (error) { logSupabaseError("miniapp.market", error); return addCors(json({ error: "market_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ listings: data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/transfer-listings") {
      const { data, error } = await supabase.from("transfer_listings").select("id,player_id,asking_price,listed_at,expires_at,status")
        .eq("seller_club_id", clubId).eq("status", "listed").order("listed_at", { ascending: false });
      if (error) { logSupabaseError("miniapp.own_transfer_listings", error); return addCors(json({ error: "transfer_listings_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ listings: data ?? [] }), request, allowedOrigins);
    }

    let body: unknown;
    try { body = await request.json(); } catch { return addCors(json({ error: "request_body_invalid" }, 400), request, allowedOrigins); }
    if (!isRecord(body)) return addCors(json({ error: "request_body_invalid" }, 400), request, allowedOrigins);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    if (method === "POST" && path === "/clubs/me/tactics") {
      const { formation, mentality, tempo, pressing } = body;
      if (formation !== undefined && (typeof formation !== "string" || !/^(4-4-2|4-3-3|4-2-3-1|3-5-2|5-3-2)$/.test(formation))) return addCors(json({ error: "formation_invalid" }, 400), request, allowedOrigins);
      if (mentality !== undefined && (typeof mentality !== "string" || !["very_defensive","defensive","balanced","attacking","very_attacking"].includes(mentality))) return addCors(json({ error: "mentality_invalid" }, 400), request, allowedOrigins);
      if (tempo !== undefined && (typeof tempo !== "string" || !["slow","normal","fast"].includes(tempo))) return addCors(json({ error: "tempo_invalid" }, 400), request, allowedOrigins);
      if (pressing !== undefined && (typeof pressing !== "string" || !["low","standard","high"].includes(pressing))) return addCors(json({ error: "pressing_invalid" }, 400), request, allowedOrigins);
      const { data, error } = await supabase.from("club_tactics").upsert({
        club_id: clubId,
        ...(formation !== undefined ? { formation } : {}),
        ...(mentality !== undefined ? { mentality } : {}),
        ...(tempo !== undefined ? { tempo } : {}),
        ...(pressing !== undefined ? { pressing } : {}),
        updated_at: new Date().toISOString(),
      }).select("formation, mentality, tempo, pressing").single();
      if (error) { logSupabaseError("miniapp.tactics.update", error); return addCors(json({ error: "tactics_update_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ tactics: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/training-plan") {
      const plan = body.plan;
      if (typeof plan !== "string" || !["balanced","development","recovery"].includes(plan)) return addCors(json({ error: "training_plan_invalid" }, 400), request, allowedOrigins);
      const { error } = await supabase.rpc("set_club_training_plan", { p_club_id: clubId, p_plan: plan });
      if (error) { logSupabaseError("miniapp.training_plan.update", error); return addCors(json({ error: "training_plan_update_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ plan }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/lineup") {
      const playerIds = body.playerIds;
      if (!Array.isArray(playerIds) || playerIds.length !== 11 ||
          playerIds.some((id) => typeof id !== "string" || !uuid.test(id)) || new Set(playerIds).size !== 11) {
        return addCors(json({ error: "lineup_requires_11_unique_player_ids" }, 400), request, allowedOrigins);
      }
      const { error } = await supabase.rpc("set_club_lineup", { p_club_id: clubId, p_player_ids: playerIds });
      if (error) {
        if (error.code === "22023") return addCors(json({ error: "lineup_players_invalid_or_not_owned" }, 400), request, allowedOrigins);
        logSupabaseError("miniapp.lineup.update", error);
        return addCors(json({ error: "lineup_update_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ success: true }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/missions/claim") {
      const missionId = body.missionId;
      if (typeof missionId !== "string" || !/^[a-z0-9_]{2,80}$/.test(missionId)) return addCors(json({ error: "mission_id_invalid" }, 400), request, allowedOrigins);
      const { data, error } = await supabase.rpc("claim_club_mission", { p_club_id: clubId, p_mission_id: missionId });
      if (error) {
        if (error.code === "22023") return addCors(json({ error: "mission_incomplete" }, 409), request, allowedOrigins);
        if (error.code === "23505") return addCors(json({ error: "mission_already_claimed" }, 409), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "mission_unavailable" }, 404), request, allowedOrigins);
        logSupabaseError("miniapp.missions.claim", error);
        return addCors(json({ error: "mission_claim_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ claimed: true, reward: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/unions") {
      const { name, tag } = body;
      if (typeof name !== "string" || name.trim().length < 3 || name.trim().length > 60 ||
          typeof tag !== "string" || !/^[a-z0-9]{2,6}$/i.test(tag)) return addCors(json({ error: "union_input_invalid" }, 400), request, allowedOrigins);
      const { data: currentMembership, error: membershipError } = await supabase.from("club_union_members")
        .select("union_id").eq("club_id", clubId).maybeSingle();
      if (membershipError) {
        logSupabaseError("miniapp.unions.membership", membershipError);
        return addCors(json({ error: "union_membership_lookup_failed" }, 500), request, allowedOrigins);
      }
      if (currentMembership) return addCors(json({ error: "club_already_in_union" }, 409), request, allowedOrigins);
      const { data, error } = await supabase.rpc("create_club_union", { p_club_id: clubId, p_name: name.trim(), p_tag: tag.toUpperCase() });
      if (error) {
        if (error.code === "23505") return addCors(json({ error: "union_name_tag_or_membership_conflict" }, 409), request, allowedOrigins);
        logSupabaseError("miniapp.unions.create", error);
        return addCors(json({ error: "union_create_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ unionId: data }, 201), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/unions/join") {
      const unionId = body.unionId;
      if (typeof unionId !== "string" || !/^[0-9a-f-]{36}$/i.test(unionId)) return addCors(json({ error: "union_id_invalid" }, 400), request, allowedOrigins);
      const { error } = await supabase.rpc("join_club_union", { p_club_id: clubId, p_union_id: unionId });
      if (error) {
        if (error.code === "23505") return addCors(json({ error: "club_already_in_union" }, 409), request, allowedOrigins);
        if (error.code === "22023") return addCors(json({ error: "union_full" }, 409), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "union_not_found" }, 404), request, allowedOrigins);
        logSupabaseError("miniapp.unions.join", error);
        return addCors(json({ error: "union_join_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ joined: true }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/players/renew-contract") {
      const { playerId, contractUntil, weeklyWage } = body;
      if (typeof playerId !== "string" || !uuid.test(playerId) ||
          typeof contractUntil !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(contractUntil) ||
          typeof weeklyWage !== "number" || !Number.isSafeInteger(weeklyWage) || weeklyWage < 0 || weeklyWage > 100000000) {
        return addCors(json({ error: "player_contract_input_invalid" }, 400), request, allowedOrigins);
      }
      const { error } = await supabase.rpc("renew_player_contract", { p_club_id: clubId, p_player_id: playerId, p_contract_until: contractUntil, p_weekly_wage: weeklyWage });
      if (error) {
        if (error.code === "22023") return addCors(json({ error: "player_contract_input_invalid" }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "player_not_owned" }, 404), request, allowedOrigins);
        logSupabaseError("miniapp.player_contract.renew", error);
        return addCors(json({ error: "player_contract_renewal_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ renewed: true }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/staff/release") {
      const staffId = body.staffId;
      if (typeof staffId !== "string" || !uuid.test(staffId)) return addCors(json({ error: "staff_id_invalid" }, 400), request, allowedOrigins);
      const { data, error } = await supabase.rpc("release_club_staff", { p_club_id: clubId, p_staff_id: staffId });
      if (error) { logSupabaseError("miniapp.staff.release", error); return addCors(json({ error: "staff_release_failed" }, 500), request, allowedOrigins); }
      if (!data) return addCors(json({ error: "active_staff_not_found" }, 404), request, allowedOrigins);
      return addCors(json({ released: true }), request, allowedOrigins);
    }

    const resolveMatchId = path.match(/^\/clubs\/me\/matches\/([0-9a-f-]{36})\/resolve$/i)?.[1];
    if (method === "POST" && resolveMatchId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(resolveMatchId)) return addCors(json({ error: "match_id_invalid" }, 400), request, allowedOrigins);
      const { data: match, error: matchError } = await supabase.from("matches")
        .select("id, home_club_id, away_club_id, kickoff_at, status").eq("id", resolveMatchId).maybeSingle();
      if (matchError) { logSupabaseError("miniapp.match.resolve.lookup", matchError); return addCors(json({ error: "match_lookup_failed" }, 500), request, allowedOrigins); }
      if (!match) return addCors(json({ error: "match_not_found" }, 404), request, allowedOrigins);
      if (match.home_club_id !== clubId && match.away_club_id !== clubId) return addCors(json({ error: "match_not_owned" }, 403), request, allowedOrigins);
      if (new Date(match.kickoff_at).getTime() > Date.now()) return addCors(json({ error: "match_not_started" }, 409), request, allowedOrigins);
      const { data, error } = await supabase.rpc("resolve_match", { p_match_id: resolveMatchId });
      if (error) {
        if (error.message.includes("match_not_started")) return addCors(json({ error: "match_not_started" }, 409), request, allowedOrigins);
        if (error.message.includes("match_not_resolvable")) return addCors(json({ error: "match_not_resolvable" }, 409), request, allowedOrigins);
        logSupabaseError("miniapp.match.resolve", error);
        return addCors(json({ error: "match_resolution_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ match: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/shop/purchase") {
      const { itemKey, idempotencyKey } = body;
      if (typeof itemKey !== "string" || !/^[a-z0-9_]{2,60}$/.test(itemKey) || typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 1 || idempotencyKey.trim().length > 160) {
        return addCors(json({ error: "shop_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("purchase_club_shop_item", { p_club_id: clubId, p_item_key: itemKey, p_idempotency_key: idempotencyKey.trim() });
      if (error) {
        logSupabaseError("miniapp.shop.purchase", error);
        if (error.code === "22023" && error.message.startsWith("shop_club_level_required:")) {
          const requiredClubLevel = Number(error.message.split(":")[1] ?? 1);
          return addCors(json({ error: "shop_club_level_required", requiredClubLevel }, 403), request, allowedOrigins);
        }
        if (error.code === "22023") return addCors(json({ error: error.message.includes("max_level") ? "shop_facility_max_level" : "shop_insufficient_funds" }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "shop_item_unavailable" }, 404), request, allowedOrigins);
        return addCors(json({ error: "shop_purchase_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ purchase: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/shop/use") {
      const { itemKey, playerId, idempotencyKey } = body;
      if (typeof itemKey !== "string" || !/^[a-z0-9_]{2,60}$/.test(itemKey) ||
          (playerId != null && (typeof playerId !== "string" || !uuid.test(playerId))) ||
          typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 1 || idempotencyKey.trim().length > 160) {
        return addCors(json({ error: "shop_use_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("use_club_shop_item", {
        p_club_id: clubId, p_item_key: itemKey, p_player_id: playerId ?? null, p_idempotency_key: idempotencyKey.trim(),
      });
      if (error) {
        logSupabaseError("miniapp.shop.use", error);
        if (error.code === "P0002") return addCors(json({ error: error.message.includes("scouting_pool_empty") ? "shop_scouting_pool_empty" : "shop_item_empty" }, 404), request, allowedOrigins);
        if (error.code === "22023") return addCors(json({ error: error.message }, 400), request, allowedOrigins);
        return addCors(json({ error: "shop_item_use_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ result: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/special-player-packs/open") {
      const { packKey, idempotencyKey } = body;
      if (typeof packKey !== "string" || !["epic", "legendary", "iconic"].includes(packKey) || typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 1 || idempotencyKey.trim().length > 160) {
        return addCors(json({ error: "special_pack_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("open_special_player_pack", { p_user_id: userId, p_club_id: clubId, p_pack_key: packKey, p_idempotency_key: idempotencyKey.trim() });
      if (error) {
        logSupabaseError("miniapp.special_packs.open", error);
        if (error.code === "22023") return addCors(json({ error: error.message.includes("insufficient_funds") ? "shop_insufficient_funds" : "special_pack_input_invalid" }, 400), request, allowedOrigins);
        if (error.code === "42501") return addCors(json({ error: "club_owner_required" }, 403), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: error.message.includes("pool_empty") ? "special_pack_pool_empty" : "special_pack_unavailable" }, 404), request, allowedOrigins);
        return addCors(json({ error: "special_pack_open_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ opening: Array.isArray(data) ? data[0] : data }), request, allowedOrigins);
    }



    if (method === "POST" && path === "/clubs/me/academy/activate") {
      const { data, error } = await supabase.rpc("activate_club_academy", { p_club_id: clubId });
      if (error) {
        logSupabaseError("miniapp.academy.activate", error);
        if (error.code === "22023") return addCors(json({ error: error.message.includes("club_level") ? "academy_club_level_required" : "academy_insufficient_funds" }, 400), request, allowedOrigins);
        return addCors(json({ error: "academy_activation_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ academy: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/academy/upgrade") {
      const { data, error } = await supabase.rpc("upgrade_club_academy", { p_club_id: clubId });
      if (error) {
        logSupabaseError("miniapp.academy.upgrade", error);
        if (error.code === "22023") return addCors(json({ error: error.message.includes("max_level") ? "academy_max_level" : "academy_insufficient_funds" }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "academy_not_enabled" }, 404), request, allowedOrigins);
        return addCors(json({ error: "academy_upgrade_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ academy: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/academy/offers") {
      const { academyPlayerId, offerType, askingPrice, loanDays } = body;
      if (typeof academyPlayerId !== "string" || !uuid.test(academyPlayerId) ||
          !["sale", "loan"].includes(String(offerType)) || !Number.isSafeInteger(askingPrice) ||
          (askingPrice as number) < 1 || (askingPrice as number) > 1000000000000 ||
          (offerType === "loan" && ![7, 14, 30].includes(Number(loanDays))) ||
          (offerType === "sale" && loanDays != null)) {
        return addCors(json({ error: "academy_offer_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("create_academy_offer", {
        p_club_id: clubId, p_prospect_id: academyPlayerId, p_offer_type: offerType,
        p_asking_price: askingPrice, p_loan_days: offerType === "loan" ? loanDays : null,
      });
      if (error) {
        logSupabaseError("miniapp.academy.offer", error);
        if (error.code === "22023") return addCors(json({ error: error.message }, 400), request, allowedOrigins);
        if (error.code === "23505") return addCors(json({ error: "academy_offer_already_listed" }, 409), request, allowedOrigins);
        return addCors(json({ error: "academy_offer_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ offerId: data }, 201), request, allowedOrigins);
    }

    if (method === "POST" && path === "/market/academy/buy") {
      const listingId = body.listingId;
      if (typeof listingId !== "string" || !uuid.test(listingId)) return addCors(json({ error: "academy_offer_id_invalid" }, 400), request, allowedOrigins);
      const { error } = await supabase.rpc("buy_academy_prospect", { p_buyer_club_id: clubId, p_listing_id: listingId });
      if (error) {
        logSupabaseError("miniapp.academy.buy", error);
        if (error.code === "22023") return addCors(json({ error: error.message }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "academy_offer_not_found" }, 404), request, allowedOrigins);
        return addCors(json({ error: "academy_purchase_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ success: true }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/market/academy/loan") {
      const listingId = body.listingId;
      if (typeof listingId !== "string" || !uuid.test(listingId)) return addCors(json({ error: "academy_offer_id_invalid" }, 400), request, allowedOrigins);
      const { data, error } = await supabase.rpc("accept_academy_loan", { p_borrower_club_id: clubId, p_listing_id: listingId });
      if (error) {
        logSupabaseError("miniapp.academy.loan", error);
        if (error.code === "22023") return addCors(json({ error: error.message }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "academy_offer_not_found" }, 404), request, allowedOrigins);
        return addCors(json({ error: "academy_loan_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ loanId: data }, 201), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/academy/loans/return") {
      const loanId = body.loanId;
      if (typeof loanId !== "string" || !uuid.test(loanId)) return addCors(json({ error: "academy_loan_id_invalid" }, 400), request, allowedOrigins);
      const { error } = await supabase.rpc("return_academy_loan", { p_loan_id: loanId, p_requesting_club_id: clubId });
      if (error) {
        logSupabaseError("miniapp.academy.loan_return", error);
        if (error.code === "22023") return addCors(json({ error: error.message }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "academy_loan_not_found" }, 404), request, allowedOrigins);
        return addCors(json({ error: "academy_loan_return_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ success: true }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/academy/promote") {
      const academyPlayerId = body.academyPlayerId;
      if (typeof academyPlayerId !== "string" || !uuid.test(academyPlayerId)) return addCors(json({ error: "academy_player_id_invalid" }, 400), request, allowedOrigins);
      const { data, error } = await supabase.rpc("promote_academy_player", { p_club_id: clubId, p_academy_player_id: academyPlayerId });
      if (error) {
        logSupabaseError("miniapp.academy.promote", error);
        if (error.code === "22023") return addCors(json({ error: "academy_prospect_unavailable" }, 400), request, allowedOrigins);
        return addCors(json({ error: "academy_promotion_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ playerId: data }, 201), request, allowedOrigins);
    }

    if (method === "POST" && path === "/market/free-agents/sign") {
      const playerId = body.playerId;
      if (typeof playerId !== "string" || !uuid.test(playerId)) return addCors(json({ error: "free_agent_id_invalid" }, 400), request, allowedOrigins);
      const { data, error } = await supabase.rpc("sign_free_agent", { p_club_id: clubId, p_player_id: playerId });
      if (error) {
        logSupabaseError("miniapp.market.free_agent_sign", error);
        if (error.code === "P0002") return addCors(json({ error: "free_agent_unavailable" }, 404), request, allowedOrigins);
        return addCors(json({ error: "free_agent_sign_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ signing: data }), request, allowedOrigins);
    }


    if (method === "POST" && path === "/market/staff/sign") {
      const listingId = body.listingId;
      if (typeof listingId !== "string" || !uuid.test(listingId)) return addCors(json({ error: "staff_market_id_invalid" }, 400), request, allowedOrigins);
      const { data, error } = await supabase.rpc("sign_staff_market_listing", { p_club_id: clubId, p_listing_id: listingId });
      if (error) {
        logSupabaseError("miniapp.market.staff_sign", error);
        if (error.code === "P0002") return addCors(json({ error: "staff_market_listing_unavailable" }, 404), request, allowedOrigins);
        if (error.code === "22023" && error.message.startsWith("staff_club_level_required:")) {
          const requiredClubLevel = Number(error.message.split(":")[1] ?? 1);
          return addCors(json({ error: "staff_club_level_required", requiredClubLevel }, 403), request, allowedOrigins);
        }
        if (error.code === "22023") return addCors(json({ error: "insufficient_funds" }, 400), request, allowedOrigins);
        return addCors(json({ error: "staff_market_sign_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ staffId: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/staff/upgrade") {
      const { staffId, idempotencyKey } = body;
      if (typeof staffId !== "string" || !uuid.test(staffId) ||
          typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 1 || idempotencyKey.trim().length > 160) {
        return addCors(json({ error: "staff_upgrade_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("upgrade_club_staff", {
        p_club_id: clubId, p_staff_id: staffId, p_idempotency_key: idempotencyKey.trim(),
      });
      if (error) {
        logSupabaseError("miniapp.staff.upgrade", error);
        if (error.code === "P0002") return addCors(json({ error: "staff_not_active" }, 404), request, allowedOrigins);
        if (error.code === "22023" && error.message.startsWith("staff_club_level_required:")) {
          const requiredClubLevel = Number(error.message.split(":")[1] ?? 1);
          return addCors(json({ error: "staff_club_level_required", requiredClubLevel }, 403), request, allowedOrigins);
        }
        if (error.code === "22023" && error.message.includes("staff_max_tier")) return addCors(json({ error: "staff_max_tier" }, 400), request, allowedOrigins);
        if (error.code === "22023" && error.message.includes("staff_insufficient_funds")) return addCors(json({ error: "staff_insufficient_funds" }, 400), request, allowedOrigins);
        return addCors(json({ error: "staff_upgrade_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ upgrade: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/market/offers") {
      const { listingId, offerType, offerAmount, swapPlayerId, loanDays } = body;
      if (typeof listingId !== "string" || !uuid.test(listingId) || !["transfer","swap","loan"].includes(String(offerType)) ||
          !Number.isSafeInteger(offerAmount ?? 0) || Number(offerAmount ?? 0)<0 ||
          (swapPlayerId != null && (typeof swapPlayerId !== "string" || !uuid.test(swapPlayerId))) ||
          (loanDays != null && ![7,14,30].includes(Number(loanDays)))) {
        return addCors(json({ error: "transfer_offer_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("create_transfer_offer", {
        p_buyer_club_id: clubId, p_listing_id: listingId, p_offer_type: offerType,
        p_offer_amount: Number(offerAmount ?? 0), p_swap_player_id: swapPlayerId ?? null, p_loan_days: loanDays ?? null,
      });
      if (error) {
        logSupabaseError("miniapp.transfer_offer.create", error);
        if (error.code === "P0002") return addCors(json({ error: "transfer_listing_not_found" }, 404), request, allowedOrigins);
        if (error.code === "22023") return addCors(json({ error: error.message }, 400), request, allowedOrigins);
        return addCors(json({ error: "transfer_offer_create_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ offerId: data }, 201), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/transfer-offers/respond") {
      const { offerId, action, counterAmount } = body;
      if (typeof offerId !== "string" || !uuid.test(offerId) || !["accept","reject","counter"].includes(String(action)) ||
          (action === "counter" && (!Number.isSafeInteger(counterAmount) || Number(counterAmount)<1))) {
        return addCors(json({ error: "transfer_offer_response_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("respond_transfer_offer", {
        p_seller_club_id: clubId, p_offer_id: offerId, p_action: action, p_counter_amount: action === "counter" ? counterAmount : null,
      });
      if (error) {
        logSupabaseError("miniapp.transfer_offer.respond", error);
        if (error.code === "P0002") return addCors(json({ error: "transfer_offer_not_found" }, 404), request, allowedOrigins);
        if (error.code === "42501") return addCors(json({ error: "transfer_offer_not_owned" }, 403), request, allowedOrigins);
        if (error.message.includes("insufficient_funds")) return addCors(json({ error: "insufficient_funds" }, 409), request, allowedOrigins);
        return addCors(json({ error: error.message }, 409), request, allowedOrigins);
      }
      return addCors(json({ result: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/market/offers/accept-counter") {
      const offerId = body.offerId;
      if (typeof offerId !== "string" || !uuid.test(offerId)) return addCors(json({ error: "transfer_offer_id_invalid" }, 400), request, allowedOrigins);
      const { error } = await supabase.rpc("accept_transfer_counter", { p_buyer_club_id: clubId, p_offer_id: offerId });
      if (error) {
        logSupabaseError("miniapp.transfer_offer.accept_counter", error);
        if (error.code === "P0002") return addCors(json({ error: "transfer_counter_unavailable" }, 404), request, allowedOrigins);
        if (error.code === "22023" && error.message.includes("insufficient_funds")) return addCors(json({ error: "insufficient_funds" }, 409), request, allowedOrigins);
        if (error.code === "22023") return addCors(json({ error: error.message }, 409), request, allowedOrigins);
        return addCors(json({ error: "transfer_counter_accept_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ success: true }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/transfer-listings") {
      const { playerId, askingPrice } = body;
      if (typeof playerId !== "string" || !uuid.test(playerId) || !Number.isSafeInteger(askingPrice) || (askingPrice as number) < 1 || (askingPrice as number) > 1000000000000) {
        return addCors(json({ error: "transfer_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("list_player_for_transfer", { p_club_id: clubId, p_player_id: playerId, p_asking_price: askingPrice });
      if (error) {
        logSupabaseError("miniapp.transfer_list", error);
        if (error.code === "22023") return addCors(json({ error: "transfer_player_invalid_or_not_owned" }, 400), request, allowedOrigins);
        if (error.code === "23505") return addCors(json({ error: "transfer_already_listed" }, 409), request, allowedOrigins);
        return addCors(json({ error: "transfer_listing_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ listingId: data }, 201), request, allowedOrigins);
    }

    if (method === "POST" && path === "/market/buy") {
      return addCors(json({ error: "transfer_offer_required" }, 409), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/transfer-listings/withdraw") {
      const listingId = body.listingId;
      if (typeof listingId !== "string" || !uuid.test(listingId)) return addCors(json({ error: "transfer_listing_id_invalid" }, 400), request, allowedOrigins);
      const { error } = await supabase.rpc("withdraw_transfer_listing", { p_club_id: clubId, p_listing_id: listingId });
      if (error) {
        logSupabaseError("miniapp.transfer_withdraw", error);
        if (error.code === "22023") return addCors(json({ error: "transfer_listing_not_owned_or_unavailable" }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "transfer_listing_not_found" }, 404), request, allowedOrigins);
        return addCors(json({ error: "transfer_withdraw_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ success: true }), request, allowedOrigins);
    }
    return addCors(json({ error: "route_not_found" }, 404), request, allowedOrigins);
  } catch (error) {
    console.error("[miniapp-api] native route failed", { path, message: error instanceof Error ? error.message : String(error) });
    return addCors(json({ error: "api_request_failed" }, 500), request, allowedOrigins);
  }
}

async function deliverTelegramOutbox(supabase: any, botToken: string, table: "telegram_notification_outbox" | "pyramid_league_notification_outbox", claimRpc: string): Promise<void> {
  const { data: rows, error } = await supabase.rpc(claimRpc, { p_limit: 50 });
  if (error) { console.error("[league-scheduler] notification claim failed", { table, message: error.message }); return; }
  for (const row of rows ?? []) {
    let sent = false;
    let failure = "telegram_send_failed";
    try {
      const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: row.telegram_user_id, text: row.message_text, disable_web_page_preview: true }),
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; description?: string };
      sent = response.ok && body.ok === true;
      if (!sent) failure = body.description ?? `telegram_http_${response.status}`;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    if (table === "pyramid_league_notification_outbox") {
      const { error: ackError } = await supabase.rpc("finish_pyramid_league_notification", { p_id: row.id, p_sent: sent, p_error: sent ? null : failure });
      if (ackError) console.error("[league-scheduler] league notification acknowledgement failed", { id: row.id, message: ackError.message });
    } else {
      const { error: ackError } = await supabase.rpc("finish_telegram_notification", {
        p_id: row.id,
        p_sent: sent,
        p_error: sent ? null : failure.slice(0, 1000),
      });
      if (ackError) console.error("[league-scheduler] match notification acknowledgement failed", {
        id: row.id,
        sent,
        message: ackError.message,
      });
    }
  }
}

async function runLeagueScheduler(): Promise<void> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!supabaseUrl || !serviceRoleKey) throw new Error("league_scheduler_database_not_configured");
  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data, error } = await supabase.rpc("process_pyramid_league_tick");
  if (error) throw new Error(`league_scheduler_tick_failed: ${error.message}`);
  console.log("[league-scheduler] tick completed", data);
  const { data: localLeagueData, error: localLeagueError } = await supabase.rpc("process_group_local_league_tick");
  if (localLeagueError) throw new Error(`local_league_scheduler_tick_failed: ${localLeagueError.message}`);
  console.log("[local-league-scheduler] tick completed", localLeagueData);
  // This is the deployed API Worker scheduler. The legacy jobs Worker is not part
  // of the current deployment workflow, so draft timeouts must run here as well.
  const { data: expiredGroupGames, error: expiredGroupGamesError } = await supabase.rpc("process_expired_group_games", { p_limit: 50 });
  if (expiredGroupGamesError) throw new Error(`group_game_timeout_tick_failed: ${expiredGroupGamesError.message}`);
  if (expiredGroupGames) console.log("[group-game-scheduler] expired turns processed", expiredGroupGames);
  // Expire temporary user replies and animation messages even while a challenge remains active.
  if (botToken) {
    const { data: trackedGames, error: trackedGamesError } = await supabase.from("group_games")
      .select("id,telegram_chat_id,status,settings").in("status", ["open","active","completed","cancelled"]).limit(200);
    if (trackedGamesError) throw new Error("group_game_message_cleanup_load_failed");
    const now = Date.now();
    for (const game of trackedGames ?? []) {
      const settings = (game.settings ?? {}) as Record<string, any>;
      const items = Array.isArray(settings.telegramEphemeralMessages) ? settings.telegramEphemeralMessages : [];
      if (!items.length) continue;
      const keep: any[] = [];
      for (const item of items) {
        const id = Number(item?.messageId);
        const due = game.status === "completed" || game.status === "cancelled" ||
          !Number.isFinite(Date.parse(item?.deleteAfter ?? "")) || Date.parse(item.deleteAfter) <= now;
        if (due && Number.isSafeInteger(id) && id > 0) {
          await fetch("https://api.telegram.org/bot" + botToken + "/deleteMessage", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ chat_id: game.telegram_chat_id, message_id: id }),
          }).catch(() => null);
        } else if (!due) keep.push(item);
      }
      await updateGroupGameTelegramDeliveryState(supabase, game.id, game.telegram_chat_id, { ephemeralMessages: keep });
    }
  }
  // Bridge Mini App mutations and automatic timeout resolution back to Telegram.
  // The claim RPC locks and de-duplicates notices; failed deliveries are re-queued.
  if (botToken) {
    const { data: notices, error: noticesError } = await supabase.rpc("claim_group_game_notices", { p_limit: 50 });
    if (noticesError) throw new Error(`group_game_notice_claim_failed: ${noticesError.message}`);
    const rows = Array.isArray(notices) ? notices as Array<{
      game_id: string; telegram_chat_id: number; game_type: string; title: string | null;
      status: string; current_round: number; prize_pool: number; max_participants: number;
    }> : [];
    const ids = rows.map((row) => row.game_id);
    const [participants, metadata] = await Promise.all([
      ids.length ? supabase.from("group_game_participants").select("game_id,user_id,score").in("game_id", ids) : { data: [], error: null },
      ids.length ? supabase.from("group_games").select("id,settings,state,updated_at").in("id", ids) : { data: [], error: null },
    ]);
    if (participants.error || metadata.error) {
      for (const row of rows) await updateGroupGameTelegramDeliveryState(supabase, row.game_id, row.telegram_chat_id, { resetNotice: true });
      throw new Error("group_game_notice_details_failed");
    }
    const participantRows = participants.data ?? [];
    const userIds = [...new Set(participantRows.map((item: any) => item.user_id))];
    const users = userIds.length
      ? await supabase.from("game_users").select("id,first_name").in("id", userIds)
      : { data: [], error: null };
    if (users.error) {
      for (const row of rows) await updateGroupGameTelegramDeliveryState(supabase, row.game_id, row.telegram_chat_id, { resetNotice: true });
      throw new Error("group_game_notice_users_failed");
    }
    const names = new Map((users.data ?? []).map((item: any) => [item.id, item.first_name]));
    const counts = participantRows.reduce((acc: Record<string, number>, item: any) => {
      acc[item.game_id] = (acc[item.game_id] ?? 0) + 1;
      return acc;
    }, {});
    const labels: Record<string, string> = { draft: "درفت", penalty: "پنالتی", cards: "کارت", quiz: "اطلاعات فوتبالی", guess: "حدس بازیکن", survival: "بقا" };
    for (const row of rows) {
      const status = row.status === "open" ? "در انتظار بازیکن" : row.status === "active" ? "در حال اجرا" : row.status === "completed" ? "پایان‌یافته" : "لغوشده";
      const meta = (metadata.data ?? []).find((item: any) => item.id === row.game_id);
      const settings = (meta?.settings ?? {}) as Record<string, any>;
      const textLines = [
        "⚽ چالش گروهی " + (row.title || labels[row.game_type] || row.game_type),
        "وضعیت: " + status,
        row.status === "open" ? "شرکت‌کنندگان: " + (counts[row.game_id] ?? 0) + "/" + row.max_participants : "مرحله: " + row.current_round,
        "جایزه: " + Number(row.prize_pool ?? 0).toLocaleString("fa-IR") + " سکه",
      ];
      if (row.status === "completed") {
        const scores = meta?.state?.finalScores ?? {};
        const finalRows = participantRows.filter((item: any) => item.game_id === row.game_id);
        textLines.push("🏁 نتیجه نهایی");
        for (const item of finalRows) textLines.push((names.get(item.user_id) ?? "بازیکن") + ": " + Number(scores[item.user_id] ?? item.score ?? 0) + " امتیاز");
      }
      const text = textLines.join("\n");
      const buttons = row.status === "open"
        ? [[{ text: "🎮 ورود به چالش", callback_data: "challenge_join:" + row.game_id }, { text: "📋 مشاهده وضعیت", callback_data: "challenge_continue:" + row.game_id }]]
        : row.status === "active"
          ? [[{ text: "▶️ ادامه و نمایش انتخاب‌ها", callback_data: "challenge_continue:" + row.game_id }]]
          : [];
      const messageId = Number(settings.telegramMessageId);
      const renderedAt = Date.parse(String(settings.telegramMessageUpdatedAt ?? ""));
      const gameUpdatedAt = Date.parse(String(meta?.updated_at ?? ""));
      const recentlyRenderedByBot = Number.isFinite(renderedAt) && Number.isFinite(gameUpdatedAt) && renderedAt >= gameUpdatedAt - 1_500;
      const markup = buttons.length ? { reply_markup: { inline_keyboard: buttons } } : { reply_markup: { inline_keyboard: [] } };
      try {
        if (!recentlyRenderedByBot) {
          let response: Response;
          if (Number.isSafeInteger(messageId) && messageId > 0) {
            response = await fetch("https://api.telegram.org/bot" + botToken + "/editMessageText", {
              method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ chat_id: row.telegram_chat_id, message_id: messageId, text, ...markup, disable_web_page_preview: true }),
            });
          } else {
            response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
              method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ chat_id: row.telegram_chat_id, text, ...markup, disable_web_page_preview: true }),
            });
          }
          let result = await response.json().catch(() => ({})) as { ok?: boolean; description?: string; result?: { message_id?: number } };
          const unchanged = String(result.description ?? "").toLowerCase().includes("message is not modified");
          const editTargetUnavailable = /message to edit not found|message can't be edited|message_id_invalid|message not found/i.test(String(result.description ?? ""));
          if ((!response.ok || !result.ok) && !unchanged && editTargetUnavailable && Number.isSafeInteger(messageId) && messageId > 0) {
            response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
              method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ chat_id: row.telegram_chat_id, text, ...markup, disable_web_page_preview: true }),
            });
            result = await response.json().catch(() => ({})) as { ok?: boolean; description?: string; result?: { message_id?: number } };
          }
          const unchangedAfterEdit = String(result.description ?? "").toLowerCase().includes("message is not modified");
          if ((!response.ok || !result.ok) && !unchangedAfterEdit) {
            console.error("[group-game-notice] Telegram delivery failed", { gameId: row.game_id, status: response.status, description: result.description });
            await updateGroupGameTelegramDeliveryState(supabase, row.game_id, row.telegram_chat_id, { resetNotice: true });
          } else if (result.result?.message_id && result.result.message_id !== messageId) {
            await updateGroupGameTelegramDeliveryState(supabase, row.game_id, row.telegram_chat_id, {
              messageId: result.result.message_id,
              renderedAt: new Date().toISOString(),
            });
          }
        }
      } catch (error) {
        console.error("[group-game-notice] Telegram delivery threw", { gameId: row.game_id, error });
        await updateGroupGameTelegramDeliveryState(supabase, row.game_id, row.telegram_chat_id, { resetNotice: true });
      }
      if (row.status === "completed" || row.status === "cancelled") {
        const ephemeral = Array.isArray(settings.telegramEphemeralMessages) ? settings.telegramEphemeralMessages : [];
        for (const item of ephemeral) {
          const id = Number(item?.messageId);
          if (!Number.isSafeInteger(id) || id <= 0) continue;
          await fetch("https://api.telegram.org/bot" + botToken + "/deleteMessage", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ chat_id: row.telegram_chat_id, message_id: id }),
          }).catch(() => null);
        }
        await updateGroupGameTelegramDeliveryState(supabase, row.game_id, row.telegram_chat_id, { ephemeralMessages: [] });
      }
    }

  }
  const { data: loanExpiryCount, error: loanExpiryError } = await supabase.rpc("process_player_loan_expiry");
  if (loanExpiryError) throw new Error(`player_loan_expiry_tick_failed: ${loanExpiryError.message}`);
  if (loanExpiryCount) console.log("[transfer-market] expired player loans returned", loanExpiryCount);
  if (botToken && Array.isArray(localLeagueData?.startedCompetitionIds)) {
    for (const competitionId of localLeagueData.startedCompetitionIds as string[]) {
      const { data: localLeague } = await supabase.from("group_local_leagues")
        .select("telegram_chat_id,format").eq("competition_id", competitionId).maybeSingle();
      if (!localLeague) continue;
      const groupId = localLeague.telegram_chat_id;
      const botInfo = await fetch("https://api.telegram.org/bot" + botToken + "/getMe").then((r) => r.json()).catch(() => null) as { ok?: boolean; result?: { username?: string } } | null;
      const joinUrl = botInfo?.result?.username ? "https://t.me/" + botInfo.result.username + "?start=" + encodeURIComponent("league_" + groupId) : null;
      await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: groupId,
          text: "🏁 لیگ محلی آغاز شد!\nنوع: " + (localLeague.format === "knockout" ? "حذفی" : "دوره‌ای") + "\nمسابقات طبق برنامه از ساعت ۲۳:۰۰ برگزار می‌شوند.\nاکنون جدول، برنامه و نتایج در بخش لیگ محلی قابل مشاهده است.",
          reply_markup: joinUrl ? { inline_keyboard: [[{ text: "🏆 مشاهده لیگ و برنامه مسابقات", url: joinUrl }]] } : undefined
        })
      }).catch((notifyError) => console.error("[local-league] start notification failed", notifyError));
    }
  }
  if (botToken && Array.isArray(localLeagueData?.cancelledChatIds)) {
    for (const groupId of localLeagueData.cancelledChatIds as number[]) {
      await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: groupId,
          text: "لیگ محلی این گروه لغو شد؛ چون در مهلت ۲۴ ساعته حداقل ۴ باشگاه ثبت‌نام نکردند. مدیر گروه می‌تواند در زمان دیگری لیگ تازه‌ای ایجاد کند."
        })
      }).catch((notifyError) => console.error("[local-league] cancellation notification failed", notifyError));
    }
  }
  if (botToken) {
    await deliverTelegramOutbox(supabase, botToken, "pyramid_league_notification_outbox", "claim_pyramid_league_notifications");
    await deliverTelegramOutbox(supabase, botToken, "telegram_notification_outbox", "claim_telegram_notifications");
  }
}

export default {
  async scheduled(): Promise<void> {
    await runLeagueScheduler();
  },
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const supabaseUrl = process.env.SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const internalSecret = process.env.BOT_INTERNAL_SECRET;
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const sessionSecret = process.env.SESSION_SECRET;
    const allowedOrigins = (process.env.CORS_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);

    // Handle browser CORS preflights natively before dispatching Worker API routes.
    if (request.method === "OPTIONS") {
      const origin = request.headers.get("origin");
      const allowedOrigins = (process.env.CORS_ORIGINS ?? "")
        .split(",").map((value) => value.trim()).filter(Boolean);
      const headers = new Headers({
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": "Content-Type, Authorization",
        "access-control-max-age": "86400",
        "vary": "Origin",
      });
      if (origin && !allowedOrigins.includes(origin)) {
        return new Response(JSON.stringify({ error: "origin_not_allowed" }), {
          status: 403,
          headers: { ...Object.fromEntries(headers), "content-type": "application/json; charset=utf-8" },
        });
      }
      if (origin) headers.set("access-control-allow-origin", origin);
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === "/auth/telegram" && request.method === "POST") {
      if (!supabaseUrl || !serviceRoleKey || !botToken || !sessionSecret) {
        return json({ error: "auth_not_configured" }, 503);
      }
      const supabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      try {
        return await handleTelegramWebAppAuth(request, supabase, botToken, sessionSecret, allowedOrigins);
      } catch (error) {
        console.error("[miniapp-auth] unhandled request failure", {
          message: error instanceof Error ? error.message : String(error),
        });
        return json({ error: "telegram_auth_request_failed" }, 500);
      }
    }

    if (url.pathname.startsWith("/internal/telegram-clubs/") && request.method === "POST") {
      if (!supabaseUrl || !serviceRoleKey || !internalSecret) {
        return json({ error: "telegram_clubs_not_configured" }, 503);
      }
      const supabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      try {
        if (url.pathname === "/internal/telegram-clubs/section") {
          return await handleTelegramSection(request, supabase, internalSecret);
        }
        if (url.pathname === "/internal/telegram-clubs/create") {
          return await handleTelegramClubCreate(request, supabase, internalSecret);
        }
        if (url.pathname === "/internal/telegram-clubs/league/join") {
          const supplied = request.headers.get("x-bot-internal-secret") ?? "";
          if (!sameSecret(supplied, internalSecret)) return json({ error: "bot_auth_invalid" }, 401);
          let payload: unknown;
          try { payload = await request.json(); } catch { return json({ error: "league_join_input_invalid" }, 400); }
          if (!isRecord(payload) || !Number.isSafeInteger(payload.telegramUserId)) return json({ error: "league_join_input_invalid" }, 400);
          const { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", payload.telegramUserId).maybeSingle();
          if (userError) return json({ error: "game_user_lookup_failed" }, 500);
          if (!user) return json({ error: "telegram_user_not_registered" }, 404);
          const { data: membership, error: membershipError } = await supabase.from("club_memberships").select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
          if (membershipError) return json({ error: "club_lookup_failed" }, 500);
          if (!membership) return json({ error: "club_not_found" }, 404);
          const { data, error } = await supabase.rpc("join_pyramid_league", { p_user_id: user.id, p_club_id: membership.club_id });
          if (error) {
            logSupabaseError("telegram.league.join", error);
            if (error.code === "23505") return json({ error: error.message.includes("already_in_season") ? "league_club_already_in_season" : "league_already_queued" }, 409);
            return json({ error: "league_join_failed" }, 500);
          }
          return json({ result: data });
        }
      } catch (error) {
        console.error("[telegram-clubs] unhandled request failure", { path: url.pathname, message: error instanceof Error ? error.message : String(error) });
        return json({ error: "telegram_club_request_failed" }, 500);
      }
    }

    if (supabaseUrl && serviceRoleKey && sessionSecret) {
      const nativeSupabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const nativeResponse = await handleWorkerApiRoute(request, nativeSupabase, sessionSecret, allowedOrigins, internalSecret, botToken);
      if (nativeResponse) return nativeResponse;
    }

    return addCors(json({ error: "worker_route_not_implemented", method: request.method, path: url.pathname }, 404), request, allowedOrigins);
  },
};

// Keep the historical Durable Object class export available while existing
// Cloudflare instances still reference its namespace. The current API no
// longer routes work through this class; retain a safe, explicit tombstone.
export class MatchCoordinator {
  async fetch(request: Request): Promise<Response> {
    void request;
    return new Response("MatchCoordinator is retired.", { status: 410 });
  }
}
