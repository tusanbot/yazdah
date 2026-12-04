import Fastify from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { verifyTelegramInitData } from "./telegram-auth.js";
import { registerGroupGameRoutes } from "./group-games.js";

// Fastify’s Pino logger is not compatible with the Cloudflare Workers runtime bundle.
// Keep structured logging enabled for Node deployments, but use Fastify’s no-op logger on Workers.
const isCloudflareWorker = typeof navigator !== "undefined" && navigator.userAgent.includes("Cloudflare-Workers");
const app = Fastify({ logger: !isCloudflareWorker });
const allowedOrigins = (process.env.CORS_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);

// Use a native hook instead of the CORS plugin. In the Cloudflare Workers runtime,
// the plugin's encapsulation lifecycle can time out during app.ready(), preventing
// every route (including bot-to-API club creation) from being served.
app.addHook("onRequest", async (request, reply) => {
  const origin = request.headers.origin;
  const originAllowed = !origin || allowedOrigins.includes(origin);

  if (origin) reply.header("vary", "Origin");
  if (origin && originAllowed) reply.header("access-control-allow-origin", origin);

  if (request.method === "OPTIONS") {
    if (!originAllowed) return reply.code(403).send({ error: "origin_not_allowed" });
    return reply
      .header("access-control-allow-methods", "GET, POST, OPTIONS")
      .header("access-control-allow-headers", "Content-Type, Authorization")
      .header("access-control-max-age", "86400")
      .code(204)
      .send();
  }

  if (origin && !originAllowed) return reply.code(403).send({ error: "origin_not_allowed" });
});
const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const botToken = process.env.TELEGRAM_BOT_TOKEN;
const sessionSecret = process.env.SESSION_SECRET;
const botInternalSecret = process.env.BOT_INTERNAL_SECRET;

const supabase = supabaseUrl && serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
  : null;

function signSession(userId: string): string {
  if (!sessionSecret) throw new Error("session_secret_missing");
  const payload = Buffer.from(JSON.stringify({
    sub: userId,
    exp: Math.floor(Date.now() / 1000) + 15 * 60,
  })).toString("base64url");
  const signature = createHmac("sha256", sessionSecret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function readSession(header?: string): string | null {
  if (!sessionSecret || !header?.startsWith("Bearer ")) return null;
  const token = header.slice(7);
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;
  const expected = createHmac("sha256", sessionSecret).update(payload).digest();
  let supplied: Buffer;
  try { supplied = Buffer.from(signature, "base64url"); } catch { return null; }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: string; exp?: number };
    if (!claims.sub || !Number.isInteger(claims.exp) || claims.exp! <= Math.floor(Date.now() / 1000)) return null;
    return claims.sub;
  } catch { return null; }
}

app.post<{ Body: { telegramUserId?: number; telegramChatId?: number; title?: string } }>("/internal/telegram-groups/link", async (request, reply) => {
  if (!supabase || !botInternalSecret) return reply.code(503).send({ error: "group_linking_not_configured" });
  const supplied = request.headers["x-bot-internal-secret"];
  if (typeof supplied !== "string") return reply.code(401).send({ error: "bot_auth_required" });
  const expected = Buffer.from(botInternalSecret);
  const actual = Buffer.from(supplied);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return reply.code(401).send({ error: "bot_auth_invalid" });
  }
  const { telegramUserId, telegramChatId, title } = request.body ?? {};
  if (!Number.isSafeInteger(telegramUserId) || !Number.isSafeInteger(telegramChatId) ||
      typeof title !== "string" || title.trim().length < 1 || title.trim().length > 200) {
    return reply.code(400).send({ error: "telegram_group_input_invalid" });
  }
  const { data: user, error: userError } = await supabase.from("game_users")
    .select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
  if (userError) {
    request.log.error({ err: userError }, "telegram group linker lookup failed");
    return reply.code(500).send({ error: "group_linker_lookup_failed" });
  }
  if (!user) return reply.code(404).send({ error: "telegram_user_not_registered" });
  const { data: membership, error: membershipError } = await supabase.from("club_memberships")
    .select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
  if (membershipError) {
    request.log.error({ err: membershipError }, "telegram group owner lookup failed");
    return reply.code(500).send({ error: "group_linker_club_lookup_failed" });
  }
  if (!membership) return reply.code(409).send({ error: "club_required_before_group_link" });
  const { data: existingGroup, error: existingGroupError } = await supabase.from("telegram_game_groups")
    .select("linked_by_user_id").eq("telegram_chat_id", telegramChatId).maybeSingle();
  if (existingGroupError) return reply.code(500).send({ error: "telegram_group_lookup_failed" });
  if (existingGroup?.linked_by_user_id && existingGroup.linked_by_user_id !== user.id) {
    return reply.code(409).send({ error: "telegram_group_already_linked" });
  }
  const { error } = await supabase.from("telegram_game_groups").upsert({
    telegram_chat_id: telegramChatId,
    title: title.trim(),
    linked_by_user_id: user.id,
  }, { onConflict: "telegram_chat_id" });
  if (error) {
    request.log.error({ err: error }, "telegram group link failed");
    return reply.code(500).send({ error: "telegram_group_link_failed" });
  }
  return { linked: true, telegramChatId };
});

app.post<{ Body: { telegramUserId?: number; firstName?: string; lastName?: string; username?: string; name?: string; slug?: string } }>("/internal/telegram-clubs/create", async (request, reply) => {
  if (!supabase || !botInternalSecret) return reply.code(503).send({ error: "club_creation_not_configured" });
  const supplied = request.headers["x-bot-internal-secret"];
  if (typeof supplied !== "string") return reply.code(401).send({ error: "bot_auth_required" });
  const expected = Buffer.from(botInternalSecret);
  const actual = Buffer.from(supplied);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reply.code(401).send({ error: "bot_auth_invalid" });

  const { telegramUserId, firstName, lastName, username, name, slug } = request.body ?? {};
  if (!Number.isSafeInteger(telegramUserId) || typeof firstName !== "string" || !firstName.trim() ||
      typeof name !== "string" || name.trim().length < 2 || name.trim().length > 60 ||
      typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{2,39}$/i.test(slug)) {
    return reply.code(400).send({ error: "club_name_or_slug_invalid" });
  }
  const { data: user, error: userError } = await supabase.from("game_users").upsert({
    telegram_user_id: telegramUserId,
    username: typeof username === "string" ? username : null,
    first_name: firstName.trim(),
    last_name: typeof lastName === "string" ? lastName : null,
    language_code: "fa",
    updated_at: new Date().toISOString(),
  }, { onConflict: "telegram_user_id" }).select("id").single();
  if (userError || !user) {
    request.log.error({ err: userError }, "telegram club creator account initialization failed");
    return reply.code(500).send({ error: "account_initialization_failed" });
  }
  const { data: clubId, error } = await supabase.rpc("create_club_for_user", {
    p_user_id: user.id,
    p_name: name.trim(),
    p_slug: slug.toLowerCase(),
    p_logo_url: null,
    p_country_code: null,
    p_city: null,
  });
  if (error) {
    if (error.code === "23505") return reply.code(409).send({ error: "club_conflict_or_already_owned" });
    if (error.code === "22023") return reply.code(400).send({ error: "club_name_or_slug_invalid" });
    request.log.error({ err: error }, "telegram-native club creation failed");
    return reply.code(500).send({ error: "club_creation_failed" });
  }
  return reply.code(201).send({ clubId });
});


app.post<{ Body: { telegramUserId?: number; section?: string } }>("/internal/telegram-clubs/section", async (request, reply) => {
  if (!supabase || !botInternalSecret) return reply.code(503).send({ error: "telegram_sections_not_configured" });
  const supplied = request.headers["x-bot-internal-secret"];
  if (typeof supplied !== "string") return reply.code(401).send({ error: "bot_auth_required" });
  const expected = Buffer.from(botInternalSecret);
  const actual = Buffer.from(supplied);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return reply.code(401).send({ error: "bot_auth_invalid" });
  }
  const { telegramUserId, section } = request.body ?? {};
  const allowedSections = ["overview", "squad", "matches", "finance", "missions", "staff", "academy", "tactics"];
  if (!Number.isSafeInteger(telegramUserId) || typeof section !== "string" || !allowedSections.includes(section)) {
    return reply.code(400).send({ error: "telegram_section_input_invalid" });
  }
  const { data: user, error: userError } = await supabase.from("game_users")
    .select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
  if (userError) {
    request.log.error({ err: userError }, "telegram section user lookup failed");
    return reply.code(500).send({ error: "telegram_user_lookup_failed" });
  }
  if (!user) return reply.code(404).send({ error: "telegram_user_not_registered" });
  const { data: membership, error: membershipError } = await supabase.from("club_memberships")
    .select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
  if (membershipError) {
    request.log.error({ err: membershipError }, "telegram section club lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!membership) return reply.code(404).send({ error: "club_not_found" });
  const clubId = membership.club_id;

  if (section === "overview") {
    const [club, economy, players, matches] = await Promise.all([
      supabase.from("clubs").select("name,slug,level,reputation,city").eq("id", clubId).single(),
      supabase.from("club_economy").select("balance").eq("club_id", clubId).single(),
      supabase.from("players").select("id", { count: "exact", head: true }).eq("club_id", clubId),
      supabase.from("matches").select("id", { count: "exact", head: true }).or(`home_club_id.eq.${clubId},away_club_id.eq.${clubId}`),
    ]);
    const error = club.error ?? economy.error ?? players.error ?? matches.error;
    if (error || !club.data || !economy.data) {
      request.log.error({ err: error ?? new Error("club_overview_data_missing") }, "telegram club overview failed");
      return reply.code(500).send({ error: "club_overview_load_failed" });
    }
    return { section, club: club.data, balance: economy.data.balance, playerCount: players.count ?? 0, matchCount: matches.count ?? 0 };
  }

  if (section === "squad") {
    const [players, lineup] = await Promise.all([
      supabase.from("players").select("id,full_name,position,overall,fitness,morale,squad_slot:club_squad_slots(slot_no)")
        .eq("club_id", clubId).order("overall", { ascending: false }).limit(30),
      supabase.from("club_tactics").select("formation").eq("club_id", clubId).maybeSingle(),
    ]);
    if (players.error || lineup.error) {
      request.log.error({ players: players.error, lineup: lineup.error }, "telegram squad lookup failed");
      return reply.code(500).send({ error: "squad_load_failed" });
    }
    return { section, players: players.data ?? [], formation: lineup.data?.formation ?? null };
  }

  if (section === "matches") {
    const { data, error } = await supabase.from("matches")
      .select("id,home_club_id,away_club_id,kickoff_at,status,home_score,away_score,competition:competitions(name)")
      .or(`home_club_id.eq.${clubId},away_club_id.eq.${clubId}`)
      .order("kickoff_at", { ascending: false }).limit(8);
    if (error) {
      request.log.error({ err: error }, "telegram matches lookup failed");
      return reply.code(500).send({ error: "matches_load_failed" });
    }
    return { section, clubId, matches: data ?? [] };
  }

  if (section === "finance") {
    const [economy, ledger] = await Promise.all([
      supabase.from("club_economy").select("balance,updated_at").eq("club_id", clubId).single(),
      supabase.from("ledger_transactions").select("id,reason,created_at,entries:ledger_entries(amount,memo)")
        .eq("club_id", clubId).order("created_at", { ascending: false }).limit(5),
    ]);
    if (economy.error || ledger.error) {
      request.log.error({ economy: economy.error, ledger: ledger.error }, "telegram finance lookup failed");
      return reply.code(500).send({ error: "club_finance_load_failed" });
    }
    return { section, balance: economy.data.balance, transactions: ledger.data ?? [] };
  }

  if (section === "missions") {
    const { data, error } = await supabase.from("mission_definitions")
      .select("id,title,description,target_count,reward_coins,progress:club_mission_progress(progress,claimed_at)")
      .eq("active", true).order("id").limit(20);
    if (error) {
      request.log.error({ err: error }, "telegram missions lookup failed");
      return reply.code(500).send({ error: "missions_load_failed" });
    }
    return { section, missions: (data ?? []).map((mission: any) => ({
      id: mission.id, title: mission.title, targetCount: mission.target_count,
      reward: mission.reward_coins, progress: mission.progress?.[0]?.progress ?? 0,
      claimed: Boolean(mission.progress?.[0]?.claimed_at),
    })) };
  }

  if (section === "staff") {
    const { data, error } = await supabase.from("club_staff")
      .select("full_name,staff_role,staff_tier,skill,weekly_wage,released_at")
      .eq("club_id", clubId).is("released_at", null).order("hired_at", { ascending: false }).limit(12);
    if (error) {
      request.log.error({ err: error }, "telegram staff lookup failed");
      return reply.code(500).send({ error: "staff_load_failed" });
    }
    return { section, staff: data ?? [] };
  }

  if (section === "academy") {
    const { data, error } = await supabase.from("academy_players")
      .select("full_name,position,potential,development,status")
      .eq("club_id", clubId).order("created_at", { ascending: false }).limit(12);
    if (error) {
      request.log.error({ err: error }, "telegram academy lookup failed");
      return reply.code(500).send({ error: "academy_load_failed" });
    }
    return { section, prospects: data ?? [] };
  }

  const { data, error } = await supabase.from("club_tactics")
    .select("formation,mentality,tempo,pressing").eq("club_id", clubId).maybeSingle();
  if (error) {
    request.log.error({ err: error }, "telegram tactics lookup failed");
    return reply.code(500).send({ error: "tactics_load_failed" });
  }
  return { section, tactics: data ?? null };
});


async function requireAdmin(userId: string) {
  if (!supabase) return { allowed: false, error: "database_not_configured" };
  const { data, error } = await supabase.from("game_admins").select("role").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return { allowed: Boolean(data), role: data?.role ?? null };
}

app.get("/admin/special-player-tools", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let admin;
  try { admin = await requireAdmin(userId); }
  catch (error) {
    request.log.error({ err: error }, "admin permission lookup failed");
    return reply.code(500).send({ error: "admin_permission_lookup_failed" });
  }
  if (!admin.allowed) return reply.code(403).send({ error: "admin_access_required" });
  const [packs, competitions, players, rewards] = await Promise.all([
    supabase.from("special_player_packs").select("pack_key,title,price,active,updated_at").order("price"),
    supabase.from("competitions").select("id,name,competition_type,season,status,champion_club_id").in("competition_type", ["league", "cup", "tournament"]).order("created_at", { ascending: false }).limit(100),
    supabase.from("player_catalog").select("id,full_name,position,overall,special_tier").eq("player_class", "special").eq("active", true).order("overall", { ascending: false }).limit(200),
    supabase.from("competition_special_player_rewards").select("competition_id,catalog_player_id"),
  ]);
  const error = packs.error ?? competitions.error ?? players.error ?? rewards.error;
  if (error) {
    request.log.error({ err: error }, "admin special player tools load failed");
    return reply.code(500).send({ error: "special_player_tools_load_failed" });
  }
  return { packs: packs.data ?? [], competitions: competitions.data ?? [], players: players.data ?? [], rewards: rewards.data ?? [] };
});

app.put<{ Params: { key: string }; Body: { title?: string; price?: number; active?: boolean } }>("/admin/special-player-packs/:key", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let admin;
  try { admin = await requireAdmin(userId); }
  catch (error) {
    request.log.error({ err: error }, "admin permission lookup failed");
    return reply.code(500).send({ error: "admin_permission_lookup_failed" });
  }
  if (!admin.allowed) return reply.code(403).send({ error: "admin_access_required" });
  const { key } = request.params;
  const { title, price, active } = request.body ?? {};
  if (!["epic", "legendary", "iconic"].includes(key) || typeof title !== "string" ||
      title.trim().length < 2 || title.trim().length > 80 ||
      !Number.isSafeInteger(price) || Number(price) < 1 ||
      typeof active !== "boolean") {
    return reply.code(400).send({ error: "special_pack_config_invalid" });
  }
  const { data, error } = await supabase.from("special_player_packs").upsert({
    pack_key: key, title: title.trim(), price, active, updated_at: new Date().toISOString(),
  }, { onConflict: "pack_key" }).select("pack_key,title,price,active,updated_at").single();
  if (error) {
    request.log.error({ err: error }, "special pack configuration failed");
    return reply.code(500).send({ error: "special_pack_config_save_failed" });
  }
  return { pack: data };
});

app.get("/admin/overview", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let admin;
  try { admin = await requireAdmin(userId); } catch (error) {
    request.log.error({ err: error }, "admin permission lookup failed");
    return reply.code(500).send({ error: "admin_permission_lookup_failed" });
  }
  if (!admin.allowed) return reply.code(403).send({ error: "admin_access_required" });
  const [users, clubs, matches, pending, failed] = await Promise.all([
    supabase.from("game_users").select("id", { count: "exact", head: true }),
    supabase.from("clubs").select("id", { count: "exact", head: true }),
    supabase.from("matches").select("id", { count: "exact", head: true }),
    supabase.from("telegram_notification_outbox").select("id", { count: "exact", head: true }).in("status", ["pending","processing"]),
    supabase.from("telegram_notification_outbox").select("id", { count: "exact", head: true }).eq("status", "failed"),
  ]);
  const failedQuery = [users, clubs, matches, pending, failed].find((item) => item.error);
  if (failedQuery?.error) {
    request.log.error({ err: failedQuery.error }, "admin overview query failed");
    return reply.code(500).send({ error: "admin_overview_failed" });
  }
  const { data: failedNotifications, error: failedNotificationError } = await supabase.from("telegram_notification_outbox")
    .select("id,match_id,telegram_user_id,attempts,last_error,created_at")
    .eq("status", "failed").order("created_at", { ascending: false }).limit(20);
  if (failedNotificationError) return reply.code(500).send({ error: "admin_notifications_load_failed" });
  const { data: recentAudit, error: auditError } = await supabase.from("admin_audit_log")
    .select("id,actor_user_id,action,target_type,target_id,details,created_at")
    .order("created_at", { ascending: false }).limit(20);
  if (auditError) return reply.code(500).send({ error: "admin_audit_load_failed" });
  return { role: admin.role, stats: {
    users: users.count ?? 0, clubs: clubs.count ?? 0, matches: matches.count ?? 0,
    notificationsPending: pending.count ?? 0, notificationsFailed: failed.count ?? 0,
  }, recentAudit: recentAudit ?? [], failedNotifications: failedNotifications ?? [] };
});

app.post<{ Params: { id: string } }>("/admin/notifications/:id/retry", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let admin;
  try { admin = await requireAdmin(userId); } catch (error) {
    request.log.error({ err: error }, "admin permission lookup failed");
    return reply.code(500).send({ error: "admin_permission_lookup_failed" });
  }
  if (!admin.allowed) return reply.code(403).send({ error: "admin_access_required" });
  const notificationId = request.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(notificationId)) {
    return reply.code(400).send({ error: "notification_id_invalid" });
  }
  const { data, error } = await supabase.rpc("admin_retry_telegram_notification", {
    p_actor_user_id: userId, p_notification_id: notificationId,
  });
  if (error) {
    if (error.code === "42501") return reply.code(403).send({ error: "admin_access_required" });
    request.log.error({ err: error }, "admin notification retry failed");
    return reply.code(500).send({ error: "notification_retry_failed" });
  }
  if (!data) return reply.code(409).send({ error: "notification_not_failed_or_not_found" });
  return { retried: true, notificationId };
});

app.get("/health", async (request, reply) => {
  if (!supabase) {
    return reply.code(503).send({ status: "unavailable", service: "yazdah-api", database: "not_configured" });
  }

  // Verify the configured credentials can reach the database with a small read-only probe.
  const { error } = await supabase.from("game_users").select("id").limit(1);
  if (error) {
    request.log.error({ err: error }, "health database probe failed");
    return reply.code(503).send({ status: "unavailable", service: "yazdah-api", database: "unreachable" });
  }

  return { status: "ok", service: "yazdah-api", database: "ok" };
});
app.post<{ Body: { initData?: string } }>("/auth/telegram", async (request, reply) => {
  if (!supabase || !botToken || !sessionSecret) {
    return reply.code(503).send({ error: "auth_not_configured" });
  }
  if (typeof request.body?.initData !== "string" || request.body.initData.length > 8192) {
    return reply.code(400).send({ error: "init_data_required" });
  }

  let telegramUser;
  try {
    telegramUser = verifyTelegramInitData(request.body.initData, botToken);
  } catch {
    return reply.code(401).send({ error: "telegram_auth_failed" });
  }

  const { data, error } = await supabase
    .from("game_users")
    .upsert({
      telegram_user_id: telegramUser.id,
      username: telegramUser.username ?? null,
      first_name: telegramUser.first_name,
      last_name: telegramUser.last_name ?? null,
      language_code: telegramUser.language_code ?? "fa",
      updated_at: new Date().toISOString(),
    }, { onConflict: "telegram_user_id" })
    .select("id, telegram_user_id, username, first_name, last_name, language_code")
    .single();

  if (error) {
    request.log.error({ err: error }, "telegram user upsert failed");
    return reply.code(500).send({ error: "account_initialization_failed" });
  }

  return { user: data, accessToken: signSession(data.id), expiresIn: 900 };
});

app.get("/clubs/me", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });

  const { data: membership, error: membershipError } = await supabase
    .from("club_memberships")
    .select("club_id, role")
    .eq("user_id", userId)
    .eq("role", "owner")
    .maybeSingle();

  if (membershipError) {
    request.log.error({ err: membershipError }, "club membership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!membership) return { club: null };

  const [clubResult, economyResult, tacticsResult] = await Promise.all([
    supabase.from("clubs")
      .select("id, name, slug, logo_url, country_code, city, founded_at, level, reputation, created_at")
      .eq("id", membership.club_id)
      .single(),
    supabase.from("club_economy").select("balance").eq("club_id", membership.club_id).single(),
    supabase.from("club_tactics").select("formation, mentality, tempo, pressing")
      .eq("club_id", membership.club_id).single(),
  ]);

  if (clubResult.error || economyResult.error || tacticsResult.error) {
    request.log.error({
      club: clubResult.error,
      economy: economyResult.error,
      tactics: tacticsResult.error,
    }, "club profile lookup failed");
    return reply.code(500).send({ error: "club_profile_load_failed" });
  }

  return {
    club: {
      ...clubResult.data,
      role: membership.role,
      economy: economyResult.data,
      tactics: tacticsResult.data,
    },
  };
});

app.post<{ Body: { name?: string; slug?: string; logoUrl?: string; countryCode?: string; city?: string } }>(
  "/clubs",
  async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });

    const { name, slug, logoUrl, countryCode, city } = request.body ?? {};
    if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 60 ||
        typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{2,39}$/i.test(slug)) {
      return reply.code(400).send({ error: "club_name_or_slug_invalid" });
    }
    if (logoUrl !== undefined && (typeof logoUrl !== "string" || logoUrl.length > 2048)) {
      return reply.code(400).send({ error: "logo_url_invalid" });
    }
    if (countryCode !== undefined && (typeof countryCode !== "string" || !/^[A-Za-z]{2}$/.test(countryCode))) {
      return reply.code(400).send({ error: "country_code_invalid" });
    }
    if (city !== undefined && (typeof city !== "string" || city.trim().length > 100)) {
      return reply.code(400).send({ error: "city_invalid" });
    }

    const { data, error } = await supabase.rpc("create_club_for_user", {
      p_user_id: userId,
      p_name: name.trim(),
      p_slug: slug.toLowerCase(),
      p_logo_url: logoUrl ?? null,
      p_country_code: countryCode?.toUpperCase() ?? null,
      p_city: city?.trim() ?? null,
    });
    if (error) {
      if (error.code === "23505") return reply.code(409).send({ error: "club_conflict_or_already_owned" });
      if (error.code === "22023") return reply.code(400).send({ error: "club_input_invalid" });
      request.log.error({ err: error }, "club creation failed");
      return reply.code(500).send({ error: "club_creation_failed" });
    }
    return reply.code(201).send({ clubId: data });
  },
);

async function ownedClubId(userId: string): Promise<string | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from("club_memberships")
    .select("club_id").eq("user_id", userId).eq("role", "owner").maybeSingle();
  if (error) throw error;
  return data?.club_id ?? null;
}

app.get("/clubs/me/special-player-entitlements", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data, error } = await supabase.from("special_player_entitlements")
    .select("id, source, reference_id, issued_at, claimed_at, claimed_player_id, catalog_player:player_catalog(id, full_name, position, overall, potential, special_tier)")
    .eq("club_id", clubId).order("issued_at", { ascending: false }).limit(100);
  if (error) {
    request.log.error({ err: error }, "special player entitlements lookup failed");
    return reply.code(500).send({ error: "special_entitlements_load_failed" });
  }
  return { entitlements: data ?? [] };
});

app.post<{ Body: { entitlementId?: string } }>("/clubs/me/special-player-entitlements/claim", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const entitlementId = request.body?.entitlementId;
  if (typeof entitlementId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entitlementId)) {
    return reply.code(400).send({ error: "special_entitlement_id_invalid" });
  }
  const { data, error } = await supabase.rpc("claim_special_player_entitlement", {
    p_user_id: userId,
    p_club_id: clubId,
    p_entitlement_id: entitlementId,
  });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: "special_entitlement_claim_invalid" });
    if (error.code === "42501") return reply.code(403).send({ error: "club_owner_required" });
    if (error.code === "P0002") return reply.code(404).send({ error: "special_entitlement_not_found" });
    request.log.error({ err: error }, "special player entitlement claim failed");
    return reply.code(500).send({ error: "special_entitlement_claim_failed" });
  }
  return { success: true, playerId: data };
});

app.get("/clubs/me/special-player-packs", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const [packs, economy] = await Promise.all([
    supabase.from("special_player_packs").select("pack_key,title,price").eq("active", true).order("price"),
    supabase.from("club_economy").select("balance").eq("club_id", clubId).single(),
  ]);
  if (packs.error || economy.error) {
    request.log.error({ err: packs.error ?? economy.error }, "special player packs lookup failed");
    return reply.code(500).send({ error: "special_packs_load_failed" });
  }
  return { packs: packs.data ?? [], balance: economy.data.balance };
});

app.post<{ Body: { packKey?: string; idempotencyKey?: string } }>("/clubs/me/special-player-packs/open", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { packKey, idempotencyKey } = request.body ?? {};
  if (typeof packKey !== "string" || !["epic", "legendary", "iconic"].includes(packKey) ||
      typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 1 || idempotencyKey.trim().length > 160) {
    return reply.code(400).send({ error: "special_pack_input_invalid" });
  }
  const { data, error } = await supabase.rpc("open_special_player_pack", {
    p_user_id: userId,
    p_club_id: clubId,
    p_pack_key: packKey,
    p_idempotency_key: idempotencyKey.trim(),
  });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: "special_pack_input_invalid" });
    if (error.code === "42501") return reply.code(403).send({ error: "club_owner_required" });
    if (error.code === "P0002") {
      if (error.message?.includes("pool_empty")) return reply.code(409).send({ error: "special_pack_pool_empty" });
      return reply.code(404).send({ error: "special_pack_unavailable" });
    }
    if (error.message?.includes("insufficient_funds")) return reply.code(409).send({ error: "insufficient_funds" });
    if (error.code === "23505") return reply.code(409).send({ error: "special_pack_idempotency_conflict" });
    request.log.error({ err: error }, "special player pack opening failed");
    return reply.code(500).send({ error: "special_pack_open_failed" });
  }
  const opening = Array.isArray(data) ? data[0] : data;
  if (!opening) return reply.code(500).send({ error: "special_pack_open_failed" });
  return {
    openingId: opening.opening_id,
    playerId: opening.player_id,
    packKey: opening.pack_key,
    chargedAmount: opening.charged_amount,
    balance: opening.balance,
  };
});

app.put<{ Params: { id: string }; Body: { catalogPlayerId?: string } }>("/admin/competitions/:id/special-player-reward", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let admin;
  try { admin = await requireAdmin(userId); }
  catch (error) {
    request.log.error({ err: error }, "admin permission lookup failed");
    return reply.code(500).send({ error: "admin_permission_lookup_failed" });
  }
  if (!admin.allowed) return reply.code(403).send({ error: "admin_access_required" });
  const competitionId = request.params.id;
  const catalogPlayerId = request.body?.catalogPlayerId;
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(competitionId) || typeof catalogPlayerId !== "string" || !uuidPattern.test(catalogPlayerId)) {
    return reply.code(400).send({ error: "special_reward_input_invalid" });
  }
  const [competition, player] = await Promise.all([
    supabase.from("competitions").select("id,competition_type,status").eq("id", competitionId).maybeSingle(),
    supabase.from("player_catalog").select("id").eq("id", catalogPlayerId).eq("player_class", "special").eq("active", true).maybeSingle(),
  ]);
  if (competition.error || player.error) {
    request.log.error({ err: competition.error ?? player.error }, "special reward validation failed");
    return reply.code(500).send({ error: "special_reward_validation_failed" });
  }
  if (!competition.data) return reply.code(404).send({ error: "competition_not_found" });
  if (!["cup", "league", "tournament"].includes(competition.data.competition_type) || competition.data.status === "completed" || competition.data.status === "cancelled") {
    return reply.code(409).send({ error: "competition_not_configurable" });
  }
  if (!player.data) return reply.code(404).send({ error: "active_special_player_not_found" });
  const { error } = await supabase.from("competition_special_player_rewards").upsert({
    competition_id: competitionId, catalog_player_id: catalogPlayerId,
  }, { onConflict: "competition_id" });
  if (error) {
    request.log.error({ err: error }, "special competition reward configuration failed");
    return reply.code(500).send({ error: "special_reward_save_failed" });
  }
  return { configured: true, competitionId, catalogPlayerId };
});

app.post<{ Body: { clubId?: string; catalogPlayerId?: string; referenceId?: string; idempotencyKey?: string } }>("/admin/special-event-rewards/issue", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let admin;
  try { admin = await requireAdmin(userId); }
  catch (error) {
    request.log.error({ err: error }, "admin permission lookup failed");
    return reply.code(500).send({ error: "admin_permission_lookup_failed" });
  }
  if (!admin.allowed) return reply.code(403).send({ error: "admin_access_required" });
  const { clubId, catalogPlayerId, referenceId, idempotencyKey } = request.body ?? {};
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof clubId !== "string" || !uuidPattern.test(clubId) ||
      typeof catalogPlayerId !== "string" || !uuidPattern.test(catalogPlayerId) ||
      typeof referenceId !== "string" || referenceId.trim().length < 1 || referenceId.trim().length > 160 ||
      typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 1 || idempotencyKey.trim().length > 160) {
    return reply.code(400).send({ error: "special_event_reward_input_invalid" });
  }
  const { data, error } = await supabase.rpc("issue_special_player_entitlement", {
    p_club_id: clubId, p_catalog_player_id: catalogPlayerId, p_source: "special_event",
    p_reference_id: referenceId.trim(), p_idempotency_key: idempotencyKey.trim(),
  });
  if (error) {
    if (error.code === "P0002") return reply.code(404).send({ error: "active_special_player_not_found" });
    if (error.code === "23505") return reply.code(409).send({ error: "special_event_reward_conflict" });
    request.log.error({ err: error }, "special event reward issue failed");
    return reply.code(500).send({ error: "special_event_reward_issue_failed" });
  }
  return { issued: true, entitlementId: data, clubId };
});

app.get<{ Querystring: { class?: string } }>("/players/catalog", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  const playerClass = request.query.class;
  if (playerClass !== undefined && !["professional", "special"].includes(playerClass)) {
    return reply.code(400).send({ error: "player_catalog_class_invalid" });
  }
  let query = supabase.from("player_catalog")
    .select("id, full_name, birth_date, nationality_code, position, player_class, special_tier, overall, potential, release_clause, weekly_wage")
    .eq("active", true);
  if (playerClass) query = query.eq("player_class", playerClass);
  const { data, error } = await query.order("overall", { ascending: false }).order("full_name", { ascending: true }).limit(200);
  if (error) {
    request.log.error({ err: error }, "player catalog lookup failed");
    return reply.code(500).send({ error: "player_catalog_load_failed" });
  }
  return { players: data ?? [] };
});

app.get("/clubs/me/players", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });

  const { data, error } = await supabase.from("players")
    .select("id, full_name, birth_date, nationality_code, position, overall, potential, fitness, morale, contract_until, weekly_wage, player_class, ordinary_tier, release_clause, acquisition_source, squad_slot:club_squad_slots(slot_no)")
    .eq("club_id", clubId).order("overall", { ascending: false }).order("full_name", { ascending: true });
  if (error) {
    request.log.error({ err: error }, "club roster lookup failed");
    return reply.code(500).send({ error: "players_load_failed" });
  }
  return { players: data ?? [] };
});

app.post<{ Body: { playerId?: string; contractUntil?: string; weeklyWage?: number } }>("/clubs/me/players/renew-contract", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) { request.log.error({ err: error }, "club ownership lookup failed"); return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { playerId, contractUntil, weeklyWage } = request.body ?? {};
  if (typeof playerId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(playerId) ||
      typeof contractUntil !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(contractUntil) ||
      !Number.isSafeInteger(weeklyWage) || weeklyWage! < 0 || weeklyWage! > 100000000) {
    return reply.code(400).send({ error: "player_contract_input_invalid" });
  }
  const { error } = await supabase.rpc("renew_player_contract", {
    p_club_id: clubId, p_player_id: playerId, p_contract_until: contractUntil, p_weekly_wage: weeklyWage,
  });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: "player_contract_input_invalid" });
    if (error.code === "P0002") return reply.code(404).send({ error: "player_not_owned" });
    request.log.error({ err: error }, "player contract renewal failed");
    return reply.code(500).send({ error: "player_contract_renewal_failed" });
  }
  return { renewed: true };
});

app.get("/clubs/me/training-plan", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) { request.log.error({ err: error }, "club ownership lookup failed"); return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data, error } = await supabase.from("club_training_preferences").select("plan").eq("club_id", clubId).maybeSingle();
  if (error) { request.log.error({ err: error }, "training plan lookup failed"); return reply.code(500).send({ error: "training_plan_load_failed" }); }
  return { plan: data?.plan ?? "balanced" };
});

app.post<{ Body: { plan?: string } }>("/clubs/me/training-plan", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) { request.log.error({ err: error }, "club ownership lookup failed"); return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const plan = request.body?.plan;
  if (typeof plan !== "string" || !["balanced","development","recovery"].includes(plan)) return reply.code(400).send({ error: "training_plan_invalid" });
  const { error } = await supabase.rpc("set_club_training_plan", { p_club_id: clubId, p_plan: plan });
  if (error) { request.log.error({ err: error }, "training plan update failed"); return reply.code(500).send({ error: "training_plan_update_failed" }); }
  return { plan };
});

app.get("/market", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  try {
    const { data, error } = await supabase.from("transfer_listings")
      .select("id, asking_price, listed_at, expires_at, player:players(id, full_name, position, overall, potential, nationality_code), seller:clubs!transfer_listings_seller_club_id_fkey(id, name, slug)")
      .eq("status", "listed").or("expires_at.is.null,expires_at.gt." + new Date().toISOString()).order("listed_at", { ascending: false }).limit(50);
    if (error) throw error;
    return { listings: data ?? [] };
  } catch (error) {
    request.log.error({ err: error }, "transfer market lookup failed");
    return reply.code(500).send({ error: "market_load_failed" });
  }
});

app.get("/clubs/me/transfer-listings", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data, error } = await supabase.from("transfer_listings")
    .select("id, player_id, asking_price, listed_at, expires_at, status")
    .eq("seller_club_id", clubId).eq("status", "listed").order("listed_at", { ascending: false });
  if (error) {
    request.log.error({ err: error }, "club transfer listings lookup failed");
    return reply.code(500).send({ error: "transfer_listings_load_failed" });
  }
  return { listings: data ?? [] };
});

app.post<{ Body: { playerId?: string; askingPrice?: number } }>("/clubs/me/transfer-listings", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { playerId, askingPrice } = request.body ?? {};
  if (typeof playerId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(playerId) ||
      !Number.isSafeInteger(askingPrice) || askingPrice! < 1 || askingPrice! > 1000000000000) {
    return reply.code(400).send({ error: "transfer_input_invalid" });
  }
  const { data, error } = await supabase.rpc("list_player_for_transfer", {
    p_club_id: clubId, p_player_id: playerId, p_asking_price: askingPrice,
  });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: "transfer_player_invalid_or_not_owned" });
    if (error.code === "23505") return reply.code(409).send({ error: "transfer_already_listed" });
    request.log.error({ err: error }, "player listing failed");
    return reply.code(500).send({ error: "transfer_listing_failed" });
  }
  return reply.code(201).send({ listingId: data });
});

app.post<{ Body: { listingId?: string } }>("/market/buy", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const listingId = request.body?.listingId;
  if (typeof listingId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(listingId)) {
    return reply.code(400).send({ error: "transfer_listing_id_invalid" });
  }
  const { error } = await supabase.rpc("buy_transfer_listing", { p_buyer_club_id: clubId, p_listing_id: listingId });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: error.message.includes("insufficient_funds") ? "insufficient_funds" : "transfer_unavailable" });
    if (error.code === "P0002") return reply.code(404).send({ error: "transfer_listing_not_found" });
    request.log.error({ err: error }, "transfer purchase failed");
    return reply.code(500).send({ error: "transfer_purchase_failed" });
  }
  return { success: true };
});

app.post<{ Body: { listingId?: string } }>("/clubs/me/transfer-listings/withdraw", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const listingId = request.body?.listingId;
  if (typeof listingId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(listingId)) {
    return reply.code(400).send({ error: "transfer_listing_id_invalid" });
  }
  const { error } = await supabase.rpc("withdraw_transfer_listing", { p_club_id: clubId, p_listing_id: listingId });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: "transfer_listing_not_owned_or_unavailable" });
    if (error.code === "P0002") return reply.code(404).send({ error: "transfer_listing_not_found" });
    request.log.error({ err: error }, "transfer listing withdrawal failed");
    return reply.code(500).send({ error: "transfer_withdraw_failed" });
  }
  return { success: true };
});

app.get("/inbox", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  const { data, error } = await supabase.from("game_inbox")
    .select("id, category, title, body, payload, read_at, created_at")
    .eq("user_id", userId).order("created_at", { ascending: false }).limit(50);
  if (error) {
    request.log.error({ err: error }, "inbox lookup failed");
    return reply.code(500).send({ error: "inbox_load_failed" });
  }
  return { messages: data ?? [] };
});

app.post<{ Body: { formation?: string; mentality?: string; tempo?: string; pressing?: string } }>(
  "/clubs/me/tactics",
  async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    let clubId: string | null;
    try { clubId = await ownedClubId(userId); }
    catch (error) {
      request.log.error({ err: error }, "club ownership lookup failed");
      return reply.code(500).send({ error: "club_lookup_failed" });
    }
    if (!clubId) return reply.code(404).send({ error: "club_not_found" });

    const { formation, mentality, tempo, pressing } = request.body ?? {};
    if (formation !== undefined && !/^(4-4-2|4-3-3|4-2-3-1|3-5-2|5-3-2)$/.test(formation)) {
      return reply.code(400).send({ error: "formation_invalid" });
    }
    if (mentality !== undefined && !["very_defensive", "defensive", "balanced", "attacking", "very_attacking"].includes(mentality)) {
      return reply.code(400).send({ error: "mentality_invalid" });
    }
    if (tempo !== undefined && !["slow", "normal", "fast"].includes(tempo)) {
      return reply.code(400).send({ error: "tempo_invalid" });
    }
    if (pressing !== undefined && !["low", "standard", "high"].includes(pressing)) {
      return reply.code(400).send({ error: "pressing_invalid" });
    }
    const { data, error } = await supabase.from("club_tactics").upsert({
      club_id: clubId,
      ...(formation !== undefined ? { formation } : {}),
      ...(mentality !== undefined ? { mentality } : {}),
      ...(tempo !== undefined ? { tempo } : {}),
      ...(pressing !== undefined ? { pressing } : {}),
      updated_at: new Date().toISOString(),
    }).select("formation, mentality, tempo, pressing").single();
    if (error) {
      request.log.error({ err: error }, "tactics update failed");
      return reply.code(500).send({ error: "tactics_update_failed" });
    }
    return { tactics: data };
  },
);

app.post<{ Body: { playerIds?: string[] } }>("/clubs/me/lineup", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const playerIds = request.body?.playerIds;
  if (!Array.isArray(playerIds) || playerIds.length !== 11 ||
      playerIds.some((id) => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) ||
      new Set(playerIds).size !== 11) {
    return reply.code(400).send({ error: "lineup_requires_11_unique_player_ids" });
  }
  const { error } = await supabase.rpc("set_club_lineup", {
    p_club_id: clubId,
    p_player_ids: playerIds,
  });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: "lineup_players_invalid_or_not_owned" });
    request.log.error({ err: error }, "lineup update failed");
    return reply.code(500).send({ error: "lineup_update_failed" });
  }
  return { success: true };
});


app.get<{ Querystring: { q?: string } }>("/clubs/search", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  const query = String(request.query.q ?? "").trim();
  if (query.length < 2 || query.length > 80) return reply.code(400).send({ error: "club_search_query_invalid" });
  let ownClubId: string | null;
  try { ownClubId = await ownedClubId(userId); } catch {
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const searches = await Promise.all([
    uuidPattern.test(query)
      ? supabase.from("clubs").select("id,name,slug,city").eq("is_test", false).eq("id", query).limit(5)
      : supabase.from("clubs").select("id,name,slug,city").eq("is_test", false).ilike("name", `%${query.replace(/[%_]/g, "")}%`).limit(10),
    supabase.from("clubs").select("id,name,slug,city").eq("is_test", false).ilike("slug", `%${query.replace(/[%_]/g, "")}%`).limit(10),
  ]);
  const error = searches.find((result) => result.error)?.error;
  if (error) {
    request.log.error({ err: error }, "club search failed");
    return reply.code(500).send({ error: "club_search_failed" });
  }
  const unique = new Map<string, { id: string; name: string; slug: string; city: string | null }>();
  for (const result of searches) for (const club of result.data ?? []) {
    if (club.id !== ownClubId) unique.set(club.id, club);
  }
  return { clubs: [...unique.values()].slice(0, 10) };
});

app.get("/clubs/me/friendlies", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch (error) {
    request.log.error({ err: error }, "friendly club lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data: requests, error } = await supabase.from("friendly_match_requests")
    .select("id,requester_user_id,requester_club_id,opponent_club_id,mode,kickoff_at,status,match_id,responded_at,created_at")
    .or(`requester_club_id.eq.${clubId},opponent_club_id.eq.${clubId}`)
    .order("created_at", { ascending: false }).limit(40);
  if (error) {
    request.log.error({ err: error }, "friendly requests lookup failed");
    return reply.code(500).send({ error: "friendly_requests_load_failed" });
  }
  const clubIds = [...new Set((requests ?? []).flatMap((item) => [item.requester_club_id, item.opponent_club_id]))];
  const { data: clubs, error: clubsError } = clubIds.length
    ? await supabase.from("clubs").select("id,name,slug").in("id", clubIds)
    : { data: [], error: null };
  if (clubsError) return reply.code(500).send({ error: "friendly_club_names_load_failed" });
  const clubMap = new Map((clubs ?? []).map((club) => [club.id, club]));
  return {
    clubId,
    requests: (requests ?? []).map((item) => ({
      ...item,
      requesterClubName: clubMap.get(item.requester_club_id)?.name ?? "باشگاه",
      opponentClubName: clubMap.get(item.opponent_club_id)?.name ?? "باشگاه",
      direction: item.requester_club_id === clubId ? "outgoing" : "incoming",
    })),
  };
});

app.post<{ Body: { opponentClubId?: string; opponentQuery?: string; mode?: "immediate" | "scheduled"; kickoffAt?: string } }>(
  "/clubs/me/friendlies", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    let clubId: string | null;
    try { clubId = await ownedClubId(userId); } catch (error) {
      request.log.error({ err: error }, "friendly requester club lookup failed");
      return reply.code(500).send({ error: "club_lookup_failed" });
    }
    if (!clubId) return reply.code(404).send({ error: "club_not_found" });
    const body = request.body ?? {};
    const mode = body.mode;
    if (mode !== "immediate" && mode !== "scheduled") return reply.code(400).send({ error: "friendly_mode_invalid" });
    let opponentClubId = typeof body.opponentClubId === "string" ? body.opponentClubId : "";
    if (!opponentClubId && typeof body.opponentQuery === "string") {
      const query = body.opponentQuery.trim();
      if (query.length < 2 || query.length > 80) return reply.code(400).send({ error: "club_search_query_invalid" });
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const { data: found, error: searchError } = uuidPattern.test(query)
        ? await supabase.from("clubs").select("id,name").eq("id", query).limit(2)
        : await supabase.from("clubs").select("id,name").ilike("name", `%${query.replace(/[%_]/g, "")}%`).limit(2);
      if (searchError) return reply.code(500).send({ error: "club_search_failed" });
      if (!found?.length) return reply.code(404).send({ error: "friendly_opponent_not_found" });
      if (found.length > 1) return reply.code(409).send({ error: "club_search_ambiguous", clubs: found });
      opponentClubId = found[0]!.id;
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(opponentClubId)) {
      return reply.code(400).send({ error: "friendly_opponent_invalid" });
    }
    let kickoffAt: string | null = null;
    if (mode === "scheduled") {
      const timestamp = typeof body.kickoffAt === "string" ? Date.parse(body.kickoffAt) : Number.NaN;
      if (!Number.isFinite(timestamp) || timestamp < Date.now() + 5 * 60_000 || timestamp > Date.now() + 30 * 86400_000) {
        return reply.code(400).send({ error: "friendly_kickoff_invalid" });
      }
      kickoffAt = new Date(timestamp).toISOString();
    }
    const { data, error } = await supabase.rpc("create_friendly_match_request", {
      p_user_id: userId, p_opponent_club_id: opponentClubId, p_mode: mode, p_kickoff_at: kickoffAt,
    });
    if (error) {
      if (error.code === "23505" || error.message.includes("friendly_daily_limit_reached")) {
        return reply.code(409).send({ error: "friendly_daily_limit_reached" });
      }
      if (error.code === "P0002") return reply.code(404).send({ error: error.message });
      if (error.code === "22023") return reply.code(400).send({ error: error.message });
      if (error.code === "42501") return reply.code(403).send({ error: error.message });
      request.log.error({ err: error }, "friendly request creation failed");
      return reply.code(500).send({ error: "friendly_request_create_failed" });
    }
    return { request: data };
  }
);

app.post<{ Params: { requestId: string }; Body: { accept?: boolean } }>(
  "/clubs/me/friendlies/:requestId/respond", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const requestId = request.params.requestId;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      return reply.code(400).send({ error: "friendly_request_id_invalid" });
    }
    if (typeof request.body?.accept !== "boolean") return reply.code(400).send({ error: "friendly_response_invalid" });
    const { data, error } = await supabase.rpc("respond_friendly_match_request", {
      p_request_id: requestId, p_user_id: userId, p_accept: request.body.accept,
    });
    if (error) {
      if (error.code === "P0002") return reply.code(404).send({ error: error.message });
      if (error.code === "42501") return reply.code(403).send({ error: "friendly_response_not_authorized" });
      if (error.message.includes("friendly_daily_limit_reached")) return reply.code(409).send({ error: "friendly_daily_limit_reached" });
      if (error.code === "22023" || error.code === "23505") return reply.code(409).send({ error: error.message });
      request.log.error({ err: error }, "friendly request response failed");
      return reply.code(500).send({ error: "friendly_response_failed" });
    }
    const result = data as Record<string, unknown>;
    let resolved: unknown = null;
    if (result.immediate === true && typeof result.matchId === "string") {
      const resolution = await supabase.rpc("resolve_match", { p_match_id: result.matchId });
      if (!resolution.error) resolved = resolution.data;
      else request.log.error({ err: resolution.error, matchId: result.matchId }, "immediate friendly resolution deferred to worker");
    }
    return { result, match: resolved, resolutionPending: result.immediate === true && !resolved };
  }
);

app.get("/clubs/me/matches", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data, error } = await supabase.from("matches")
    .select("id, competition_id, home_club_id, away_club_id, kickoff_at, status, home_score, away_score, competition:competitions(name, competition_type, season)")
    .or(`home_club_id.eq.${clubId},away_club_id.eq.${clubId}`)
    .order("kickoff_at", { ascending: false }).limit(30);
  if (error) {
    request.log.error({ err: error }, "club matches lookup failed");
    return reply.code(500).send({ error: "matches_load_failed" });
  }
  return { matches: data ?? [] };
});

app.get<{ Params: { matchId: string } }>("/clubs/me/matches/:matchId/simulation", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  const matchId = request.params.matchId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(matchId)) {
    return reply.code(400).send({ error: "match_id_invalid" });
  }
  const { data: match, error: matchError } = await supabase.from("matches")
    .select("id,competition_id,home_club_id,away_club_id,kickoff_at,status,home_score,away_score,match_data")
    .eq("id", matchId).maybeSingle();
  if (matchError) {
    request.log.error({ err: matchError }, "match simulation lookup failed");
    return reply.code(500).send({ error: "match_simulation_load_failed" });
  }
  if (!match) return reply.code(404).send({ error: "match_not_found" });
  const { data: membership, error: membershipError } = await supabase.from("club_memberships")
    .select("club_id").eq("user_id", userId).eq("role", "owner")
    .in("club_id", [match.home_club_id, match.away_club_id]).limit(1).maybeSingle();
  if (membershipError) {
    request.log.error({ err: membershipError }, "match simulation ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!membership) return reply.code(403).send({ error: "match_not_owned" });
  if (match.status !== "completed") return reply.code(409).send({ error: "match_not_completed" });

  const [home, away, competition] = await Promise.all([
    supabase.from("clubs").select("name").eq("id", match.home_club_id).maybeSingle(),
    supabase.from("clubs").select("name").eq("id", match.away_club_id).maybeSingle(),
    match.competition_id
      ? supabase.from("competitions").select("name,competition_type,season").eq("id", match.competition_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (home.error || away.error || competition.error) {
    request.log.error({ home: home.error, away: away.error, competition: competition.error }, "match simulation metadata lookup failed");
    return reply.code(500).send({ error: "match_simulation_metadata_failed" });
  }
  const matchData = (match.match_data ?? {}) as Record<string, unknown>;
  return {
    match: {
      id: match.id,
      status: match.status,
      kickoffAt: match.kickoff_at,
      homeScore: match.home_score,
      awayScore: match.away_score,
      homeName: home.data?.name ?? "میزبان",
      awayName: away.data?.name ?? "میهمان",
      competition: competition.data,
      simulation: (matchData.simulation as Record<string, unknown> | undefined) ?? null,
    },
  };
});

app.post<{ Params: { matchId: string } }>("/clubs/me/matches/:matchId/resolve", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  const matchId = request.params.matchId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(matchId)) {
    return reply.code(400).send({ error: "match_id_invalid" });
  }

  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });

  const { data: match, error: matchError } = await supabase.from("matches")
    .select("id, home_club_id, away_club_id, kickoff_at, status")
    .eq("id", matchId).maybeSingle();
  if (matchError) {
    request.log.error({ err: matchError }, "match lookup failed");
    return reply.code(500).send({ error: "match_lookup_failed" });
  }
  if (!match) return reply.code(404).send({ error: "match_not_found" });
  if (match.home_club_id !== clubId && match.away_club_id !== clubId) {
    return reply.code(403).send({ error: "match_not_owned" });
  }
  if (new Date(match.kickoff_at).getTime() > Date.now()) {
    return reply.code(409).send({ error: "match_not_started" });
  }

  const { data, error } = await supabase.rpc("resolve_match", { p_match_id: matchId });
  if (error) {
    if (error.message.includes("match_not_started")) return reply.code(409).send({ error: "match_not_started" });
    if (error.message.includes("match_not_resolvable")) return reply.code(409).send({ error: "match_not_resolvable" });
    request.log.error({ err: error }, "match resolution failed");
    return reply.code(500).send({ error: "match_resolution_failed" });
  }
  return { match: data };
});

app.get("/competitions", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  const { data, error } = await supabase.from("competitions")
    .select("id, name, competition_type, season, status, starts_at")
    .in("status", ["scheduled", "running"])
    .order("starts_at", { ascending: true, nullsFirst: false }).limit(50);
  if (error) {
    request.log.error({ err: error }, "competitions lookup failed");
    return reply.code(500).send({ error: "competitions_load_failed" });
  }
  return { competitions: data ?? [] };
});

app.get<{ Params: { competitionId: string } }>("/competitions/:competitionId/standings", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  const competitionId = request.params.competitionId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(competitionId)) {
    return reply.code(400).send({ error: "competition_id_invalid" });
  }
  const { data, error } = await supabase.from("competition_entries")
    .select("club_id, points, played, wins, draws, losses, goals_for, goals_against, club:clubs(name, slug)")
    .eq("competition_id", competitionId)
    .order("points", { ascending: false })
    .order("goals_for", { ascending: false })
    .order("goals_against", { ascending: true })
    .limit(100);
  if (error) {
    request.log.error({ err: error }, "competition standings lookup failed");
    return reply.code(500).send({ error: "competition_standings_load_failed" });
  }
  return { standings: data ?? [] };
});

app.post<{ Body: { fullName?: string; birthDate?: string; position?: string; potential?: number } }>("/clubs/me/academy", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });

  const { fullName, birthDate, position, potential } = request.body ?? {};
  if (typeof fullName !== "string" || fullName.trim().length < 2 || fullName.trim().length > 80 ||
      typeof birthDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) ||
      typeof position !== "string" || !["GK","CB","LB","RB","DM","CM","AM","LW","RW","ST"].includes(position) ||
      !Number.isInteger(potential) || potential! < 1 || potential! > 100) {
    return reply.code(400).send({ error: "academy_input_invalid" });
  }
  const { data, error } = await supabase.rpc("recruit_academy_player", {
    p_club_id: clubId, p_full_name: fullName.trim(), p_birth_date: birthDate,
    p_position: position, p_potential: potential,
  });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: "academy_input_invalid" });
    request.log.error({ err: error }, "academy recruitment failed");
    return reply.code(500).send({ error: "academy_recruitment_failed" });
  }
  return reply.code(201).send({ prospectId: data });
});

app.get("/clubs/me/staff", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data, error } = await supabase.from("club_staff")
    .select("id, full_name, staff_role, staff_tier, specialty, skill, weekly_wage, signing_fee, generated_source, effect_profile, contract_until, hired_at, released_at")
    .eq("club_id", clubId).order("hired_at", { ascending: false }).limit(100);
  if (error) {
    request.log.error({ err: error }, "staff lookup failed");
    return reply.code(500).send({ error: "staff_load_failed" });
  }
  return { staff: data ?? [] };
});

app.post<{ Body: { fullName?: string; staffRole?: string; staffTier?: string; specialty?: string; skill?: number; weeklyWage?: number; contractUntil?: string; idempotencyKey?: string } }>("/clubs/me/staff", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { fullName, staffRole, staffTier, specialty, skill, weeklyWage, contractUntil, idempotencyKey } = request.body ?? {};
  if (typeof fullName !== "string" || fullName.trim().length < 2 || fullName.trim().length > 80 ||
      typeof staffRole !== "string" || !["head_coach","coach","technical","medical","fitness","transfer_director"].includes(staffRole) ||
      !["ordinary","professional","legendary"].includes(staffTier ?? "ordinary") ||
      (specialty !== undefined && (typeof specialty !== "string" || specialty.length > 80)) ||
      !Number.isInteger(skill) || skill! < 1 || skill! > 100 ||
      !Number.isSafeInteger(weeklyWage) || weeklyWage! < 0 || weeklyWage! > 100000000 ||
      typeof contractUntil !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(contractUntil) ||
      typeof idempotencyKey !== "string" || idempotencyKey.length < 1 || idempotencyKey.length > 160) {
    return reply.code(400).send({ error: "staff_input_invalid" });
  }
  const { data, error } = await supabase.rpc("hire_club_staff", {
    p_club_id: clubId, p_full_name: fullName.trim(), p_staff_role: staffRole,
    p_specialty: specialty ?? null, p_skill: skill, p_weekly_wage: weeklyWage,
    p_contract_until: contractUntil, p_idempotency_key: idempotencyKey, p_staff_tier: staffTier ?? "ordinary",
  });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: error.message === "insufficient_funds" ? "insufficient_funds" : "staff_input_invalid" });
    request.log.error({ err: error }, "staff hiring failed");
    return reply.code(500).send({ error: "staff_hiring_failed" });
  }
  return reply.code(201).send({ staffId: data });
});

app.post<{ Body: { staffId?: string } }>("/clubs/me/staff/release", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const staffId = request.body?.staffId;
  if (typeof staffId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(staffId)) {
    return reply.code(400).send({ error: "staff_id_invalid" });
  }
  const { data, error } = await supabase.rpc("release_club_staff", { p_club_id: clubId, p_staff_id: staffId });
  if (error) {
    request.log.error({ err: error }, "staff release failed");
    return reply.code(500).send({ error: "staff_release_failed" });
  }
  if (!data) return reply.code(404).send({ error: "active_staff_not_found" });
  return { released: true };
});

app.get("/clubs/me/academy", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data, error } = await supabase.from("academy_players")
    .select("id, full_name, birth_date, position, potential, development, status, created_at")
    .eq("club_id", clubId).order("created_at", { ascending: true }).limit(100);
  if (error) {
    request.log.error({ err: error }, "academy lookup failed");
    return reply.code(500).send({ error: "academy_load_failed" });
  }
  return { prospects: data ?? [] };
});

app.post<{ Body: { academyPlayerId?: string } }>("/clubs/me/academy/promote", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) {
    request.log.error({ err: error }, "club ownership lookup failed");
    return reply.code(500).send({ error: "club_lookup_failed" });
  }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const academyPlayerId = request.body?.academyPlayerId;
  if (typeof academyPlayerId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(academyPlayerId)) {
    return reply.code(400).send({ error: "academy_player_id_invalid" });
  }
  const { data, error } = await supabase.rpc("promote_academy_player", {
    p_club_id: clubId,
    p_academy_player_id: academyPlayerId,
  });
  if (error) {
    if (error.code === "22023") return reply.code(400).send({ error: "academy_prospect_unavailable" });
    request.log.error({ err: error }, "academy promotion failed");
    return reply.code(500).send({ error: "academy_promotion_failed" });
  }
  return reply.code(201).send({ playerId: data });
});

app.get("/clubs/me/finance", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) { request.log.error({ err: error }, "club ownership lookup failed"); return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });

  const [economy, ledger] = await Promise.all([
    supabase.from("club_economy").select("balance, updated_at").eq("club_id", clubId).single(),
    supabase.from("ledger_transactions")
      .select("id, reason, created_at, entries:ledger_entries(amount, memo)")
      .eq("club_id", clubId).order("created_at", { ascending: false }).limit(50),
  ]);
  if (economy.error || ledger.error) {
    request.log.error({ economy: economy.error, ledger: ledger.error }, "club finance lookup failed");
    return reply.code(500).send({ error: "club_finance_load_failed" });
  }
  return { balance: economy.data.balance, updatedAt: economy.data.updated_at, transactions: ledger.data ?? [] };
});

app.get("/clubs/me/missions", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) { request.log.error({ err: error }, "club ownership lookup failed"); return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data, error } = await supabase.from("mission_definitions")
    .select("id,title,description,mission_type,target_count,reward_coins,progress:club_mission_progress(progress,claimed_at)")
    .eq("active", true).order("id");
  if (error) { request.log.error({ err: error }, "mission list failed"); return reply.code(500).send({ error: "missions_load_failed" }); }
  return { missions: (data ?? []).map((mission: any) => ({ ...mission, progress: mission.progress?.[0]?.progress ?? 0, claimedAt: mission.progress?.[0]?.claimed_at ?? null })) };
});

app.post<{ Body: { missionId?: string } }>("/clubs/me/missions/claim", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); }
  catch (error) { request.log.error({ err: error }, "club ownership lookup failed"); return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const missionId = request.body?.missionId;
  if (typeof missionId !== "string" || !/^[a-z0-9_]{2,80}$/.test(missionId)) return reply.code(400).send({ error: "mission_id_invalid" });
  const { data, error } = await supabase.rpc("claim_club_mission", { p_club_id: clubId, p_mission_id: missionId });
  if (error) {
    if (error.code === "22023") return reply.code(409).send({ error: "mission_incomplete" });
    if (error.code === "23505") return reply.code(409).send({ error: "mission_already_claimed" });
    if (error.code === "P0002") return reply.code(404).send({ error: "mission_unavailable" });
    request.log.error({ err: error }, "mission reward claim failed");
    return reply.code(500).send({ error: "mission_claim_failed" });
  }
  return { claimed: true, reward: data };
});

app.get("/unions", async (_request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const { data, error } = await supabase.from("club_unions")
    .select("id,name,tag,leader_club_id,created_at,members:club_union_members(count)")
    .order("created_at", { ascending: false }).limit(100);
  if (error) { app.log.error({ err: error }, "union list failed"); return reply.code(500).send({ error: "unions_load_failed" }); }
  return { unions: data ?? [] };
});

app.post<{ Body: { name?: string; tag?: string } }>("/clubs/me/unions", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch { return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { name, tag } = request.body ?? {};
  if (typeof name !== "string" || name.trim().length < 3 || name.trim().length > 60 ||
      typeof tag !== "string" || !/^[a-z0-9]{2,6}$/i.test(tag)) return reply.code(400).send({ error: "union_input_invalid" });
  const { data, error } = await supabase.rpc("create_club_union", { p_club_id: clubId, p_name: name.trim(), p_tag: tag.toUpperCase() });
  if (error) {
    if (error.code === "23505") return reply.code(409).send({ error: "union_name_tag_or_membership_conflict" });
    request.log.error({ err: error }, "union creation failed");
    return reply.code(500).send({ error: "union_create_failed" });
  }
  return reply.code(201).send({ unionId: data });
});

app.post<{ Body: { unionId?: string } }>("/clubs/me/unions/join", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch { return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const unionId = request.body?.unionId;
  if (typeof unionId !== "string" || !/^[0-9a-f-]{36}$/i.test(unionId)) return reply.code(400).send({ error: "union_id_invalid" });
  const { error } = await supabase.rpc("join_club_union", { p_club_id: clubId, p_union_id: unionId });
  if (error) {
    if (error.code === "23505") return reply.code(409).send({ error: "club_already_in_union" });
    if (error.code === "22023") return reply.code(409).send({ error: "union_full" });
    if (error.code === "P0002") return reply.code(404).send({ error: "union_not_found" });
    request.log.error({ err: error }, "union join failed");
    return reply.code(500).send({ error: "union_join_failed" });
  }
  return { joined: true };
});

app.post<{ Body: { action?: string; telegramUserId?: number; telegramChatId?: number; opponentClubId?: string; challengeId?: string; kickoffAt?: string } }>("/internal/telegram-groups/challenge", async (request, reply) => {
  if (!supabase || !botInternalSecret) return reply.code(503).send({ error: "group_challenges_not_configured" });
  const supplied = request.headers["x-bot-internal-secret"];
  if (typeof supplied !== "string") return reply.code(401).send({ error: "bot_auth_required" });
  const expected = Buffer.from(botInternalSecret);
  const actual = Buffer.from(supplied);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reply.code(401).send({ error: "bot_auth_invalid" });
  const { action, telegramUserId, telegramChatId, opponentClubId, challengeId, kickoffAt } = request.body ?? {};
  if (!Number.isSafeInteger(telegramUserId) || !Number.isSafeInteger(telegramChatId) || !["create","accept"].includes(action ?? "")) {
    return reply.code(400).send({ error: "group_challenge_input_invalid" });
  }
  const { data: user, error: userError } = await supabase.from("game_users").select("id")
    .eq("telegram_user_id", telegramUserId).maybeSingle();
  if (userError) return reply.code(500).send({ error: "group_challenge_user_lookup_failed" });
  if (!user) return reply.code(404).send({ error: "telegram_user_not_registered" });
  const { data: group, error: groupError } = await supabase.from("telegram_game_groups")
    .select("telegram_chat_id,linked_by_user_id").eq("telegram_chat_id", telegramChatId).maybeSingle();
  if (groupError) return reply.code(500).send({ error: "telegram_group_lookup_failed" });
  if (!group) return reply.code(404).send({ error: "telegram_group_not_linked" });
  if (group.linked_by_user_id !== user.id) return reply.code(403).send({ error: "telegram_group_owner_required" });
  const { data: membership, error: membershipError } = await supabase.from("club_memberships")
    .select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
  if (membershipError) return reply.code(500).send({ error: "club_lookup_failed" });
  if (!membership) return reply.code(409).send({ error: "club_required_before_group_challenge" });
  if (action === "create") {
    if (typeof opponentClubId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(opponentClubId) ||
        typeof kickoffAt !== "string" || !Number.isFinite(Date.parse(kickoffAt)) || Date.parse(kickoffAt) <= Date.now()) {
      return reply.code(400).send({ error: "group_challenge_input_invalid" });
    }
    const { data, error } = await supabase.rpc("create_group_challenge", {
      p_telegram_chat_id: telegramChatId, p_challenger_club_id: membership.club_id,
      p_opponent_club_id: opponentClubId, p_kickoff_at: kickoffAt,
    });
    if (error) {
      if (error.code === "22023") return reply.code(400).send({ error: "group_challenge_input_invalid" });
      if (error.code === "23503") return reply.code(404).send({ error: "opponent_club_not_found" });
      request.log.error({ err: error }, "group challenge creation failed");
      return reply.code(500).send({ error: "group_challenge_create_failed" });
    }
    return reply.code(201).send({ challengeId: data });
  }
  if (typeof challengeId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challengeId)) {
    return reply.code(400).send({ error: "challenge_id_invalid" });
  }
  const { data: challenge, error: challengeError } = await supabase.from("group_challenges")
    .select("id,telegram_chat_id,opponent_club_id,requested_kickoff_at,status")
    .eq("id", challengeId).eq("telegram_chat_id", telegramChatId).maybeSingle();
  if (challengeError) return reply.code(500).send({ error: "challenge_lookup_failed" });
  if (!challenge) return reply.code(404).send({ error: "challenge_not_found" });
  if (challenge.opponent_club_id !== membership.club_id) return reply.code(403).send({ error: "challenge_opponent_club_required" });
  const { data, error } = await supabase.rpc("accept_group_challenge", {
    p_challenge_id: challengeId, p_opponent_club_id: membership.club_id,
    p_kickoff_at: challenge.requested_kickoff_at,
  });
  if (error) {
    if (error.code === "P0002") return reply.code(404).send({ error: "challenge_not_found" });
    if (error.code === "22023") return reply.code(409).send({ error: "challenge_not_available" });
    request.log.error({ err: error }, "group challenge acceptance failed");
    return reply.code(500).send({ error: "group_challenge_accept_failed" });
  }
  return { accepted: true, matchId: data };
});

app.get("/clubs/me/group-challenges", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch { return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { data, error } = await supabase.from("group_challenges")
    .select("id,telegram_chat_id,challenger_club_id,opponent_club_id,match_id,requested_kickoff_at,status,created_at")
    .or(`challenger_club_id.eq.${clubId},opponent_club_id.eq.${clubId}`)
    .order("created_at", { ascending: false }).limit(50);
  if (error) {
    request.log.error({ err: error }, "group challenges list failed");
    return reply.code(500).send({ error: "group_challenges_list_failed" });
  }
  return { challenges: data ?? [] };
});

app.post<{ Body: { telegramChatId?: number; opponentClubId?: string; kickoffAt?: string } }>("/clubs/me/group-challenges", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch { return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { telegramChatId, opponentClubId, kickoffAt } = request.body ?? {};
  if (!Number.isSafeInteger(telegramChatId) || typeof opponentClubId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(opponentClubId) || typeof kickoffAt !== "string" ||
      !Number.isFinite(Date.parse(kickoffAt)) || Date.parse(kickoffAt) <= Date.now()) {
    return reply.code(400).send({ error: "group_challenge_input_invalid" });
  }
  const { data: linkedGroup, error: linkedGroupError } = await supabase.from("telegram_game_groups")
    .select("telegram_chat_id").eq("telegram_chat_id", telegramChatId).eq("linked_by_user_id", userId).maybeSingle();
  if (linkedGroupError) return reply.code(500).send({ error: "telegram_group_lookup_failed" });
  if (!linkedGroup) return reply.code(403).send({ error: "telegram_group_owner_required" });
  const { data, error } = await supabase.rpc("create_group_challenge", {
    p_telegram_chat_id: telegramChatId, p_challenger_club_id: clubId,
    p_opponent_club_id: opponentClubId, p_kickoff_at: kickoffAt,
  });
  if (error) {
    if (error.code === "P0002") return reply.code(404).send({ error: "telegram_group_not_linked" });
    if (error.code === "22023") return reply.code(400).send({ error: "group_challenge_input_invalid" });
    if (error.code === "23503") return reply.code(404).send({ error: "opponent_club_not_found" });
    request.log.error({ err: error }, "group challenge creation failed");
    return reply.code(500).send({ error: "group_challenge_create_failed" });
  }
  return reply.code(201).send({ challengeId: data });
});

app.post<{ Body: { challengeId?: string; kickoffAt?: string } }>("/clubs/me/group-challenges/accept", async (request, reply) => {
  if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
  const userId = readSession(request.headers.authorization);
  if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
  let clubId: string | null;
  try { clubId = await ownedClubId(userId); } catch { return reply.code(500).send({ error: "club_lookup_failed" }); }
  if (!clubId) return reply.code(404).send({ error: "club_not_found" });
  const { challengeId, kickoffAt } = request.body ?? {};
  if (typeof challengeId !== "string" || !/^[0-9a-f-]{36}$/i.test(challengeId) ||
      typeof kickoffAt !== "string" || !Number.isFinite(Date.parse(kickoffAt)) || Date.parse(kickoffAt) <= Date.now()) {
    return reply.code(400).send({ error: "group_challenge_input_invalid" });
  }
  const { data, error } = await supabase.rpc("accept_group_challenge", {
    p_challenge_id: challengeId, p_opponent_club_id: clubId, p_kickoff_at: kickoffAt,
  });
  if (error) {
    if (error.code === "P0002") return reply.code(404).send({ error: "challenge_not_found" });
    if (error.code === "22023") return reply.code(409).send({ error: "challenge_not_available" });
    request.log.error({ err: error }, "group challenge acceptance failed");
    return reply.code(500).send({ error: "group_challenge_accept_failed" });
  }
  return { accepted: true, matchId: data };
});

registerGroupGameRoutes(app, { supabase, readSession, botInternalSecret, botToken });

export { app };
