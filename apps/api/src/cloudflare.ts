import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { verifyTelegramInitData } from "./telegram-auth.js";
import { app } from "./server.js";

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
    const { data, error } = await supabase.from("matches").select("id,home_club_id,away_club_id,kickoff_at,status,home_score,away_score,competition:competitions(name)")
      .or(`home_club_id.eq.${clubId},away_club_id.eq.${clubId}`).order("kickoff_at", { ascending: false }).limit(8);
    if (error) return json({ error: "matches_load_failed" }, 500);
    return json({ section, clubId, matches: data ?? [] });
  }
  if (section === "finance") {
    const [economy, ledger] = await Promise.all([
      supabase.from("club_economy").select("balance,updated_at").eq("club_id", clubId).single(),
      supabase.from("ledger_transactions").select("id,reason,created_at,entries:ledger_entries(amount,memo)").eq("club_id", clubId).order("created_at", { ascending: false }).limit(5),
    ]);
    if (economy.error || ledger.error) return json({ error: "club_finance_load_failed" }, 500);
    return json({ section, balance: economy.data.balance, transactions: ledger.data ?? [] });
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

async function handleWorkerApiRoute(request: Request, supabase: any, sessionSecret: string, allowedOrigins: string[], internalSecret?: string, botToken?: string): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  const method = request.method.toUpperCase();
  const nativePaths = new Set([
    "GET /", "GET /health", "GET /clubs/me", "POST /clubs", "GET /clubs/me/players", "GET /market",
    "GET /clubs/me/transfer-listings", "POST /clubs/me/transfer-listings",
    "POST /market/buy", "POST /clubs/me/transfer-listings/withdraw",
    "GET /clubs/me/matches", "GET /clubs/me/missions", "GET /clubs/me/academy",
    "POST /clubs/me/academy/activate", "POST /clubs/me/academy/upgrade", "POST /clubs/me/academy/promote",
    "GET /clubs/me/shop", "POST /clubs/me/shop/purchase", "GET /clubs/me/special-player-packs", "POST /clubs/me/special-player-packs/open",
    "GET /clubs/me/staff", "GET /clubs/me/training-plan", "GET /clubs/me/group-challenges",
    "POST /internal/telegram-groups/register", "GET /internal/telegram-groups/league", "GET /internal/telegram-groups/games", "POST /internal/telegram-groups/games", "POST /internal/telegram-groups/games/join",
    "GET /internal/telegram-groups/shop", "POST /internal/telegram-groups/shop/purchase", "POST /internal/telegram-groups/shop/open-pack",
  ]);
  if (!nativePaths.has(method + " " + path)) return null;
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
    const { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.shop.user", userError); return addCors(json({ error: "game_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const { data: membership, error: membershipError } = await supabase.from("club_memberships").select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
    if (membershipError) { logSupabaseError("telegram_group.shop.club", membershipError); return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins); }
    if (!membership) return addCors(json({ error: "club_required_before_shop_purchase" }, 409), request, allowedOrigins);
    const [catalog, packs, facilities] = await Promise.all([
      supabase.from("shop_catalog").select("item_key,category,title,description,base_price,max_level").eq("active", true).order("category").order("base_price"),
      supabase.from("special_player_packs").select("pack_key,title,price").eq("active", true).order("price"),
      supabase.from("club_facilities").select("facility_key,level").eq("club_id", membership.club_id),
    ]);
    if (catalog.error || packs.error || facilities.error) { logSupabaseError("telegram_group.shop", catalog.error ?? packs.error ?? facilities.error); return addCors(json({ error: "shop_load_failed" }, 500), request, allowedOrigins); }
    const levels = new Map((facilities.data ?? []).map((item: any) => [item.facility_key, item.level]));
    const items = (catalog.data ?? []).map((item: any) => {
      const currentLevel = item.category === "facility" ? Number(levels.get(item.item_key) ?? 0) : 0;
      return { ...item, current_level: currentLevel, next_price: item.category === "facility" ? item.base_price * (currentLevel + 1) : item.base_price };
    });
    return addCors(json({ catalog: items, packs: packs.data ?? [] }), request, allowedOrigins);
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
    const memberResponse = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chatId, user_id: telegramUserId }),
    });
    const memberBody = await memberResponse.json().catch(() => ({})) as { ok?: boolean; result?: { status?: string; is_member?: boolean } };
    if (!memberResponse.ok || !memberBody.ok || !["creator", "administrator", "member"].includes(memberBody.result?.status ?? "")) {
      return addCors(json({ error: "telegram_group_membership_required" }, 403), request, allowedOrigins);
    }
    const { data: user, error: userError } = await supabase.from("game_users").select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) { logSupabaseError("telegram_group.shop.user", userError); return addCors(json({ error: "game_user_lookup_failed" }, 500), request, allowedOrigins); }
    if (!user) return addCors(json({ error: "telegram_user_not_registered" }, 404), request, allowedOrigins);
    const { data: membership, error: clubError } = await supabase.from("club_memberships").select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
    if (clubError) { logSupabaseError("telegram_group.shop.club", clubError); return addCors(json({ error: "club_lookup_failed" }, 500), request, allowedOrigins); }
    if (!membership) return addCors(json({ error: "club_required_before_shop_purchase" }, 409), request, allowedOrigins);
    if (path.endsWith("/purchase")) {
      if (typeof payload.itemKey !== "string" || !/^[a-z0-9_]{2,60}$/.test(payload.itemKey)) return addCors(json({ error: "shop_input_invalid" }, 400), request, allowedOrigins);
      const idempotencyKey = typeof payload.idempotencyKey === "string" ? payload.idempotencyKey : crypto.randomUUID();
      const { data, error } = await supabase.rpc("purchase_club_shop_item", { p_club_id: membership.club_id, p_item_key: payload.itemKey, p_idempotency_key: idempotencyKey });
      if (error) {
        logSupabaseError("telegram_group.shop.purchase", error);
        if (error.code === "22023") return addCors(json({ error: error.message.includes("max_level") ? "shop_facility_max_level" : "shop_insufficient_funds" }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "shop_item_unavailable" }, 404), request, allowedOrigins);
        return addCors(json({ error: "shop_purchase_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ purchase: data }), request, allowedOrigins);
    }
    if (typeof payload.packKey !== "string" || !["epic", "legendary", "iconic"].includes(payload.packKey)) return addCors(json({ error: "special_pack_input_invalid" }, 400), request, allowedOrigins);
    const idempotencyKey = typeof payload.idempotencyKey === "string" ? payload.idempotencyKey : crypto.randomUUID();
    const { data, error } = await supabase.rpc("open_special_player_pack", { p_user_id: user.id, p_club_id: membership.club_id, p_pack_key: payload.packKey, p_idempotency_key: idempotencyKey });
    if (error) {
      logSupabaseError("telegram_group.shop.open_pack", error);
      if (error.code === "P0002") return addCors(json({ error: error.message.includes("pool_empty") ? "special_pack_pool_empty" : "special_pack_unavailable" }, 404), request, allowedOrigins);
      if (error.code === "22023") return addCors(json({ error: "special_pack_input_invalid" }, 400), request, allowedOrigins);
      return addCors(json({ error: "special_pack_open_failed" }, 500), request, allowedOrigins);
    }
    return addCors(json({ opening: Array.isArray(data) ? data[0] : data }), request, allowedOrigins);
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
    const chatId = Number(new URL(request.url).searchParams.get("chatId"));
    if (!Number.isSafeInteger(chatId)) return addCors(json({ error: "telegram_chat_id_invalid" }, 400), request, allowedOrigins);
    const { data, error } = await supabase.from("group_games")
      .select("id,game_type,title,entry_fee,prize_pool,max_participants,status,current_round,created_at")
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
    return addCors(json({ games: (data ?? []).map((game: any) => ({ ...game, participant_count: counts[game.id] ?? 0 })) }), request, allowedOrigins);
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
      .select("enabled,competition_id,activated_at").eq("telegram_chat_id", chatId).maybeSingle();
    if (leagueError) { logSupabaseError("telegram_group.league.config", leagueError); return addCors(json({ error: "local_league_load_failed" }, 500), request, allowedOrigins); }
    if (!league) return addCors(json({ registered: true, groupTitle: group.title, league: null, entries: [], standings: [], results: [] }), request, allowedOrigins);
    const { data: entries, error: entriesError } = await supabase.from("group_local_league_entries")
      .select("club_id,joined_at,club:clubs(name,slug)").eq("telegram_chat_id", chatId).order("joined_at");
    if (entriesError) { logSupabaseError("telegram_group.league.entries", entriesError); return addCors(json({ error: "local_league_entries_load_failed" }, 500), request, allowedOrigins); }
    let standings: any[] = [];
    let results: any[] = [];
    if (league.competition_id) {
      const [table, matches] = await Promise.all([
        supabase.from("competition_entries").select("club_id,points,played,wins,draws,losses,goals_for,goals_against,club:clubs(name,slug)")
          .eq("competition_id", league.competition_id).order("points", { ascending: false }).order("goals_for", { ascending: false }),
        supabase.from("matches").select("home_club_id,away_club_id,kickoff_at,status,home_score,away_score")
          .eq("competition_id", league.competition_id).eq("status", "completed").order("kickoff_at", { ascending: false }).limit(8),
      ]);
      if (table.error || matches.error) {
        if (table.error) logSupabaseError("telegram_group.league.standings", table.error);
        if (matches.error) logSupabaseError("telegram_group.league.results", matches.error);
        return addCors(json({ error: "local_league_results_load_failed" }, 500), request, allowedOrigins);
      }
      standings = table.data ?? [];
      results = matches.data ?? [];
    }
    return addCors(json({ registered: true, groupTitle: group.title, league, entries: entries ?? [], standings, results }), request, allowedOrigins);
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

  const userId = workerSessionUserId(request.headers.get("authorization"), sessionSecret);
  if (!userId) return addCors(json({ error: "session_invalid_or_expired" }, 401), request, allowedOrigins);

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

    if (method === "GET" && path === "/clubs/me/matches") {
      const { data, error } = await supabase.from("matches")
        .select("id,competition_id,home_club_id,away_club_id,kickoff_at,status,home_score,away_score,competition:competitions(name,competition_type,season)")
        .or("home_club_id.eq." + clubId + ",away_club_id.eq." + clubId)
        .order("kickoff_at", { ascending: false }).limit(30);
      if (error) { logSupabaseError("miniapp.matches", error); return addCors(json({ error: "matches_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ matches: data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/missions") {
      const { data, error } = await supabase.from("mission_definitions")
        .select("id,title,description,mission_type,target_count,reward_coins,progress:club_mission_progress(progress,claimed_at)")
        .eq("active", true).order("id");
      if (error) { logSupabaseError("miniapp.missions", error); return addCors(json({ error: "missions_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ missions: (data ?? []).map((mission: any) => ({
        ...mission, progress: mission.progress?.[0]?.progress ?? 0, claimedAt: mission.progress?.[0]?.claimed_at ?? null,
      })) }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/academy") {
      const intake = await supabase.rpc("refresh_academy_intake", { p_club_id: clubId });
      if (intake.error) { logSupabaseError("miniapp.academy.intake", intake.error); return addCors(json({ error: "academy_intake_failed" }, 500), request, allowedOrigins); }
      const [academy, prospects] = await Promise.all([
        supabase.from("club_academies").select("enabled,academy_level,capacity,last_intake_month").eq("club_id", clubId).maybeSingle(),
        supabase.from("academy_players").select("id,full_name,birth_date,nationality_code,position,potential,current_rating,development,status,created_at,transfer_value")
          .eq("club_id", clubId).order("created_at", { ascending: false }).limit(100),
      ]);
      if (academy.error || prospects.error) {
        if (academy.error) logSupabaseError("miniapp.academy.config", academy.error);
        if (prospects.error) logSupabaseError("miniapp.academy.players", prospects.error);
        return addCors(json({ error: "academy_load_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ academy: academy.data ?? { enabled: false, academy_level: 1, capacity: 5, last_intake_month: null },
        intake: intake.data, prospects: prospects.data ?? [] }), request, allowedOrigins);
    }

    if (method === "GET" && path === "/clubs/me/shop") {
      const [catalog, facilities, inventory, packs, economy] = await Promise.all([
        supabase.from("shop_catalog").select("item_key,category,title,description,base_price,max_level,effect_profile").eq("active", true).order("category").order("base_price"),
        supabase.from("club_facilities").select("facility_key,level").eq("club_id", clubId),
        supabase.from("club_inventory").select("item_key,quantity").eq("club_id", clubId),
        supabase.from("special_player_packs").select("pack_key,title,price,active").eq("active", true).order("price"),
        supabase.from("club_economy").select("balance").eq("club_id", clubId).single(),
      ]);
      const error = catalog.error ?? facilities.error ?? inventory.error ?? packs.error ?? economy.error;
      if (error) { logSupabaseError("miniapp.shop", error); return addCors(json({ error: "shop_load_failed" }, 500), request, allowedOrigins); }
      return addCors(json({ catalog: catalog.data ?? [], facilities: facilities.data ?? [], inventory: inventory.data ?? [], packs: packs.data ?? [], balance: economy.data.balance }), request, allowedOrigins);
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
        .select("id,full_name,birth_date,nationality_code,position,overall,potential,fitness,morale,contract_until,weekly_wage,player_class,ordinary_tier,release_clause,acquisition_source,squad_slot:club_squad_slots(slot_no)")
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

    if (method === "POST" && path === "/clubs/me/shop/purchase") {
      const { itemKey, idempotencyKey } = body;
      if (typeof itemKey !== "string" || !/^[a-z0-9_]{2,60}$/.test(itemKey) || typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 1 || idempotencyKey.trim().length > 160) {
        return addCors(json({ error: "shop_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("purchase_club_shop_item", { p_club_id: clubId, p_item_key: itemKey, p_idempotency_key: idempotencyKey.trim() });
      if (error) {
        logSupabaseError("miniapp.shop.purchase", error);
        if (error.code === "22023") return addCors(json({ error: error.message.includes("max_level") ? "shop_facility_max_level" : "shop_insufficient_funds" }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "shop_item_unavailable" }, 404), request, allowedOrigins);
        return addCors(json({ error: "shop_purchase_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ purchase: data }), request, allowedOrigins);
    }

    if (method === "POST" && path === "/clubs/me/special-player-packs/open") {
      const { packKey, idempotencyKey } = body;
      if (typeof packKey !== "string" || !["epic", "legendary", "iconic"].includes(packKey) || typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 1 || idempotencyKey.trim().length > 160) {
        return addCors(json({ error: "special_pack_input_invalid" }, 400), request, allowedOrigins);
      }
      const { data, error } = await supabase.rpc("open_special_player_pack", { p_user_id: userId, p_club_id: clubId, p_pack_key: packKey, p_idempotency_key: idempotencyKey.trim() });
      if (error) {
        logSupabaseError("miniapp.special_packs.open", error);
        if (error.code === "22023") return addCors(json({ error: "special_pack_input_invalid" }, 400), request, allowedOrigins);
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
      const listingId = body.listingId;
      if (typeof listingId !== "string" || !uuid.test(listingId)) return addCors(json({ error: "transfer_listing_id_invalid" }, 400), request, allowedOrigins);
      const { error } = await supabase.rpc("buy_transfer_listing", { p_buyer_club_id: clubId, p_listing_id: listingId });
      if (error) {
        logSupabaseError("miniapp.transfer_buy", error);
        if (error.code === "22023") return addCors(json({ error: error.message.includes("insufficient_funds") ? "insufficient_funds" : "transfer_unavailable" }, 400), request, allowedOrigins);
        if (error.code === "P0002") return addCors(json({ error: "transfer_listing_not_found" }, 404), request, allowedOrigins);
        return addCors(json({ error: "transfer_purchase_failed" }, 500), request, allowedOrigins);
      }
      return addCors(json({ success: true }), request, allowedOrigins);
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

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const supabaseUrl = process.env.SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const internalSecret = process.env.BOT_INTERNAL_SECRET;
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const sessionSecret = process.env.SESSION_SECRET;
    const allowedOrigins = (process.env.CORS_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);

    // Handle browser CORS preflights natively. Fastify's app.inject() path is
    // not safe for OPTIONS requests in the Cloudflare Workers runtime.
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

    const payload = request.method === "GET" || request.method === "HEAD"
      ? undefined
      : await request.text();
    const response = await app.inject({
      method: request.method,
      url: `${url.pathname}${url.search}`,
      headers: Object.fromEntries(request.headers.entries()),
      payload,
    });
    return new Response(response.body, {
      status: response.statusCode,
      headers: response.headers as HeadersInit,
    });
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
