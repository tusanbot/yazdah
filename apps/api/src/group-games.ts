import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeGroupDraftPools } from "./group-game-state.js";

type Dependencies = {
  supabase: SupabaseClient | null;
  readSession: (header?: string) => string | null;
  botInternalSecret?: string;
  botToken?: string;
};

const formations = ["1-1-2", "1-2-1", "2-1-1", "2-2"];
const gameTypes = ["draft", "penalty", "cards", "quiz", "guess", "survival"];

function parseChatId(value: string): number | null {
  const chatId = Number(value);
  return Number.isSafeInteger(chatId) ? chatId : null;
}

async function telegramMember(botToken: string | undefined, chatId: number, userId: number) {
  if (!botToken) return { ok: false, admin: false };
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, user_id: userId }),
    });
    const body = await response.json() as { ok?: boolean; result?: { status?: string; is_member?: boolean } };
    const status = body.result?.status;
    const isMember = status === "creator" || status === "administrator" || status === "member" ||
      (status === "restricted" && body.result?.is_member === true);
    return {
      ok: Boolean(response.ok && body.ok && isMember),
      admin: status === "creator" || status === "administrator",
    };
  } catch {
    return { ok: false, admin: false };
  }
}

type JsonRecord = Record<string, unknown>;
function withDraftAttributes(card: JsonRecord): JsonRecord {
 const overall=Math.max(1,Math.min(100,Number(card.overall??1)));
 const position=String(card.position_group??"");
 const attackFactor=position==="goalkeeper"?0.2:position==="defender"?0.48:position==="midfielder"?0.82:1;
 const defenseFactor=position==="goalkeeper"||position==="defender"?1:position==="midfielder"?0.8:0.48;
 return {...card,attack:Math.round(overall*attackFactor),defense:Math.round(overall*defenseFactor)};
}
function safeGameState(game: JsonRecord, userId: string): JsonRecord {
  const state = structuredClone((game.state as JsonRecord | null) ?? {});
  const gameType = String(game.game_type ?? "");
  const round = Number(state.round ?? 1);

  if (gameType === "quiz" || gameType === "survival") {
    const questions = state.questions as JsonRecord[] | undefined;
    const question = questions?.[round - 1];
    const options = Array.isArray(question?.options) ? question.options as string[] : [];
    state.currentQuestion = question ? {
      id: String(question.id ?? ""),
      category: String(question.category ?? ""),
      prompt: String(question.prompt ?? ""),
      options,
    } : null;
    const answers = state.answers as Record<string, unknown> | undefined;
    state.myAnswerSubmitted = Boolean(answers?.[userId]);
    delete state.questions;
    delete state.answers;
  } else if (gameType === "guess") {
    const players = state.players as JsonRecord[] | undefined;
    const player = players?.[round - 1];
    const hints = state.hintLevels as Record<string, unknown> | undefined;
    const clueLevel = Number(hints?.[userId] ?? 1);
    const allClues = Array.isArray(player?.clues) ? player.clues as string[] : [];
    state.currentPlayer = player ? {
      clues: allClues.slice(0, clueLevel),
      clueLevel,
      totalClues: allClues.length,
      round,
    } : null;
    const answers = state.answers as Record<string, unknown> | undefined;
    state.myAnswerSubmitted = Boolean(answers?.[userId]);
    delete state.hintLevels;
    delete state.players;
    delete state.answers;
  } else if (gameType === "cards") {
    const hands = state.hands as Record<string, unknown[]> | undefined;
    const used = state.used as Record<string, string[]> | undefined;
    const selected = state.selected as Record<string, unknown> | undefined;
    state.myHand = hands?.[userId] ?? [];
    state.myUsedCardIds = used?.[userId] ?? [];
    state.mySelectionSubmitted = Boolean(selected?.[userId]);
    delete state.hands;
    delete state.deck;
    delete state.selected;
    delete state.used;
  } else if (gameType === "penalty") {
    const actions = state.actions as Record<string, unknown> | undefined;
    const users = state.users as string[] | undefined;
    state.myActionSubmitted = Boolean(actions?.[userId]);
    const first = users?.[0] === userId;
    state.myRole = first === (round % 2 === 1) ? "shooter" : "keeper";
    delete state.actions;
  } else if (gameType === "draft") {
    const pools=safeGroupDraftPools(state);
    state.availablePools=Object.fromEntries(Object.entries(pools).map(([position,cards])=>[position,cards.map(withDraftAttributes)]));
    delete state.pools;
  }
  return state;
}

async function verifyGameGroup(supabase: SupabaseClient, gameId: string, chatId: number) {
  const { data, error } = await supabase.from("group_games")
    .select("id").eq("id", gameId).eq("telegram_chat_id", chatId).maybeSingle();
  if (error) return "error" as const;
  return data ? "ok" as const : "missing" as const;
}

async function notifyLocalLeagueGroup(
  botToken: string | undefined,
  chatId: number,
  text: string,
  canJoin = false,
): Promise<void> {
  if (!botToken) return;
  const inlineKeyboard = canJoin
    ? [[{ text: "⚽ ثبت‌نام باشگاه من", callback_data: "local_league_join" }],
       [{ text: "🏆 مشاهده وضعیت لیگ", callback_data: "local_league_open" }]]
    : [[{ text: "🏆 مشاهده وضعیت لیگ", callback_data: "local_league_open" }]];
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, reply_markup: { inline_keyboard: inlineKeyboard }, disable_web_page_preview: true }),
    });
    const body = await response.json().catch(() => ({})) as { ok?: boolean; description?: string };
    if (!response.ok || !body.ok) {
      console.warn("[local-league] group notification failed", { chatId, status: response.status, description: body.description });
    }
  } catch (error) {
    console.warn("[local-league] group notification threw", { chatId, error });
  }
}

export function registerGroupGameRoutes(app: FastifyInstance, deps: Dependencies) {
  const { supabase, readSession, botInternalSecret, botToken } = deps;

  app.post<{
    Body: {
      telegramUserId?: number;
      telegramChatId?: number;
      gameType?: string;
      entryFee?: number;
      maxParticipants?: number;
      title?: string;
    };
  }>("/internal/telegram-groups/games", async (request, reply) => {
    if (!supabase || !botInternalSecret) return reply.code(503).send({ error: "group_games_not_configured" });
    const supplied = request.headers["x-bot-internal-secret"];
    if (typeof supplied !== "string") return reply.code(401).send({ error: "bot_auth_invalid" });
    const suppliedBytes = Buffer.from(supplied);
    const expectedBytes = Buffer.from(botInternalSecret);
    if (suppliedBytes.length !== expectedBytes.length || !timingSafeEqual(suppliedBytes, expectedBytes)) {
      return reply.code(401).send({ error: "bot_auth_invalid" });
    }
    const { telegramUserId, telegramChatId, gameType, entryFee = 0, maxParticipants = 2, title } = request.body ?? {};
    if (!Number.isSafeInteger(telegramUserId) || !Number.isSafeInteger(telegramChatId) ||
      !gameTypes.includes(gameType ?? "") || !Number.isSafeInteger(entryFee) || entryFee < 0 ||
      !Number.isSafeInteger(maxParticipants) || maxParticipants < 2 || maxParticipants > 30 ||
      (["draft", "penalty", "cards"].includes(gameType ?? "") && maxParticipants !== 2) ||
      (title !== undefined && (typeof title !== "string" || title.trim().length > 80))) {
      return reply.code(400).send({ error: "group_game_input_invalid" });
    }
    const permission = await telegramMember(botToken, telegramChatId!, telegramUserId!);
    if (!permission.ok) return reply.code(403).send({ error: "telegram_group_membership_required" });
    const { data: group, error: groupError } = await supabase.from("telegram_game_groups")
      .select("telegram_chat_id").eq("telegram_chat_id", telegramChatId).maybeSingle();
    if (groupError) return reply.code(500).send({ error: "telegram_group_lookup_failed" });
    if (!group) return reply.code(404).send({ error: "telegram_group_not_linked" });
    const { data: user, error: userError } = await supabase.from("game_users")
      .select("id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (userError) return reply.code(500).send({ error: "game_user_lookup_failed" });
    if (!user) return reply.code(404).send({ error: "telegram_user_not_registered" });
    const { data: membership, error: membershipError } = await supabase.from("club_memberships")
      .select("club_id").eq("user_id", user.id).eq("role", "owner").maybeSingle();
    if (membershipError) return reply.code(500).send({ error: "club_lookup_failed" });
    if (!membership) return reply.code(409).send({ error: "club_required_before_group_game" });
    const { data, error } = await supabase.rpc("create_group_game", {
      p_chat_id: telegramChatId,
      p_creator_user_id: user.id,
      p_game_type: gameType,
      p_entry_fee: entryFee,
      p_max_participants: maxParticipants,
      p_title: title ?? null,
    });
    if (error) {
      request.log.error({ err: error }, "group game create failed");
      return reply.code(500).send({ error: "group_game_create_failed" });
    }
    const { data: createdGame } = await supabase.from("group_games").select("prize_pool").eq("id", data).single();
    return reply.code(201).send({ gameId: data, gameType, entryFee, prizePool: createdGame?.prize_pool ?? 0,
      maxParticipants: gameType === "draft" || gameType === "penalty" || gameType === "cards" ? 2 : maxParticipants });
  });

  app.get<{ Params: { chatId: string } }>("/groups/:chatId/games", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (!user) return reply.code(404).send({ error: "game_user_not_found" });
    const permission = await telegramMember(botToken, chatId, Number(user.telegram_user_id));
    if (!permission.ok) return reply.code(403).send({ error: "telegram_group_membership_required" });
    const [games, wallet, missions] = await Promise.all([
      supabase.from("group_games").select("id,telegram_chat_id,game_type,title,created_by_user_id,entry_fee,prize_pool,max_participants,status,current_round,deadline_at,winner_user_id,created_at")
        .eq("telegram_chat_id", chatId).in("status", ["open", "active", "completed"]).order("created_at", { ascending: false }).limit(30),
      supabase.from("group_wallets").select("balance").eq("telegram_chat_id", chatId).eq("user_id", userId).maybeSingle(),
      supabase.from("group_mission_definitions").select("id,title,description,cadence,scope,event_type,target_count,reward_coins").eq("active", true).order("cadence"),
    ]);
    const failed = [games, wallet, missions].find((item) => item.error);
    if (failed?.error) {
      request.log.error({ err: failed.error }, "group game overview failed");
      return reply.code(500).send({ error: "group_games_load_failed" });
    }
    const gameIds = (games.data ?? []).map((item) => item.id);
    let participantRows: Array<{ game_id: string; user_id: string; score: number; status: string; formation: string }> = [];
    if (gameIds.length > 0) {
      const { data, error } = await supabase.from("group_game_participants").select("game_id,user_id,score,status,formation")
        .in("game_id", gameIds);
      if (error) return reply.code(500).send({ error: "group_game_participants_load_failed" });
      participantRows = data ?? [];
    }
    const participantMap = new Map<string, typeof participantRows>();
    for (const row of participantRows ?? []) {
      const current = participantMap.get(row.game_id) ?? [];
      current.push(row);
      participantMap.set(row.game_id, current);
    }
    return {
      games: (games.data ?? []).map((game) => ({
        ...game,
        participants: (participantMap.get(game.id) ?? []).map((participant) =>
          game.game_type === "cards" && game.status === "active" && participant.user_id !== userId
            ? { ...participant, score: 0 }
            : participant
        ),
        isCreator: game.created_by_user_id === userId,
      })),
      walletBalance: wallet.data?.balance ?? 0,
      missions: missions.data ?? [],
    };
  });

  app.get<{ Params: { chatId: string } }>("/groups/:chatId/wallet", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
      return reply.code(403).send({ error: "telegram_group_membership_required" });
    }
    const [wallet, transactions] = await Promise.all([
      supabase.from("group_wallets").select("balance").eq("telegram_chat_id", chatId).eq("user_id", userId).maybeSingle(),
      supabase.from("group_currency_transactions").select("id,amount,balance_after,reason,created_at")
        .eq("telegram_chat_id", chatId).eq("user_id", userId).order("created_at", { ascending: false }).limit(30),
    ]);
    if (wallet.error || transactions.error) return reply.code(500).send({ error: "group_wallet_load_failed" });
    return { balance: wallet.data?.balance ?? 0, transactions: transactions.data ?? [] };
  });

  app.get<{ Params: { chatId: string; gameId: string } }>("/groups/:chatId/games/:gameId", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
      return reply.code(403).send({ error: "telegram_group_membership_required" });
    }
    const { data: game, error } = await supabase.from("group_games")
      .select("id,telegram_chat_id,game_type,title,created_by_user_id,entry_fee,prize_pool,max_participants,status,settings,state,current_round,deadline_at,winner_user_id,created_at")
      .eq("id", request.params.gameId).eq("telegram_chat_id", chatId).maybeSingle();
    if (error) {
      console.error("[group-games] group game detail database lookup failed",{code:error.code,message:error.message,details:error.details,gameId:request.params.gameId,chatId});
      return reply.code(500).send({error:"group_game_load_failed",code:error.code??null});
    }
    if (!game) return reply.code(404).send({ error: "group_game_not_found" });
    const { data: participants, error: participantsError } = await supabase.from("group_game_participants")
      .select("user_id,club_id,formation,score,status,picks,joined_at").eq("game_id", game.id).order("joined_at");
    if (participantsError) {
      console.error("[group-games] group game participants database lookup failed",{code:participantsError.code,message:participantsError.message,details:participantsError.details,gameId:game.id,chatId});
      return reply.code(500).send({error:"group_game_participants_load_failed",code:participantsError.code??null});
    }
    const me = (participants ?? []).find((p) => p.user_id === userId);
    return {
      game: { ...game, state: safeGameState(game as Record<string, unknown>, userId) },
      participants: (participants ?? []).map((p) => ({
        ...p,
        score: game.game_type === "cards" && game.status === "active" && p.user_id !== userId ? 0 : p.score,
        picks: game.status === "completed" && (game.game_type === "draft" || game.game_type === "cards") ? p.picks : [],
        isMe: p.user_id === userId,
      })),
      isCreator: game.created_by_user_id === userId,
      isParticipant: Boolean(me),
      currentUserId: userId,
    };
  });

  app.post<{ Params: { chatId: string; gameId: string }; Body: { formation?: string } }>(
    "/groups/:chatId/games/:gameId/join", async (request, reply) => {
      if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
      const userId = readSession(request.headers.authorization);
      if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
      const chatId = parseChatId(request.params.chatId);
      if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
      const formation = request.body?.formation ?? "1-2-1";
      if (!formations.includes(formation)) return reply.code(400).send({ error: "group_formation_invalid" });
      const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
      if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
        return reply.code(403).send({ error: "telegram_group_membership_required" });
      }
      const gameAccess = await verifyGameGroup(supabase, request.params.gameId, chatId);
      if (gameAccess === "error") return reply.code(500).send({ error: "group_game_lookup_failed" });
      if (gameAccess === "missing") return reply.code(404).send({ error: "group_game_not_found" });
      const { data: membership, error: membershipError } = await supabase.from("club_memberships")
        .select("club_id").eq("user_id", userId).eq("role", "owner").maybeSingle();
      if (membershipError) return reply.code(500).send({ error: "club_lookup_failed" });
      if (!membership) return reply.code(409).send({ error: "club_required_before_group_game" });
      const { data, error } = await supabase.rpc("join_group_game", {
        p_game_id: request.params.gameId, p_user_id: userId, p_club_id: membership.club_id, p_formation: formation,
      });
      if (error) {
        const map: Record<string, number> = { P0002: 404, "22023": 409, "23505": 409, "42501": 403 };
        return reply.code(map[error.code] ?? 500).send({ error: error.message });
      }
      return { ...data };
    },
  );

  app.post<{ Params: { chatId: string; gameId: string } }>("/groups/:chatId/games/:gameId/cancel", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
      return reply.code(403).send({ error: "telegram_group_membership_required" });
    }
    const gameAccess = await verifyGameGroup(supabase, request.params.gameId, chatId);
    if (gameAccess === "error") return reply.code(500).send({ error: "group_game_lookup_failed" });
    if (gameAccess === "missing") return reply.code(404).send({ error: "group_game_not_found" });
    const { data, error } = await supabase.rpc("cancel_group_game", {
      p_game_id: request.params.gameId, p_actor_user_id: userId,
    });
    if (error) {
      const map: Record<string, number> = { P0002: 404, "22023": 409, "42501": 403 };
      return reply.code(map[error.code] ?? 500).send({ error: error.message });
    }
    return data;
  });

  app.post<{ Params: { chatId: string; gameId: string } }>("/groups/:chatId/games/:gameId/start", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
      return reply.code(403).send({ error: "telegram_group_membership_required" });
    }
    const gameAccess = await verifyGameGroup(supabase, request.params.gameId, chatId);
    if (gameAccess === "error") return reply.code(500).send({ error: "group_game_lookup_failed" });
    if (gameAccess === "missing") return reply.code(404).send({ error: "group_game_not_found" });
    const { error } = await supabase.rpc("start_group_game", { p_game_id: request.params.gameId, p_actor_user_id: userId });
    if (error) {
      const map: Record<string, number> = { P0002: 404, "22023": 409, "42501": 403 };
      return reply.code(map[error.code] ?? 500).send({ error: error.message });
    }
    return { started: true };
  });

  app.post<{ Params: { chatId: string; gameId: string }; Body: { cardId?: string } }>(
    "/groups/:chatId/games/:gameId/draft-pick", async (request, reply) => {
      if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
      const userId = readSession(request.headers.authorization);
      if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
      const chatId = parseChatId(request.params.chatId);
      if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
      const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
      if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
        return reply.code(403).send({ error: "telegram_group_membership_required" });
      }
      const gameAccess = await verifyGameGroup(supabase, request.params.gameId, chatId);
      if (gameAccess === "error") return reply.code(500).send({ error: "group_game_lookup_failed" });
      if (gameAccess === "missing") return reply.code(404).send({ error: "group_game_not_found" });
      if (typeof request.body?.cardId !== "string" || request.body.cardId.length > 80) return reply.code(400).send({ error: "draft_card_invalid" });
      const { data, error } = await supabase.rpc("pick_group_draft_player", {
        p_game_id: request.params.gameId, p_user_id: userId, p_card_id: request.body.cardId, p_auto: false,
      });
      if (error) {
        const map: Record<string, number> = { "22023": 409, "42501": 403, P0002: 404 };
        return reply.code(map[error.code] ?? 500).send({ error: error.message });
      }
      return data;
    },
  );

  app.post<{ Params: { chatId: string; gameId: string }; Body: { choice?: string; answer?: number; guess?: string; clueLevel?: number; cardId?: string } }>(
    "/groups/:chatId/games/:gameId/action", async (request, reply) => {
      if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
      const userId = readSession(request.headers.authorization);
      if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
      const chatId = parseChatId(request.params.chatId);
      if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
      const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
      if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
        return reply.code(403).send({ error: "telegram_group_membership_required" });
      }
      const gameAccess = await verifyGameGroup(supabase, request.params.gameId, chatId);
      if (gameAccess === "error") return reply.code(500).send({ error: "group_game_lookup_failed" });
      if (gameAccess === "missing") return reply.code(404).send({ error: "group_game_not_found" });
      const action = request.body ?? {};
      const { data: gameTypeRow, error: gameTypeError } = await supabase.from("group_games")
        .select("game_type").eq("id", request.params.gameId).eq("telegram_chat_id", chatId).maybeSingle();
      if (gameTypeError || !gameTypeRow) return reply.code(gameTypeError ? 500 : 404).send({ error: "group_game_lookup_failed" });
      const actionRpc = gameTypeRow.game_type === "penalty" ? "submit_group_penalty_action"
        : gameTypeRow.game_type === "survival" ? "submit_group_survival_action" : "submit_group_game_action";
      const { data, error } = await supabase.rpc(actionRpc, {
        p_game_id: request.params.gameId,
        p_user_id: userId,
        p_action: action,
        p_auto: false,
      });
      if (error) {
        const map: Record<string, number> = {
          P0002: 404, "22023": 409, "23505": 409, "42501": 403,
        };
        return reply.code(map[error.code] ?? 500).send({ error: error.message });
      }
      return data;
    },
  );

  app.post<{ Params: { chatId: string; gameId: string } }>("/groups/:chatId/games/:gameId/hint", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
      return reply.code(403).send({ error: "telegram_group_membership_required" });
    }
    const gameAccess = await verifyGameGroup(supabase, request.params.gameId, chatId);
    if (gameAccess === "error") return reply.code(500).send({ error: "group_game_lookup_failed" });
    if (gameAccess === "missing") return reply.code(404).send({ error: "group_game_not_found" });
    const { data, error } = await supabase.rpc("reveal_group_guess_hint", {
      p_game_id: request.params.gameId, p_user_id: userId,
    });
    if (error) {
      const map: Record<string, number> = { "22023": 409, "23505": 409, "42501": 403, P0002: 404 };
      return reply.code(map[error.code] ?? 500).send({ error: error.message });
    }
    return { clueLevel: data };
  });

  app.get<{ Params: { chatId: string } }>("/groups/:chatId/missions", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
      return reply.code(403).send({ error: "telegram_group_membership_required" });
    }
    const now = new Date();
    const tehranParts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(now).map((part) => [part.type, part.value]));
    const localDate = new Date(Date.UTC(Number(tehranParts.year), Number(tehranParts.month) - 1, Number(tehranParts.day)));
    const localDay = localDate.getUTCDay();
    localDate.setUTCDate(localDate.getUTCDate() - ((localDay + 6) % 7));
    const periods = {
      daily: `${tehranParts.year}-${tehranParts.month}-${tehranParts.day}`,
      weekly: localDate.toISOString().slice(0, 10),
      monthly: `${tehranParts.year}-${tehranParts.month}`,
      collective: "all-time",
    };
    const { data: defs, error: defsError } = await supabase.from("group_mission_definitions")
      .select("id,title,description,cadence,scope,event_type,target_count,reward_coins").eq("active", true);
    if (defsError) return reply.code(500).send({ error: "group_missions_load_failed" });
    const [progressResult, claimsResult, walletResult] = await Promise.all([
      supabase.from("group_mission_progress")
        .select("mission_id,period_key,subject_key,progress,claimed_at").eq("telegram_chat_id", chatId),
      supabase.from("group_mission_claims")
        .select("mission_id,period_key,claimed_at").eq("telegram_chat_id", chatId).eq("user_id", userId),
      supabase.from("group_wallets").select("balance")
        .eq("telegram_chat_id", chatId).eq("user_id", userId).maybeSingle(),
    ]);
    if (progressResult.error || claimsResult.error || walletResult.error) return reply.code(500).send({ error: "group_missions_progress_load_failed" });
    return {
      walletBalance: walletResult.data?.balance ?? 0,
      missions: (defs ?? []).map((mission) => {
        const periodKey = periods[mission.cadence as keyof typeof periods];
        const subjectKey = mission.scope === "group" ? "group" : userId;
        const row = (progressResult.data ?? []).find((item) => item.mission_id === mission.id && item.period_key === periodKey && item.subject_key === subjectKey);
        const claim = (claimsResult.data ?? []).find((item) => item.mission_id === mission.id && item.period_key === periodKey);
        return { ...mission, progress: row?.progress ?? 0, claimedAt: claim?.claimed_at ?? row?.claimed_at ?? null, periodKey };
      }),
    };
  });

  app.post<{ Params: { chatId: string; missionId: string } }>("/groups/:chatId/missions/:missionId/claim", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user } = await supabase.from("game_users").select("telegram_user_id").eq("id", userId).maybeSingle();
    if (!user || !(await telegramMember(botToken, chatId, Number(user.telegram_user_id))).ok) {
      return reply.code(403).send({ error: "telegram_group_membership_required" });
    }
    const { data, error } = await supabase.rpc("claim_group_mission", {
      p_chat_id: chatId, p_user_id: userId, p_mission_id: request.params.missionId,
    });
    if (error) {
      const map: Record<string, number> = { "22023": 409, "23505": 409, P0002: 404 };
      return reply.code(map[error.code] ?? 500).send({ error: error.message });
    }
    return { claimed: true, walletBalance: data };
  });
  app.get<{ Params: { chatId: string } }>("/groups/:chatId/local-league", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user, error: userError } = await supabase.from("game_users")
      .select("telegram_user_id").eq("id", userId).maybeSingle();
    if (userError) return reply.code(500).send({ error: "game_user_lookup_failed" });
    if (!user) return reply.code(404).send({ error: "game_user_not_found" });
    const permission = await telegramMember(botToken, chatId, Number(user.telegram_user_id));
    if (!permission.ok) return reply.code(403).send({ error: "telegram_group_membership_required" });
    const { data: linkedGroup, error: linkedGroupError } = await supabase.from("telegram_game_groups")
      .select("telegram_chat_id").eq("telegram_chat_id", chatId).maybeSingle();
    if (linkedGroupError) return reply.code(500).send({ error: "telegram_group_lookup_failed" });
    if (!linkedGroup) return { league: null, entries: [], standings: [], isAdmin: permission.admin, currentUserId: userId, groupLinked: false };

    const { data: league, error: leagueError } = await supabase.from("group_local_leagues")
      .select("telegram_chat_id,enabled,activated_by_user_id,activated_at,competition_id,format,status,registration_deadline_at,started_at,cancelled_at,minimum_teams,registration_minutes,first_match_delay_minutes")
      .eq("telegram_chat_id", chatId).maybeSingle();
    if (leagueError) return reply.code(500).send({ error: "local_league_load_failed" });
    if (!league) return { league: null, entries: [], standings: [], isAdmin: permission.admin, currentUserId: userId, groupLinked: true };

    const { data: entries, error: entriesError } = await supabase.from("group_local_league_entries")
      .select("user_id,club_id,joined_at,club:clubs(name,slug)")
      .eq("telegram_chat_id", chatId).order("joined_at");
    if (entriesError) return reply.code(500).send({ error: "local_league_entries_load_failed" });

    let standings: unknown[] = [];
    if (league.competition_id) {
      const { data, error } = await supabase.from("competition_entries")
        .select("club_id,points,played,wins,draws,losses,goals_for,goals_against,club:clubs(name,slug)")
        .eq("competition_id", league.competition_id)
        .order("points", { ascending: false })
        .order("goals_for", { ascending: false })
        .order("goals_against", { ascending: true });
      if (error) return reply.code(500).send({ error: "local_league_standings_load_failed" });
      standings = data ?? [];
    }
    let upcomingMatches: Array<Record<string, unknown>> = [];
    let recentResults: Array<Record<string, unknown>> = [];
    if (league.competition_id) {
      const { data: fixtures, error: fixturesError } = await supabase.from("matches")
        .select("id,competition_round,kickoff_at,status,home_score,away_score,home_club_id,away_club_id")
        .eq("competition_id", league.competition_id)
        .order("kickoff_at", { ascending: true });
      if (fixturesError) return reply.code(500).send({ error: "local_league_matches_load_failed" });
      const fixtureRows = fixtures ?? [];
      const clubIds = [...new Set(fixtureRows.flatMap((match) => [match.home_club_id, match.away_club_id]))];
      const { data: clubs, error: clubsError } = clubIds.length
        ? await supabase.from("clubs").select("id,name,slug").in("id", clubIds)
        : { data: [], error: null };
      if (clubsError) return reply.code(500).send({ error: "local_league_clubs_load_failed" });
      const clubMap = new Map((clubs ?? []).map((club) => [club.id, { name: club.name, slug: club.slug }]));
      const mapped = fixtureRows.map((match) => ({
        ...match,
        home: clubMap.get(match.home_club_id) ?? null,
        away: clubMap.get(match.away_club_id) ?? null,
      }));
      upcomingMatches = mapped.filter((match) => match.status === "scheduled").slice(0, 12);
      recentResults = mapped.filter((match) => match.status === "completed")
        .sort((a, b) => String(b.kickoff_at).localeCompare(String(a.kickoff_at))).slice(0, 12);
    }
    return {
      league,
      entries: entries ?? [],
      standings,
      upcomingMatches,
      recentResults,
      isAdmin: permission.admin,
      currentUserId: userId,
      groupLinked: true,
    };
  });

  app.post<{ Params: { chatId: string } }>("/groups/:chatId/local-league/activate", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user, error: userError } = await supabase.from("game_users")
      .select("telegram_user_id").eq("id", userId).maybeSingle();
    if (userError) return reply.code(500).send({ error: "game_user_lookup_failed" });
    if (!user) return reply.code(404).send({ error: "game_user_not_found" });
    const permission = await telegramMember(botToken, chatId, Number(user.telegram_user_id));
    if (!permission.ok || !permission.admin) return reply.code(403).send({ error: "telegram_group_admin_required" });
    const { data: group, error: groupError } = await supabase.from("telegram_game_groups")
      .select("telegram_chat_id").eq("telegram_chat_id", chatId).maybeSingle();
    if (groupError) return reply.code(500).send({ error: "telegram_group_lookup_failed" });
    if (!group) return reply.code(404).send({ error: "telegram_group_not_linked" });

    const { data, error } = await supabase.rpc("activate_group_local_league", {
      p_chat_id: chatId, p_actor_user_id: userId,
    });
    if (error) {
      if (error.code === "23505") return reply.code(409).send({ error: "local_league_already_started" });
      request.log.error({ err: error }, "local league activation failed");
      return reply.code(500).send({ error: "local_league_activate_failed" });
    }
    const { count } = await supabase.from("group_local_league_entries")
      .select("club_id", { count: "exact", head: true }).eq("telegram_chat_id", chatId);
    const leagueData = data && typeof data === "object" ? data as Record<string, unknown> : {};
    const rawDeadline = leagueData.registrationDeadlineAt ?? leagueData.registration_deadline_at;
    const deadline = typeof rawDeadline === "string"
      ? new Date(rawDeadline).toLocaleString("fa-IR") : "مهلت ثبت‌نام کوتاه";
    const minimumTeams = Number(leagueData.minimumTeams ?? 4);
    const format = leagueData.format === "knockout" ? "حذفی" : "دوره‌ای";
    await notifyLocalLeagueGroup(botToken, chatId,
      `🏆 لیگ محلی ${format} ایجاد شد.\nثبت‌نام باشگاه‌ها فعال است.\nتعداد ثبت‌نام: ${count ?? 0} · حداقل لازم: ${minimumTeams} باشگاه\nپایان مهلت: ${deadline}\n\nاعضا می‌توانند مستقیماً از همین پیام ثبت‌نام کنند.`,
      true);
    return { league: data };
  });

  app.post<{ Params: { chatId: string } }>("/groups/:chatId/local-league/join", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user, error: userError } = await supabase.from("game_users")
      .select("telegram_user_id").eq("id", userId).maybeSingle();
    if (userError) return reply.code(500).send({ error: "game_user_lookup_failed" });
    if (!user) return reply.code(404).send({ error: "game_user_not_found" });
    const permission = await telegramMember(botToken, chatId, Number(user.telegram_user_id));
    if (!permission.ok) return reply.code(403).send({ error: "telegram_group_membership_required" });
    const { data: league, error: leagueError } = await supabase.from("group_local_leagues")
      .select("enabled,competition_id").eq("telegram_chat_id", chatId).maybeSingle();
    if (leagueError) return reply.code(500).send({ error: "local_league_load_failed" });
    if (!league?.enabled || league.competition_id) return reply.code(409).send({ error: "local_league_registration_closed" });
    const { data: membership, error: membershipError } = await supabase.from("club_memberships")
      .select("club_id").eq("user_id", userId).eq("role", "owner").maybeSingle();
    if (membershipError) return reply.code(500).send({ error: "club_lookup_failed" });
    if (!membership) return reply.code(409).send({ error: "club_required_before_local_league" });
    const { data, error } = await supabase.rpc("join_group_local_league", {
      p_chat_id: chatId, p_user_id: userId, p_club_id: membership.club_id,
    });
    if (error) {
      if (error.code === "23505") return reply.code(409).send({ error: "local_league_already_joined" });
      if (error.code === "22023") return reply.code(409).send({ error: error.message });
      if (error.code === "42501") return reply.code(403).send({ error: "local_league_club_not_owned" });
      if (error.code === "P0002") return reply.code(404).send({ error: "local_league_not_configured" });
      request.log.error({ err: error }, "local league join failed");
      return reply.code(500).send({ error: "local_league_join_failed" });
    }
    const [{ count }, clubResult] = await Promise.all([
      supabase.from("group_local_league_entries").select("club_id", { count: "exact", head: true }).eq("telegram_chat_id", chatId),
      supabase.from("clubs").select("name").eq("id", membership.club_id).maybeSingle(),
    ]);
    const joinData = data && typeof data === "object" ? data as Record<string, unknown> : {};
    const minimumTeams = Number(joinData.minimumTeams ?? 4);
    await notifyLocalLeagueGroup(botToken, chatId,
      `✅ ${clubResult.data?.name ?? "یک باشگاه"} به لیگ محلی پیوست.\nتعداد ثبت‌نام‌ها: ${count ?? 0} · حداقل لازم: ${minimumTeams} باشگاه\nثبت‌نام از طریق گروه و مینی‌اپ همگام است.`,
      true);
    return data;
  });

  app.post<{ Params: { chatId: string } }>("/groups/:chatId/local-league/start", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user, error: userError } = await supabase.from("game_users")
      .select("telegram_user_id").eq("id", userId).maybeSingle();
    if (userError) return reply.code(500).send({ error: "game_user_lookup_failed" });
    if (!user) return reply.code(404).send({ error: "game_user_not_found" });
    const permission = await telegramMember(botToken, chatId, Number(user.telegram_user_id));
    if (!permission.ok || !permission.admin) return reply.code(403).send({ error: "telegram_group_admin_required" });
    const { data, error } = await supabase.rpc("start_group_local_league", { p_chat_id: chatId });
    if (error) {
      if (error.code === "P0002") return reply.code(404).send({ error: error.message });
      if (error.code === "22023" || error.code === "23505") return reply.code(409).send({ error: error.message });
      request.log.error({ err: error }, "local league start failed");
      return reply.code(500).send({ error: "local_league_start_failed" });
    }
    await notifyLocalLeagueGroup(botToken, chatId,
      "🏁 لیگ محلی این گروه آغاز شد. برنامه مسابقات، جدول و نتایج در منوی لیگ محلی در دسترس است.");
    return { started: true, competitionId: data };
  });

  app.post<{ Params: { chatId: string } }>("/groups/:chatId/local-league/disable", async (request, reply) => {
    if (!supabase) return reply.code(503).send({ error: "database_not_configured" });
    const userId = readSession(request.headers.authorization);
    if (!userId) return reply.code(401).send({ error: "session_invalid_or_expired" });
    const chatId = parseChatId(request.params.chatId);
    if (chatId === null) return reply.code(400).send({ error: "telegram_chat_id_invalid" });
    const { data: user, error: userError } = await supabase.from("game_users")
      .select("telegram_user_id").eq("id", userId).maybeSingle();
    if (userError) return reply.code(500).send({ error: "game_user_lookup_failed" });
    if (!user) return reply.code(404).send({ error: "game_user_not_found" });
    const permission = await telegramMember(botToken, chatId, Number(user.telegram_user_id));
    if (!permission.ok || !permission.admin) return reply.code(403).send({ error: "telegram_group_admin_required" });
    const { data, error } = await supabase.from("group_local_leagues")
      .update({ enabled: false }).eq("telegram_chat_id", chatId).is("competition_id", null)
      .select("telegram_chat_id,enabled,competition_id").maybeSingle();
    if (error) return reply.code(500).send({ error: "local_league_disable_failed" });
    if (!data) return reply.code(409).send({ error: "local_league_already_started_or_not_configured" });
    await notifyLocalLeagueGroup(botToken, chatId,
      "⏸ ثبت‌نام لیگ محلی این گروه توسط مدیر غیرفعال شد. برای مشاهده آخرین وضعیت از دکمه زیر استفاده کن.");
    return { league: data };
  });

}
