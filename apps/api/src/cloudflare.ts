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
