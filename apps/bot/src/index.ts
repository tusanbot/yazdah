import { Bot, InlineKeyboard, type Context } from "grammy";
import { decodeGroupCardId, encodeGroupCardId } from "./group-game-callbacks.js";

const token = process.env.TELEGRAM_BOT_TOKEN;
const miniAppUrl = process.env.TELEGRAM_MINI_APP_URL;
const apiUrl = process.env.YAZDAH_API_URL;
const botInternalSecret = process.env.BOT_INTERNAL_SECRET;

if (!token) {
  throw new Error("TELEGRAM_BOT_TOKEN is required");
}
if (!miniAppUrl) {
  throw new Error("TELEGRAM_MINI_APP_URL is required");
}
const requiredMiniAppUrl: string = miniAppUrl;

const bot = new Bot(token);

// Remove bot-directed commands after their handlers have responded.
bot.use(async (ctx, next) => {
  await next();
  const message = ctx.message;
  const chat = ctx.chat;
  if (!message || !chat || (chat.type !== "group" && chat.type !== "supergroup")) return;
  const text = message.text?.trim() ?? "";
  const commandLike = /^\/(?:start|menu|club|missions|union|challenge|game|league|table|standings|ranking|results|games|shop|market|status|help|group)(?:@\w+)?(?:\s|$)/i.test(text) ||
    /^(?:چالش(?:\s+(?:درفت|پنالتی|کارت|بقا))?|چالش‌های گروه|بازی‌های گروه|لیگ محلی|جدول لیگ محلی|برنامه لیگ محلی|نتایج لیگ محلی|بازیکنان برتر لیگ محلی|جوایز لیگ محلی)$/u.test(text);
  if (commandLike) {
    try { await ctx.api.deleteMessage(chat.id, message.message_id); }
    catch (error) { console.warn("Could not remove handled group command", { chatId: chat.id, messageId: message.message_id, error }); }
  }
});

async function replyRich(
  ctx: Context,
  html: string,
  plainText: string,
  replyMarkup?: InlineKeyboard,
) {
  const options = replyMarkup ? { reply_markup: replyMarkup } : {};
  try {
    await ctx.reply(html, { ...options, parse_mode: "HTML" });
  } catch (error) {
    console.warn("Rich Telegram message failed; retrying as plain text", error);
    await ctx.reply(plainText, options);
  }
}

function appSectionUrl(section?: string) {
  const url = new URL(requiredMiniAppUrl);
  if (section) url.hash = section;
  return url.toString();
}

function appUrlWithParams(params: Record<string, string>) {
  const url = new URL(requiredMiniAppUrl);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

const appSections = new Set([
  "home", "squad-heading", "matches-heading", "market-heading", "shop-heading",
  "academy-heading", "staff-heading", "community-heading", "tactics-heading",
]);

async function groupStartUrl(chatId: number | string, gameId?: string) {
  const botInfo = await bot.api.getMe();
  const payload = `group_${chatId}${gameId ? `_${gameId}` : ""}`;
  return `https://t.me/${botInfo.username}?start=${encodeURIComponent(payload)}`;
}

async function groupLeagueStartUrl(chatId: number | string) {
  const botInfo = await bot.api.getMe();
  return "https://t.me/" + botInfo.username + "?start=" + encodeURIComponent("league_" + chatId);
}

async function appEntryKeyboard(chatType: string, label: string, section = "home") {
  const target = appSections.has(section) ? section : "home";
  if (chatType === "private") {
    return new InlineKeyboard().webApp(label, target === "home" ? appSectionUrl() : appSectionUrl(target));
  }
  const botInfo = await bot.api.getMe();
  const privateLink = `https://t.me/${botInfo.username}?start=${encodeURIComponent(`app_${target}`)}`;
  return new InlineKeyboard().url(label, privateLink);
}

function mainMenu() {
  return new InlineKeyboard()
    .text("🏟 وضعیت باشگاه", "club_section:overview")
    .text("➕ ساخت باشگاه", "club_create_help")
    .row()
    .text("👥 ترکیب بازیکنان", "club_section:squad")
    .text("⚽ مسابقات", "club_section:matches")
    .row()
    .text("💰 امور مالی", "club_section:finance")
    .text("🎯 مأموریت‌ها", "club_section:missions")
    .row()
    .text("🎓 آکادمی", "club_section:academy")
    .text("🧑‍💼 کادر فنی", "club_section:staff")
    .row()
    .text("🧠 تاکتیک", "club_section:tactics")
    .webApp("🔄 بازار نقل‌وانتقالات", appSectionUrl("market-heading"))
    .row()
    .webApp("🎮 ورود به مینی‌اپ", appSectionUrl())
    .row()
    .text("📖 راهنما", "help")
    .text("🩺 وضعیت سرویس", "status");
}

bot.command("start", async (ctx) => {
  const payload = ctx.match.trim();
  const appLink = payload.match(/^app_([a-z-]+)$/i);
  const appSection = appLink?.[1];
  if (appSection && appSections.has(appSection)) {
    await ctx.reply("برای ادامه، مینی‌اپ یازده را باز کن.", {
      reply_markup: await appEntryKeyboard("private", "باز کردن یازده", appSection),
    });
    return;
  }
  const leagueLink = payload.match(/^league_(-?\d+)$/i);
  if (leagueLink) {
    const groupChatId = leagueLink[1] ?? "";
    const url = appUrlWithParams({ groupChatId, groupPanel: "league" });
    await ctx.reply("🏆 برای ایجاد لیگ و ثبت‌نام باشگاه، به خود گروه تلگرام برگرد و دستور «لیگ محلی» را بفرست یا دکمه لیگ محلی را در منوی گروه بزن.\n\nورود به مینی‌اپ فقط برای مشاهده جزئیات و مدیریت تکمیلی اختیاری است.", {
      reply_markup: new InlineKeyboard().webApp("📊 مشاهده اختیاری لیگ در مینی‌اپ", url),
    });
    return;
  }
  const groupLink = payload.match(/^group_(-?\d+)(?:_([0-9a-f-]{36}))?$/i);
  if (groupLink) {
    const groupChatId = groupLink[1];
    if (!groupChatId) {
      await ctx.reply("شناسهٔ گروه معتبر نیست.");
      return;
    }
    const gameId = groupLink[2];
    const appUrl = appUrlWithParams({ groupChatId, ...(gameId ? { gameId } : {}) });
    await ctx.reply("برای ادامهٔ چالش به گروه تلگرام برگرد؛ انتخاب‌ها و نوبت‌ها در خود گروه انجام می‌شوند. مینی‌اپ فقط برای مشاهدهٔ تکمیلی اختیاری است.", {
      reply_markup: new InlineKeyboard().webApp(gameId ? "📊 مشاهدهٔ تکمیلی چالش" : "📊 مشاهدهٔ تکمیلی گروه", appUrl),
    });
    return;
  }
  if (ctx.chat.type === "group" || ctx.chat.type === "supergroup") {
    if (apiUrl && botInternalSecret) {
      try {
        const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
          body: JSON.stringify({ telegramChatId: ctx.chat.id, title: ctx.chat.title ?? "گروه تلگرام" }),
        });
        if (!response.ok) console.error("Group /start registration failed", { chatId: ctx.chat.id, status: response.status });
      } catch (error) { console.error("Group /start registration request failed", error); }
    }
    await ctx.reply("🏟 منوی گروه یازده\nهمه عملیات گروهی را همین‌جا انجام بده:", {
      reply_markup: new InlineKeyboard()
        .text("🎮 چالش‌های گروه", "group_challenges_open")
        .row()
        .text("🏆 لیگ محلی", "local_league_open")
        .row()
        .url("📲 ورود اختیاری به مینی‌اپ", await groupStartUrl(ctx.chat.id)),
    });
    return;
  }
  if (ctx.chat.type === "private") {
    await showStartMenuOrRegistration(ctx);
    return;
  }
  await ctx.reply(
    "به یازده خوش آمدی! برای ادامه، یازده را در گفت‌وگوی خصوصی ربات باز کن.",
    { reply_markup: await appEntryKeyboard(ctx.chat.type, "باز کردن یازده") },
  );
});

bot.command("menu", async (ctx) => {
  if (ctx.chat.type === "private") {
    await showStartMenuOrRegistration(ctx);
  } else {
    try { await ensureGroupRegistered(ctx.chat.id, ctx.chat.title ?? "گروه تلگرام"); }
    catch (error) { console.error("Group menu registration failed", { chatId: ctx.chat.id, error }); }
    await ctx.reply("🏟 منوی گروه یازده\nامکانات گروه را مستقیم از همین‌جا مدیریت کن:", {
      reply_markup: new InlineKeyboard()
        .text("🎮 چالش‌های گروه", "group_challenges_open")
        .row()
        .text("🏆 لیگ محلی", "local_league_open")
        .row()
        .url("📲 ورود اختیاری به مینی‌اپ", await groupStartUrl(ctx.chat.id)),
    });
  }
});

bot.command("club", async (ctx) => {
  const input = ctx.match.trim();
  if (input.toLowerCase().startsWith("create ")) {
    const pieces = input.slice(7).split("|").map((part) => part.trim());
    const name = pieces[0];
    const slug = pieces[1];
    if (!ctx.from || ctx.chat.type !== "private" || !name || !slug) {
      await ctx.reply("ساخت باشگاه در گفت‌وگوی خصوصی: /club create نام باشگاه | slug-english");
      return;
    }
    if (!apiUrl || !botInternalSecret) {
      await ctx.reply("سرویس ساخت باشگاه در حال حاضر پیکربندی نشده است.");
      return;
    }
    try {
      const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-clubs/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
        body: JSON.stringify({ telegramUserId: ctx.from.id, firstName: ctx.from.first_name, lastName: ctx.from.last_name, username: ctx.from.username, name, slug }),
      });
      const body = await response.json() as { error?: string; clubId?: string };
      if (!response.ok) {
        const messages: Record<string, string> = {
          club_conflict_or_already_owned: "این شناسهٔ باشگاه تکراری است یا قبلاً باشگاه ساخته‌ای.",
          club_name_or_slug_invalid: "نام یا شناسهٔ باشگاه معتبر نیست. شناسه باید انگلیسی و شامل حروف، عدد و خط تیره باشد.",
        };
        await ctx.reply(messages[body.error ?? ""] ?? "ساخت باشگاه انجام نشد؛ کمی بعد دوباره تلاش کن.");
        return;
      }
      await ctx.reply(`باشگاهت ساخته شد! شناسه: ${body.clubId}\nاز این پس می‌توانی با /menu به گزینه‌های ربات دسترسی داشته باشی.`, { reply_markup: mainMenu() });
    } catch (error) {
      console.error("Telegram-native club creation failed", error);
      await ctx.reply("ارتباط با سرویس بازی برقرار نشد؛ کمی بعد دوباره تلاش کن.");
    }
    return;
  }
  if (ctx.chat.type === "private") { await beginClubCreation(ctx); return; }
  await ctx.reply("برای ساخت باشگاه، این گزینه را در گفت‌وگوی خصوصی ربات باز کن.", {
    reply_markup: await appEntryKeyboard(ctx.chat.type, "ورود به باشگاه"),
  });
});

bot.command("missions", async (ctx) => {
  await ctx.reply("مأموریت‌ها و پاداش‌های باشگاه از بخش مدیریت باشگاه در مینی‌اپ قابل پیگیری‌اند.", {
    reply_markup: await appEntryKeyboard(ctx.chat.type, "مأموریت‌های باشگاه", "community-heading"),
  });
});

bot.command("union", async (ctx) => {
  await ctx.reply("برای ایجاد یا پیوستن به اتحادیه و دیدن فهرست اتحادیه‌ها، مینی‌اپ را باز کن.", {
    reply_markup: await appEntryKeyboard(ctx.chat.type, "اتحادیه‌ها", "community-heading"),
  });
});

async function createGroupGameForChat(ctx: Context, gameType: string) {
  if (!ctx.from || !ctx.chat || (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup")) {
    await ctx.reply("این دستور را داخل گروه تلگرام اجرا کن.");
    return;
  }
  if (!apiUrl || !botInternalSecret) {
    await ctx.reply("سرویس چالش‌های گروهی در دسترس نیست.");
    return;
  }
  const maxParticipants = gameType === "survival" ? 10 : 2;
  try {
    await ensureGroupRegistered(ctx.chat.id, ctx.chat.title ?? "گروه تلگرام");
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/games`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramUserId: ctx.from.id, telegramChatId: ctx.chat.id, gameType, entryFee: 0, maxParticipants }),
    });
    const body = await response.json() as { error?: string; gameId?: string; prizePool?: number };
    if (!response.ok || !body.gameId) {
      const messages: Record<string, string> = {
        telegram_group_membership_required: "برای ساخت چالش باید عضو همین گروه باشی.",
        telegram_group_not_linked: "گروه هنوز ثبت نشده است؛ ربات را یک‌بار از گروه خارج و دوباره اضافه کن.",
        telegram_user_not_registered: "ابتدا در گفت‌وگوی خصوصی ربات /start را بزن و باشگاهت را بساز.",
        club_required_before_group_game: "برای ساخت چالش ابتدا باشگاهت را بساز.",
      };
      await ctx.reply(messages[body.error ?? ""] ?? "ساخت چالش انجام نشد؛ دوباره تلاش کن.");
      return;
    }
    let privateLink: string | null = null;
    try { privateLink = await groupStartUrl(ctx.chat.id, body.gameId); }
    catch (linkError) { console.warn("Optional challenge Mini App link unavailable", { gameId: body.gameId, linkError }); }
    const labels: Record<string, string> = { draft: "درفت", penalty: "پنالتی", cards: "کارت", survival: "بقا", quiz: "اطلاعات", guess: "حدس بازیکن" };
    const challengeKeyboard = new InlineKeyboard().text("🎮 مشاهده چالش در گروه", "challenge_continue:" + body.gameId);
    if (privateLink) challengeKeyboard.row().url("📊 مینی‌اپ (اختیاری)", privateLink);
    const sent = await ctx.reply(
      `⚽ چالش ${labels[gameType] ?? gameType} ساخته شد!\nورودی: رایگان\nجایزه گروهی: ${Number(body.prizePool ?? 0).toLocaleString("fa-IR")} سکه\n\nبرای شرکت و ادامه، از دکمه‌های همین گروه استفاده کن؛ مینی‌اپ اختیاری است.`,
      { reply_markup: challengeKeyboard },
    );
    await registerGroupGameMessage(body.gameId, ctx.chat.id, sent.message_id, "main");
  } catch (error) {
    console.error("Group challenge creation failed", error);
    await ctx.reply("ارتباط با سرویس چالش‌ها برقرار نشد.");
  }
}

function groupChallengeMenu() {
  return new InlineKeyboard()
    .text("🎴 چالش درفت", "challenge_create:draft")
    .text("🥅 چالش پنالتی", "challenge_create:penalty")
    .row()
    .text("🃏 چالش کارت", "challenge_create:cards")
    .text("🏃 چالش بقا", "challenge_create:survival")
    .row()
    .text("🧠 چالش اطلاعات", "challenge_create:quiz")
    .text("🔎 حدس بازیکن", "challenge_create:guess");
}

type ActiveGroupGame = { id: string; game_type: string; title: string | null; entry_fee: number; prize_pool: number; max_participants: number; status: string; participant_count: number; isCreator?: boolean };


function compactGameUuid(value: string): string {
  const hex = value.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error("game_uuid_invalid");
  return BigInt("0x" + hex).toString(36);
}

function expandGameUuid(value: string): string | null {
  if (!/^[0-9a-z]+$/i.test(value)) return null;
  let number = 0n;
  for (const char of value.toLowerCase()) {
    const digit = parseInt(char, 36);
    if (!Number.isInteger(digit) || digit < 0 || digit >= 36) return null;
    number = number * 36n + BigInt(digit);
  }
  const hex = number.toString(16).padStart(32, "0");
  if (hex.length !== 32) return null;
  return hex.slice(0,8) + "-" + hex.slice(8,12) + "-" + hex.slice(12,16) + "-" + hex.slice(16,20) + "-" + hex.slice(20);
}

async function submitGroupGameAction(chatId: number, telegramUserId: number, gameId: string,
  actionType: "draft_pick" | "submit" | "hint", action?: Record<string, unknown>, cardId?: string): Promise<{ ok: boolean; error?: string; result?: Record<string, unknown> }> {
  if (!apiUrl || !botInternalSecret) return { ok: false, error: "service_unavailable" };
  const response = await fetch(apiUrl.replace(/\/$/, "") + "/internal/telegram-groups/games/action", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
    body: JSON.stringify({ telegramChatId: chatId, telegramUserId, gameId, actionType, action, cardId }),
  });
  const body = await response.json().catch(() => ({})) as { error?: string; result?: Record<string, unknown> };
  return response.ok ? { ok: true, result: body.result ?? {} } : { ok: false, error: body.error ?? "group_game_action_failed" };
}

async function registerGroupGameMessage(gameId: string, chatId: number, messageId: number, kind: "main" | "ephemeral" | "clear_ephemeral"): Promise<void> {
  if (!apiUrl || !botInternalSecret) return;
  const response = await fetch(apiUrl.replace(/\/$/, "") + "/internal/telegram-groups/games/message", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
    body: JSON.stringify({ gameId, telegramChatId: chatId, messageId, kind }),
  });
  if (!response.ok) console.warn("Group game message tracking failed", { gameId, chatId, messageId, kind, status: response.status });
}

async function sendGroupGameState(ctx: Context, chatId: number, gameId: string, preferredMessageId?: number): Promise<void> {
  if (!ctx.from || !apiUrl || !botInternalSecret) return;
  const url = new URL(apiUrl.replace(/\/$/, "") + "/internal/telegram-groups/games/state");
  url.searchParams.set("chatId", String(chatId));
  url.searchParams.set("telegramUserId", String(ctx.from.id));
  url.searchParams.set("gameId", gameId);
  const response = await fetch(url, { headers: { "X-Bot-Internal-Secret": botInternalSecret } });
  const body = await response.json().catch(() => ({})) as {
    error?: string;
    game?: { id: string; game_type: string; title: string | null; status: string; current_round: number; max_participants: number; winner_user_id?: string | null; state: Record<string, any>; settings?: Record<string, any> };
    participants?: { user_id?: string; first_name: string; score: number; status?: string }[];
    isCreator?: boolean;
    isParticipant?: boolean;
    currentTurnName?: string | null;
    currentTurnTelegramUserId?: number | null;
  };
  if (!response.ok || !body.game) {
    if (body.error === "group_game_participant_required") { await replyActiveGroupChallenges(ctx); return; }
    throw new Error(body.error ?? "group_game_state_load_failed");
  }
  const game = body.game;
  const state = game.state ?? {};
  const participants = body.participants ?? [];
  const labels: Record<string,string> = { draft: "درفت", penalty: "پنالتی", cards: "کارت", quiz: "اطلاعات", guess: "حدس بازیکن", survival: "بقا" };
  const title = game.title ?? labels[game.game_type] ?? "چالش گروهی";
  const keyboard = new InlineKeyboard();
  let hasButtons = false;
  const statusText = game.status === "open" ? "در انتظار بازیکن" : game.status === "active" ? "در حال اجرا" : game.status === "completed" ? "پایان‌یافته" : game.status === "cancelled" ? "لغوشده" : game.status;
  let message = "🎮 چالش " + title + "\nوضعیت: " + statusText + "\n";
  if (participants.length) message += "شرکت‌کنندگان: " + participants.map((p) => p.first_name).join(" و ") + "\n";

  if (game.status === "open") {
    message += "ظرفیت: " + participants.length + "/" + Number(game.max_participants ?? 2) + "\n";
    const capacity = Number(game.max_participants ?? 2);
    if (participants.length < capacity) { keyboard.text("ورود به چالش", "challenge_join:" + game.id); hasButtons = true; }
    // This is one shared group message, so the creator's Start action must remain visible
    // even when the second participant is the user who triggered the refresh.
    if (participants.length >= 2) { keyboard.text("شروع", "challenge_manage:start:" + game.id); hasButtons = true; }
    if (body.isCreator) { keyboard.text("لغو", "challenge_manage:cancel:" + game.id); hasButtons = true; }
  } else if (game.status === "active") {
    const round = Number(state.round ?? game.current_round ?? 1);
    message += "مرحله: " + round + "\n";
    const encodedGame = compactGameUuid(game.id);

    if (game.game_type === "draft") {
      message += "نوبت انتخاب: " + (body.currentTurnName ?? "بازیکن بعدی") + "\n";
      const pools = state.availablePools ?? state.pools ?? {};
      const cards = round === 1 ? (Array.isArray(pools.goalkeeper) ? pools.goalkeeper : [])
        : ["defender","midfielder","attacker"].flatMap((key) => Array.isArray(pools[key]) ? pools[key] : []);
      message += "فقط " + (body.currentTurnName ?? "بازیکن نوبت") + " می‌تواند انتخاب کند.\n";
      message += round === 1 ? "دروازه‌بان موردنظر را انتخاب کن:" : "یکی از بازیکنان زمین را انتخاب کن:";
      if (!cards.length) message += "\nفهرست بازیکنان این مرحله خالی است؛ وضعیت بازی نیاز به بررسی دارد.";
      for (const card of cards.slice(0,40)) {
        if (typeof card.id !== "string") continue;
        keyboard.text(String(card.full_name) + " · " + String(card.overall), "gd:" + encodedGame + ":" + encodeGroupCardId(card.id)).row();
        hasButtons = true;
      }
    } else if (game.game_type === "quiz" || game.game_type === "survival") {
      const question = state.currentQuestion;
      message += "سؤال: " + (question?.prompt ?? "سؤال فعلی در دسترس نیست.") + "\n";
      if (game.game_type === "survival") {
        const activeCount = Number(state.activeCount ?? participants.filter((p) => p.status === "active").length);
        message += "پاسخ‌ها: " + Number(state.answeredCount ?? 0) + " از " + activeCount + " بازیکن فعال\n";
      }
      const answeredCount = Number(state.answeredCount ?? 0);
      const requiredCount = Number(state.activeCount ?? participants.length);
      message += "پاسخ‌های ثبت‌شده: " + answeredCount + " از " + requiredCount + "\n";
      if (answeredCount >= requiredCount) {
        message += "همه پاسخ‌ها ثبت شد؛ در حال آماده‌سازی مرحله بعد.";
      } else {
        message += "هر بازیکن فقط یک پاسخ ثبت می‌کند:";
        const options = Array.isArray(question?.options) ? question.options : [];
        options.slice(0,4).forEach((option: unknown,index: number) => {
          keyboard.text((index+1) + ". " + String(option).slice(0,42), "ga:" + encodedGame + ":q:" + index).row();
          hasButtons = true;
        });
      }
    } else if (game.game_type === "penalty") {
      const shooter = round % 2 === 1 ? participants[0] : participants[1];
      const keeper = round % 2 === 1 ? participants[1] : participants[0];
      message += "زننده پنالتی: " + (shooter?.first_name ?? "—") + "\nدروازه‌بان: " + (keeper?.first_name ?? "—") + "\n";
      const results = Array.isArray(state.roundResults) ? state.roundResults : [];
      for (const result of results.slice(-5)) {
        const shooterName = participants.find((p) => p.user_id === result.shooterId)?.first_name ?? "بازیکن";
        const keeperName = participants.find((p) => p.user_id === result.keeperId)?.first_name ?? "دروازه‌بان";
        const direction = (value: string) => value === "left" ? "چپ" : value === "right" ? "راست" : "وسط";
        message += result.round + ". " + shooterName + " ← " + direction(result.shooterChoice) + " | " + keeperName + " ← " + direction(result.keeperChoice) + " | " + (result.goal ? "🥅 گل" : "🧤 مهار") + "\n";
      }
      message += "نتیجه فعلی: " + participants.map((p) => p.first_name + " " + Number(p.score ?? 0)).join(" · ") + "\n";
      const actionCount = Number(state.actionCount ?? 0);
      if (actionCount >= 2) {
        message += "هر دو انتخاب ثبت شد؛ نتیجه در حال محاسبه است.";
      } else {
        message += "انتخاب‌ها: " + actionCount + " از 2\nجهت ضربه یا مهار را انتخاب کن:";
        keyboard.text("⬅️ چپ", "ga:" + encodedGame + ":p:left")
          .text("⬆️ وسط", "ga:" + encodedGame + ":p:center")
          .text("➡️ راست", "ga:" + encodedGame + ":p:right");
        hasButtons = true;
      }
    } else if (game.game_type === "cards") {
      message += "کارت موردنظر را انتخاب کن:";
      const hand = Array.isArray(state.myHand) ? state.myHand : [];
      for (const card of hand.slice(0,10)) {
        if (typeof card.id !== "string") continue;
        keyboard.text(String(card.full_name) + " · " + String(card.overall), "gc:" + encodedGame + ":" + encodeGroupCardId(card.id)).row();
        hasButtons = true;
      }
    } else if (game.game_type === "guess") {
      const clues = Array.isArray(state.currentPlayer?.clues) ? state.currentPlayer.clues : [];
      message += "سرنخ‌ها:\n" + clues.map((clue: unknown,index: number) => (index+1) + ". " + String(clue)).join("\n") + "\nبرای پاسخ در گروه بنویس: حدس نام بازیکن";
      keyboard.text("🔎 دریافت سرنخ بعدی", "gh:" + encodedGame);
      hasButtons = true;
    }
  } else if (game.status === "completed") {
    const scores = state.finalScores ?? state.scores ?? {};
    const winnerId = typeof state.winner === "string" ? state.winner : typeof game.winner_user_id === "string" ? game.winner_user_id : null;
    const winner = participants.find((p) => p.user_id === winnerId)?.first_name;
    message += "🏁 نتیجه نهایی\n" + participants.map((p) => p.first_name + ": " + Number(scores[p.user_id ?? ""] ?? p.score ?? 0) + " امتیاز").join("\n");
    if (game.game_type === "penalty" && Array.isArray(state.roundResults) && state.roundResults.length) {
      const direction = (value: string) => value === "left" ? "چپ" : value === "right" ? "راست" : "وسط";
      message += "\nکارنامه ضربه‌ها:";
      for (const result of state.roundResults) {
        const shooterName = participants.find((p) => p.user_id === result.shooterId)?.first_name ?? "بازیکن";
        const keeperName = participants.find((p) => p.user_id === result.keeperId)?.first_name ?? "دروازه‌بان";
        message += "\n" + result.round + ". " + shooterName + " ← " + direction(result.shooterChoice) + " | " + keeperName + " ← " + direction(result.keeperChoice) + " | " + (result.goal ? "🥅 گل" : "🧤 مهار");
      }
    }
    message += winner ? "\n🏆 برنده: " + winner : "\nنتیجه: مساوی";
  } else if (game.status === "cancelled") {
    message += "این چالش لغو شد.";
  }

  if (game.status !== "completed" && game.status !== "cancelled") {
    try {
      keyboard.row().url("📊 مینی‌اپ (اختیاری)", await groupStartUrl(chatId, game.id));
      hasButtons = true;
    } catch (error) {
      console.warn("Optional Mini App link could not be generated", { gameId, error });
    }
  }

  const markup = hasButtons ? keyboard : new InlineKeyboard();
  const storedMessageId = Number(game.settings?.telegramMessageId);
  const targetMessageId = preferredMessageId ?? (Number.isSafeInteger(storedMessageId) && storedMessageId > 0 ? storedMessageId : undefined);
  let finalMessageId = targetMessageId;
  if (targetMessageId) {
    try {
      await ctx.api.editMessageText(chatId, targetMessageId, message, { reply_markup: markup });
    } catch (error) {
      const description = error instanceof Error ? error.message : String(error);
      if (/message is not modified/i.test(description)) {
        // The current group message already contains this state.
      } else if (/message to edit not found|message can't be edited|message_id_invalid|message not found/i.test(description)) {
        console.warn("The stored group game message is no longer editable; replacing it", { gameId, targetMessageId, error });
        const sent = await ctx.api.sendMessage(chatId, message, { reply_markup: markup });
        finalMessageId = sent.message_id;
      } else {
        console.error("Group game message edit failed; suppressing duplicate message", { gameId, targetMessageId, error });
        throw error;
      }
    }
  } else {
    const sent = await ctx.api.sendMessage(chatId, message, { reply_markup: markup });
    finalMessageId = sent.message_id;
  }
  if (finalMessageId) {
    await registerGroupGameMessage(game.id, chatId, finalMessageId, "main");
  }

  if (game.status === "completed" || game.status === "cancelled") {
    const ephemeral = Array.isArray(game.settings?.telegramEphemeralMessages) ? game.settings!.telegramEphemeralMessages as { messageId?: number }[] : [];
    for (const item of ephemeral) {
      if (!Number.isSafeInteger(item.messageId)) continue;
      try { await ctx.api.deleteMessage(chatId, Number(item.messageId)); } catch { /* already removed or too old */ }
    }
    await registerGroupGameMessage(game.id, chatId, 0, "clear_ephemeral");
  }
}

async function replyActiveGroupChallenges(ctx: Context) {
  if (!ctx.chat || !ctx.from || (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup")) {
    await ctx.reply("برای دیدن چالش‌های فعال، این دستور را داخل گروه تلگرام بفرست.");
    return;
  }
  if (!apiUrl || !botInternalSecret) { await ctx.reply("سرویس چالش‌های گروهی در دسترس نیست."); return; }
  try {
    await ensureGroupRegistered(ctx.chat.id, ctx.chat.title ?? "گروه تلگرام");
    const url = new URL(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/games`);
    url.searchParams.set("chatId", String(ctx.chat.id));
    url.searchParams.set("telegramUserId", String(ctx.from.id));
    const response = await fetch(url, { headers: { "X-Bot-Internal-Secret": botInternalSecret } });
    const body = await response.json().catch(() => ({})) as { games?: ActiveGroupGame[]; error?: string };
    if (!response.ok) throw new Error(body.error ?? "group_games_load_failed");
    const games = body.games ?? [];
    if (!games.length) {
      await ctx.reply("هنوز چالش فعالی در این گروه وجود ندارد. نوع چالش را انتخاب کن یا مستقیم بنویس «چالش درفت».", { reply_markup: groupChallengeMenu() });
      return;
    }
    const labels: Record<string, string> = { draft: "درفت", penalty: "پنالتی", cards: "کارت", survival: "بقا", quiz: "اطلاعات", guess: "حدس" };
    const keyboard = new InlineKeyboard();
    for (const game of games.slice(0, 8)) {
      const title = game.title ?? labels[game.game_type] ?? game.game_type;
      keyboard.text(game.status === "open" ? `🎮 ${title} · ${game.participant_count}/${game.max_participants}` : `▶️ ادامه ${title}`, game.status === "open" ? `challenge_join:${game.id}` : `challenge_continue:${game.id}`);
      if (game.isCreator && game.status === "open") {
        keyboard.text("▶️ شروع", `challenge_manage:start:${game.id}`).text("✖️ لغو", `challenge_manage:cancel:${game.id}`);
      }
      keyboard.row();
    }
    keyboard.text("➕ ساخت چالش جدید", "challenge_show_types");
    const lines = games.slice(0, 8).map((game, index) => `${index + 1}. ${game.title ?? labels[game.game_type] ?? game.game_type} · ${game.participant_count}/${game.max_participants} نفر · جایزه ${Number(game.prize_pool).toLocaleString("fa-IR")} سکه`);
    await ctx.reply(`⚽ چالش‌های فعال گروه\n${lines.join("\n")}\n\nبرای ورود، یکی از دکمه‌ها را انتخاب کن.`, { reply_markup: keyboard });
  } catch (error) {
    console.error("Active group challenges lookup failed", error);
    await ctx.reply("بارگذاری چالش‌های فعال انجام نشد؛ کمی بعد دوباره تلاش کن.");
  }
}

bot.command("challenge", async (ctx) => replyActiveGroupChallenges(ctx));

bot.command("game", async (ctx) => {
  const aliases: Record<string, string> = {
    draft: "draft", درفت: "draft", penalty: "penalty", پنالتی: "penalty",
    cards: "cards", کارت: "cards", survival: "survival", بقا: "survival", quiz: "quiz", اطلاعات: "quiz", guess: "guess", حدس: "guess",
  };
  const gameType = aliases[ctx.match.trim().toLowerCase()];
  if (!gameType) {
    await ctx.reply("نوع بازی را مشخص کن: /game draft یا /game penalty یا /game cards یا /game survival");
    return;
  }
  await createGroupGameForChat(ctx, gameType);
});

bot.hears(/^چالش$/u, async (ctx) => replyActiveGroupChallenges(ctx));

bot.callbackQuery("challenge_show_types", async (ctx) => {
  await ctx.answerCallbackQuery();
  try { await ctx.editMessageText("نوع چالش جدید را انتخاب کن:", { reply_markup: groupChallengeMenu() }); }
  catch { await ctx.reply("نوع چالش جدید را انتخاب کن:", { reply_markup: groupChallengeMenu() }); }
});

bot.callbackQuery(/^challenge_join:([0-9a-f-]{36})$/, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  if (!chatId || !ctx.from || !apiUrl || !botInternalSecret) {
    await ctx.answerCallbackQuery({ text: "اطلاعات گروه یا سرویس در دسترس نیست.", show_alert: true });
    return;
  }
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/games/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramChatId: chatId, telegramUserId: ctx.from.id, gameId: ctx.match[1] }),
    });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) {
      const message = body.error === "telegram_group_membership_required" ? "برای ورود باید عضو گروه باشی."
        : body.error === "telegram_user_not_registered" ? "ابتدا در گفت‌وگوی خصوصی ربات /start را بزن."
        : body.error === "club_required_before_group_game" ? "ابتدا باشگاهت را بساز."
        : body.error === "group_game_full" ? "ظرفیت چالش تکمیل شده است."
        : body.error === "group_game_already_joined" ? "قبلاً وارد این چالش شده‌ای."
        : body.error ?? "ورود به چالش انجام نشد.";
      await ctx.answerCallbackQuery({ text: message, show_alert: true });
      return;
    }
    await sendGroupGameState(ctx, chatId, ctx.match[1] ?? "", ctx.callbackQuery.message?.message_id);
    await ctx.answerCallbackQuery({ text: "ورود به چالش ثبت شد." });
  } catch (error) {
    console.error("Group challenge join failed", error);
    await ctx.answerCallbackQuery({ text: "ارتباط با سرویس چالش برقرار نشد.", show_alert: true });
  }
});


bot.callbackQuery(/^challenge_continue:([0-9a-f-]{36})$/, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  if (!chatId || !ctx.from) { await ctx.answerCallbackQuery({ text: "اطلاعات گروه در دسترس نیست.", show_alert: true }); return; }
  try {
    await sendGroupGameState(ctx, chatId, ctx.match[1] ?? "", ctx.callbackQuery.message?.message_id);
    await ctx.answerCallbackQuery({ text: "وضعیت چالش به‌روزرسانی شد." });
  } catch (error) {
    console.error("Group game state render failed", { gameId: ctx.match[1], error });
    await ctx.answerCallbackQuery({ text: "نمایش وضعیت انجام نشد؛ دوباره تلاش کن.", show_alert: true });
  }
});

bot.callbackQuery(/^gd:([0-9a-z]+):([a-z0-9_-]{1,32})$/i, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  const gameId = expandGameUuid(ctx.match[1] ?? "");
  const cardId = decodeGroupCardId(ctx.match[2] ?? "");
  if (!chatId || !ctx.from || !gameId || !cardId) { await ctx.answerCallbackQuery({ text: "شناسه انتخاب معتبر نیست.", show_alert: true }); return; }
  const result = await submitGroupGameAction(chatId, ctx.from.id, gameId, "draft_pick", undefined, cardId);
  if (!result.ok) {
    const message = result.error === "draft_not_your_turn" ? "هنوز نوبت انتخاب بازیکن دیگر است."
      : result.error === "draft_turn_expired" ? "زمان این انتخاب تمام شده؛ وضعیت جدید را دریافت کن."
      : result.error === "draft_goalkeeper_required" ? "در این مرحله باید دروازه‌بان انتخاب شود."
      : result.error === "draft_field_player_required" ? "در این مرحله باید بازیکن زمین انتخاب شود."
      : "این بازیکن دیگر قابل انتخاب نیست.";
    await ctx.answerCallbackQuery({ text: message, show_alert: true });
    return;
  }
  await ctx.answerCallbackQuery({ text: "انتخاب ثبت شد." });
  await sendGroupGameState(ctx, chatId, gameId, ctx.callbackQuery.message?.message_id);
});

bot.callbackQuery(/^gc:([0-9a-z]+):([a-z0-9_-]{1,32})$/i, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  const gameId = expandGameUuid(ctx.match[1] ?? "");
  const cardId = decodeGroupCardId(ctx.match[2] ?? "");
  if (!chatId || !ctx.from || !gameId || !cardId) { await ctx.answerCallbackQuery({ text: "شناسه کارت معتبر نیست.", show_alert: true }); return; }
  const result = await submitGroupGameAction(chatId, ctx.from.id, gameId, "submit", { cardId });
  if (!result.ok) { await ctx.answerCallbackQuery({ text: "این کارت دیگر قابل انتخاب نیست.", show_alert: true }); return; }
  await ctx.answerCallbackQuery({ text: "کارت انتخاب شد." });
  await sendGroupGameState(ctx, chatId, gameId, ctx.callbackQuery.message?.message_id);
});

bot.callbackQuery(/^ga:([0-9a-z]+):(q|p):([0-9a-z]+)$/i, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  const gameId = expandGameUuid(ctx.match[1] ?? "");
  const mode = ctx.match[2];
  const value = ctx.match[3] ?? "";
  if (!chatId || !ctx.from || !gameId) { await ctx.answerCallbackQuery({ text: "شناسه چالش معتبر نیست.", show_alert: true }); return; }
  const action = mode === "q" ? { answer: Number(value) } : { choice: value };
  const result = await submitGroupGameAction(chatId, ctx.from.id, gameId, "submit", action);
  if (!result.ok) { await ctx.answerCallbackQuery({ text: result.error === "group_game_action_already_submitted" ? "پاسخ تو قبلاً ثبت شده است." : "ثبت انتخاب انجام نشد.", show_alert: true }); return; }
  await ctx.answerCallbackQuery({ text: "انتخاب ثبت شد." });
  if (mode === "p" && result.result?.roundResolved === true) {
    try {
      const animation = await ctx.api.sendDice(chatId, "⚽");
      await registerGroupGameMessage(gameId, chatId, animation.message_id, "ephemeral");
    } catch (error) { console.warn("Penalty animation could not be sent", { gameId, error }); }
  }
  await sendGroupGameState(ctx, chatId, gameId, ctx.callbackQuery.message?.message_id);
});

bot.callbackQuery(/^gh:([0-9a-z]+)$/i, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  const gameId = expandGameUuid(ctx.match[1] ?? "");
  if (!chatId || !ctx.from || !gameId) { await ctx.answerCallbackQuery({ text: "شناسه چالش معتبر نیست.", show_alert: true }); return; }
  const result = await submitGroupGameAction(chatId, ctx.from.id, gameId, "hint");
  if (!result.ok) { await ctx.answerCallbackQuery({ text: "دریافت سرنخ انجام نشد.", show_alert: true }); return; }
  await ctx.answerCallbackQuery({ text: "سرنخ جدید دریافت شد." });
  await sendGroupGameState(ctx, chatId, gameId, ctx.callbackQuery.message?.message_id);
});

bot.hears(/^حدس\s+(.+)$/u, async (ctx) => {
  if (!ctx.chat || !ctx.from || !ctx.message || (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup") || !apiUrl || !botInternalSecret) return;
  try {
    const url = new URL(apiUrl.replace(/\/$/, "") + "/internal/telegram-groups/games");
    url.searchParams.set("chatId", String(ctx.chat.id));
    url.searchParams.set("telegramUserId", String(ctx.from.id));
    const response = await fetch(url, { headers: { "X-Bot-Internal-Secret": botInternalSecret } });
    const body = await response.json().catch(() => ({})) as { games?: ActiveGroupGame[] };
    const game = (body.games ?? []).find((item) => item.game_type === "guess" && item.status === "active");
    if (!game) { await ctx.reply("چالش حدس فعالی در این گروه وجود ندارد."); return; }
    await registerGroupGameMessage(game.id, ctx.chat.id, ctx.message.message_id, "ephemeral");
    const result = await submitGroupGameAction(ctx.chat.id, ctx.from.id, game.id, "submit", { guess: (ctx.match[1] ?? "").trim(), clueLevel: 3 });
    if (!result.ok) { console.warn("Group guess submission rejected", { gameId: game.id, error: result.error }); return; }
    await sendGroupGameState(ctx, ctx.chat.id, game.id);
  } catch (error) {
    console.error("Group guess submission failed", error);
    await ctx.reply("ثبت حدس انجام نشد؛ دوباره تلاش کن.");
  }
});

bot.callbackQuery(/^challenge_manage:(start|cancel):([0-9a-f-]{36})$/, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  if (!chatId || !ctx.from || !apiUrl || !botInternalSecret) {
    await ctx.answerCallbackQuery({ text: "اطلاعات گروه یا سرویس در دسترس نیست.", show_alert: true });
    return;
  }
  const action = ctx.match[1] as "start" | "cancel";
  const gameId = ctx.match[2] ?? "";
  if (!gameId) { await ctx.answerCallbackQuery({ text: "شناسه چالش معتبر نیست.", show_alert: true }); return; }
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/games/manage`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramChatId: chatId, telegramUserId: ctx.from.id, gameId, action }),
    });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) {
      const errors: Record<string,string> = {
        group_game_not_found: "این چالش دیگر در دسترس نیست.",
        group_game_creator_required: "فقط سازنده چالش می‌تواند آن را مدیریت کند.",
        group_game_not_ready: "برای شروع، ابتدا دو بازیکن باید وارد چالش شوند.",
        group_game_needs_two_players: "برای شروع، ابتدا دو بازیکن باید وارد چالش شوند.",
        group_game_participant_required: "برای شروع باید ابتدا وارد همین چالش شده باشی.",
        group_game_not_open: "این چالش دیگر در وضعیت انتظار شروع نیست؛ وضعیت فعلی را دوباره دریافت کن.",
      };
      await ctx.answerCallbackQuery({ text: errors[body.error ?? ""] ?? "مدیریت چالش انجام نشد.", show_alert: true });
      return;
    }
    if (action === "start") {
      try {
        await sendGroupGameState(ctx, chatId, gameId, ctx.callbackQuery.message?.message_id);
        await ctx.answerCallbackQuery({ text: "چالش شروع شد." });
      } catch (renderError) {
        console.error("Challenge started but Telegram state rendering failed", { gameId, renderError });
        await ctx.answerCallbackQuery({ text: "چالش شروع شد؛ نمایش وضعیت را دوباره به‌روزرسانی کن.", show_alert: true });
      }
    } else {
      try { await ctx.api.editMessageText(chatId, ctx.callbackQuery.message!.message_id, "چالش لغو شد.", { reply_markup: new InlineKeyboard() }); }
      catch { /* the original message may already have been removed */ }
      await ctx.answerCallbackQuery({ text: "چالش لغو شد." });
    }
  } catch (error) {
    console.error("Group challenge management failed", error);
    await ctx.answerCallbackQuery({ text: "ارتباط با سرویس مدیریت چالش برقرار نشد.", show_alert: true });
  }
});

bot.hears(/^چالش\s+(درفت|پنالتی|کارت|بقا)$/u, async (ctx) => {
  if (!ctx.chat || (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup")) return;
  const matchedType = ctx.match[1] ?? "";
  const type = matchedType === "درفت" ? "draft" : matchedType === "پنالتی" ? "penalty" : matchedType === "کارت" ? "cards" : "survival";
  await createGroupGameForChat(ctx, type);
});

bot.callbackQuery(/^challenge_create:(draft|penalty|cards|survival|quiz|guess)$/, async (ctx) => {
  await ctx.answerCallbackQuery({ text: "در حال ساخت چالش…" });
  const gameType = ctx.match[1] ?? "draft";
  await createGroupGameForChat(ctx, gameType);
});

type GroupLeagueSnapshot = {
  registered: boolean;
  groupTitle?: string;
  league: { enabled: boolean; competition_id: string | null; activated_at: string | null; format?: string; status?: string; registration_deadline_at?: string | null } | null;
  entries: { club_id: string; club: { name: string; slug: string } | null }[];
  standings: { club_id: string; points: number; played: number; wins: number; draws: number; losses: number; goals_for: number; goals_against: number; club: { name: string; slug: string } | null }[];
  results: { home_club_id: string; away_club_id: string; kickoff_at: string; home_score: number; away_score: number; home?: { name: string } | null; away?: { name: string } | null; competition_round: number }[];
  upcomingMatches: { home_club_id: string; away_club_id: string; kickoff_at: string; status: string; home?: { name: string } | null; away?: { name: string } | null; competition_round: number }[];
  bracket: { round_no: number; match_no: number; home?: { name: string } | null; away?: { name: string } | null; winner?: { name: string } | null; resolved: boolean }[];
  topPlayers: { player_id: string; goals: number; appearances: number; rating_total: number; player_of_match_count: number; player: { full_name: string; position: string } | null; club: { name: string; slug: string } | null }[];
  rewards: { reward_type: string; group_currency: number; coins: number; player?: { full_name: string } | null; club?: { name: string } | null }[];
  treasury: { balance: number; total_earned: number } | null;
};

async function ensureGroupRegistered(chatId: number, title: string): Promise<void> {
  if (!apiUrl || !botInternalSecret) return;
  const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
    body: JSON.stringify({ telegramChatId: chatId, title: title || "گروه تلگرام" }),
  });
  if (!response.ok) throw new Error("telegram_group_register_failed");
}

async function getGroupLeague(chatId: number): Promise<GroupLeagueSnapshot | null> {
  if (!apiUrl || !botInternalSecret) return null;
  const url = new URL(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/league`);
  url.searchParams.set("chatId", String(chatId));
  const response = await fetch(url, { headers: { "X-Bot-Internal-Secret": botInternalSecret } });
  const body = await response.json().catch(() => ({})) as GroupLeagueSnapshot & { error?: string };
  if (!response.ok) throw new Error(body.error ?? "local_league_load_failed");
  return body;
}

async function replyGroupLeague(
  ctx: Context,
  view: "overview" | "table" | "results" | "schedule" | "players" | "rewards" = "overview"
) {
  if (!ctx.chat || (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup")) {
    await ctx.reply("این دستور را داخل گروه تلگرام اجرا کن.");
    return;
  }
  try {
    await ensureGroupRegistered(ctx.chat.id, ctx.chat.title ?? "گروه تلگرام");
    const data = await getGroupLeague(ctx.chat.id);
    const miniApp = new InlineKeyboard().url("🏆 ورود به لیگ محلی", await groupLeagueStartUrl(ctx.chat.id));
    if (!data?.registered) {
      await ctx.reply("گروه هنوز به یازده متصل نشده است. ربات را به گروه اضافه کن و دوباره تلاش کن.", { reply_markup: miniApp });
      return;
    }
    if (!data.league) {
      await ctx.reply(`🏆 لیگ محلی «${data.groupTitle ?? ctx.chat.title ?? "گروه"}» هنوز ایجاد نشده است. مدیر گروه می‌تواند از همین پیام لیگ را بسازد.`, {
        reply_markup: new InlineKeyboard()
          .text("➕ ایجاد لیگ محلی", "local_league_create")
          .row()
          .url("📲 مشاهده جزئیات در مینی‌اپ", await groupLeagueStartUrl(ctx.chat.id))
      });
      return;
    }
    const formatName = data.league.format === "knockout" ? "حذفی" : "دوره‌ای";
    const deadline = data.league.registration_deadline_at
      ? new Date(data.league.registration_deadline_at).toLocaleString("fa-IR")
      : "—";
    if (data.league.status === "registration" && !data.league.competition_id) {
      const names = data.entries.slice(0,20).map((entry,index) => `${index+1}. ${entry.club?.name ?? entry.club_id.slice(0,8)}`);
      await ctx.reply(
        `🏆 لیگ محلی ${formatName}\nوضعیت: ${data.league.enabled ? "ثبت‌نام فعال" : "غیرفعال"}\nشرکت‌کنندگان: ${data.entries.length} از حداقل ۴ باشگاه\nپایان ثبت‌نام: ${deadline}\n\n${names.length ? names.join("\n") + (data.entries.length>20 ? "\nو " + (data.entries.length-20) + " باشگاه دیگر" : "") : "هنوز باشگاهی ثبت‌نام نکرده است."}\n\nپس از ۲۴ ساعت، در صورت تکمیل حداقل ۴ باشگاه، لیگ خودکار آغاز می‌شود.`,
        { reply_markup: new InlineKeyboard().text("⚽ ثبت‌نام باشگاه من", "local_league_join").row().url("📲 جزئیات لیگ", await groupLeagueStartUrl(ctx.chat.id)) }
      );
      return;
    }
    if (view === "schedule") {
      const lines = (data.upcomingMatches ?? []).slice(0,8).map((match) =>
        `مرحله ${match.competition_round}: ${match.home?.name ?? "میزبان"} – ${match.away?.name ?? "میهمان"} | ${new Date(match.kickoff_at).toLocaleString("fa-IR")}`
      );
      await ctx.reply(`📅 برنامه لیگ محلی\n${lines.length ? lines.join("\n") : "مسابقه پیش‌رو وجود ندارد."}`, { reply_markup: miniApp });
      return;
    }
    if (view === "results") {
      const lines = (data.results ?? []).slice(0,8).map((match) =>
        `⚽ ${match.home?.name ?? match.home_club_id.slice(0,6)} ${match.home_score} - ${match.away_score} ${match.away?.name ?? match.away_club_id.slice(0,6)}`
      );
      await ctx.reply(`📋 نتایج لیگ محلی\n${lines.length ? lines.join("\n") : "هنوز نتیجه‌ای ثبت نشده است."}`, { reply_markup: miniApp });
      return;
    }
    if (view === "players") {
      const lines = (data.topPlayers ?? []).slice(0,8).map((player,index) =>
        `${index+1}. ${player.player?.full_name ?? "بازیکن"} · ${player.club?.name ?? ""} · ${player.goals} گل · میانگین ${(player.rating_total/Math.max(1,player.appearances)).toFixed(1)}`
      );
      await ctx.reply(`⭐ بازیکنان برتر لیگ محلی\n${lines.length ? lines.join("\n") : "هنوز آمار بازیکنان ثبت نشده است."}`, { reply_markup: miniApp });
      return;
    }
    if (view === "rewards") {
      const rewardNames: Record<string,string> = {
        champion: "قهرمانی", runner_up: "نایب‌قهرمانی", top_four: "چهار تیم برتر",
        participation: "پاداش حضور", top_scorer: "آقای گل", best_player: "بهترین بازیکن"
      };
      const lines = (data.rewards ?? []).slice(0,8).map((reward) =>
        `🎁 ${rewardNames[reward.reward_type] ?? "جایزه"} · ${reward.player?.full_name ?? reward.club?.name ?? ""} · ${reward.group_currency} ارز + ${reward.coins} سکه`
      );
      await ctx.reply(`🎁 جوایز لیگ محلی\nخزانه گروه: ${data.treasury?.balance ?? 0} ارز\n${lines.length ? lines.join("\n") : "جوایز پس از پایان لیگ پرداخت می‌شوند."}`, { reply_markup: miniApp });
      return;
    }
    const lines = (data.standings ?? []).slice(0,15).map((row,index) =>
      `${index+1}. ${row.club?.name ?? row.club_id.slice(0,8)} — ${row.points} امتیاز | ${row.played} بازی | برد ${row.wins} | مساوی ${row.draws} | باخت ${row.losses} | تفاضل ${row.goals_for-row.goals_against}`
    );
    await ctx.reply(
      `🏆 جدول لیگ محلی ${data.groupTitle ?? ""}\nوضعیت: ${data.league.status ?? "—"} · نوع: ${formatName}\n${lines.length ? lines.join("\n") : "جدول هنوز خالی است."}`,
      { reply_markup: miniApp }
    );
  } catch (error) {
    console.error("Telegram local league summary failed", error);
    await ctx.reply("بارگذاری اطلاعات لیگ محلی انجام نشد؛ کمی بعد دوباره تلاش کن.");
  }
}

async function promptGroupLeagueCreation(ctx: Context) {
  if (!ctx.chat || !ctx.from || (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup")) {
    await ctx.reply("ایجاد لیگ محلی فقط از داخل گروه امکان‌پذیر است.");
    return;
  }
  try {
    const member = await ctx.api.getChatMember(ctx.chat.id, ctx.from.id);
    if (member.status !== "creator" && member.status !== "administrator") {
      await ctx.reply("فقط مدیران گروه می‌توانند لیگ محلی ایجاد کنند.");
      return;
    }
    await ctx.reply("نوع لیگ محلی را انتخاب کن:", {
      reply_markup: new InlineKeyboard()
        .text("🔁 دوره‌ای", "local_league_format:round_robin")
        .text("🏆 حذفی", "local_league_format:knockout"),
    });
  } catch (error) {
    console.error("Local league admin check failed", error);
    await ctx.reply("بررسی دسترسی مدیر گروه انجام نشد. مطمئن شو ربات در گروه دسترسی لازم را دارد.");
  }
}

bot.hears(/^ایجاد لیگ محلی$/u, async (ctx) => promptGroupLeagueCreation(ctx));
bot.callbackQuery("local_league_open", async (ctx) => {
  await ctx.answerCallbackQuery();
  await replyGroupLeague(ctx, "overview");
});
bot.callbackQuery("group_challenges_open", async (ctx) => {
  await ctx.answerCallbackQuery();
  await replyActiveGroupChallenges(ctx);
});
bot.callbackQuery("local_league_create", async (ctx) => {
  await ctx.answerCallbackQuery();
  await promptGroupLeagueCreation(ctx);
});
bot.callbackQuery(/^local_league_format:(round_robin|knockout)$/, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  if (!chatId || !ctx.from || !apiUrl || !botInternalSecret) {
    await ctx.answerCallbackQuery({ text: "اطلاعات گروه یا سرویس در دسترس نیست.", show_alert: true });
    return;
  }
  await ctx.answerCallbackQuery({ text: "در حال ایجاد لیگ…" });
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/league/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramChatId: chatId, telegramUserId: ctx.from.id, firstName: ctx.from.first_name, format: ctx.match[1] }),
    });
    const body = await response.json().catch(() => ({})) as { error?: string; league?: { registration_deadline_at?: string } };
    if (!response.ok) {
      const errors: Record<string,string> = {
        telegram_group_admin_required: "فقط مدیران گروه می‌توانند لیگ محلی ایجاد کنند.",
        telegram_user_not_registered: "ابتدا در گفت‌وگوی خصوصی ربات /start را بزن و باشگاهت را ثبت کن.",
        local_league_already_configured: "برای این گروه قبلاً لیگ محلی ایجاد شده است.",
      };
      await ctx.reply(errors[body.error ?? ""] ?? "ایجاد لیگ انجام نشد؛ دوباره تلاش کن.");
      return;
    }
    const formatName = ctx.match[1] === "knockout" ? "حذفی" : "دوره‌ای";
    const deadline = body.league?.registration_deadline_at
      ? new Date(body.league.registration_deadline_at).toLocaleString("fa-IR")
      : "۲۴ ساعت آینده";
    await ctx.reply(`🏆 لیگ محلی ${formatName} ایجاد شد!\n\nحداقل تیم‌ها: ۴ باشگاه\nمهلت ثبت‌نام: تا ${deadline}\nشروع مسابقات: ساعت ۲۳:۰۰\n\nهر عضو گروه که باشگاه فعال دارد می‌تواند با دکمه زیر مستقیماً ثبت‌نام کند.`, {
      reply_markup: new InlineKeyboard().text("⚽ ورود و ثبت‌نام در لیگ", "local_league_join"),
    });
  } catch (error) {
    console.error("Local league creation failed", error);
    await ctx.reply("ارتباط با سرویس لیگ برقرار نشد؛ کمی بعد دوباره تلاش کن.");
  }
});
bot.callbackQuery("local_league_join", async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  if (!chatId || !ctx.from || !apiUrl || !botInternalSecret) {
    await ctx.answerCallbackQuery({ text: "اطلاعات گروه یا سرویس در دسترس نیست.", show_alert: true });
    return;
  }
  await ctx.answerCallbackQuery({ text: "در حال ثبت‌نام باشگاه…" });
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/league/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramChatId: chatId, telegramUserId: ctx.from.id }),
    });
    const body = await response.json().catch(() => ({})) as { error?: string; result?: { count?: number; minimumTeams?: number } };
    if (!response.ok) {
      const errors: Record<string,string> = {
        telegram_group_membership_required: "برای ثبت‌نام باید عضو همین گروه باشی.",
        telegram_user_not_registered: "ابتدا در گفت‌وگوی خصوصی ربات /start را بزن و باشگاهت را بساز.",
        club_required_before_local_league: "برای ورود به لیگ باید باشگاه فعال داشته باشی.",
        local_league_registration_closed: "مهلت ثبت‌نام لیگ تمام شده است.",
        local_league_not_configured: "هنوز لیگ محلی این گروه ایجاد نشده است.",
        local_league_already_joined: "باشگاهت قبلاً ثبت‌نام شده است.",
      };
      await ctx.reply(errors[body.error ?? ""] ?? "ثبت‌نام در لیگ انجام نشد؛ دوباره تلاش کن.");
      return;
    }
    const count = body.result?.count ?? 1;
    await ctx.reply(`✅ باشگاهت در لیگ محلی ثبت شد.\nتعداد ثبت‌نام‌ها: ${count}\nحداقل لازم برای شروع: ۴ باشگاه\nشروع خودکار پس از پایان مهلت ۲۴ ساعته.`);
  } catch (error) {
    console.error("Local league join failed", error);
    await ctx.reply("ارتباط با سرویس لیگ برقرار نشد؛ کمی بعد دوباره تلاش کن.");
  }
});

bot.command("league", async (ctx) => replyGroupLeague(ctx, "overview"));
bot.command("table", async (ctx) => replyGroupLeague(ctx, "table"));
bot.command("standings", async (ctx) => replyGroupLeague(ctx, "table"));
bot.command("ranking", async (ctx) => replyGroupLeague(ctx, "table"));
bot.command("results", async (ctx) => replyGroupLeague(ctx, "results"));
bot.hears(/^لیگ محلی$/u, async (ctx) => replyGroupLeague(ctx, "overview"));
bot.hears(/^جدول لیگ محلی$/u, async (ctx) => replyGroupLeague(ctx, "table"));
bot.hears(/^برنامه لیگ محلی$/u, async (ctx) => replyGroupLeague(ctx, "schedule"));
bot.hears(/^نتایج لیگ محلی$/u, async (ctx) => replyGroupLeague(ctx, "results"));
bot.hears(/^بازیکنان برتر لیگ محلی$/u, async (ctx) => replyGroupLeague(ctx, "players"));
bot.hears(/^جوایز لیگ محلی$/u, async (ctx) => replyGroupLeague(ctx, "rewards"));

bot.command("games", async (ctx) => replyActiveGroupChallenges(ctx));
bot.hears(/^بازی‌های گروه$/u, async (ctx) => replyActiveGroupChallenges(ctx));
bot.hears(/^چالش‌های گروه$/u, async (ctx) => replyActiveGroupChallenges(ctx));

type GroupShopData = {
  balance: number;
  groupTitle?: string;
  union?: { id: string; name: string; tag: string } | null;
  catalog: {
    item_key: string;
    scope: "group" | "union";
    category: string;
    title: string;
    description: string;
    price: number;
    item_type: "cosmetic" | "upgrade" | "player_pack";
    max_level: number;
    owned_level: number;
    owned_quantity: number;
  }[];
  cards?: { card_id: string; quantity: number; card?: { full_name: string; rarity: string; position_group: string } | null }[];
};

type GroupShopPurchase = {
  charged_amount?: number;
  balance?: number;
  inventory_level?: number;
  inventory_quantity?: number;
  awarded_card_name?: string | null;
  awarded_card_rarity?: string | null;
};

function groupShopPurchaseError(error?: string) {
  switch (error) {
    case "telegram_user_not_registered": return "ابتدا در ربات /start را بزن و حساب بازی‌ات را بساز.";
    case "telegram_group_not_linked": return "ابتدا گروه را به ربات یازده متصل کنید.";
    case "group_shop_insufficient_funds": return "موجودی سکه گروهی کافی نیست.";
    case "group_shop_max_level": return "این ارتقا به بالاترین سطح رسیده است.";
    case "group_shop_already_owned": return "این آیتم را قبلاً خریداری کرده‌ای.";
    case "group_shop_union_required": return "این آیتم فقط برای گروه‌های عضو اتحادیه فعال است.";
    case "group_shop_card_pool_empty": return "در حال حاضر کارتی از این رده موجود نیست.";
    case "group_shop_item_unavailable": return "این آیتم در فروشگاه فعال نیست.";
    case "special_pack_requires_premium_currency": return "بسته آیکونیک با ارز ویژه خریداری می‌شود، نه سکه گروهی.";
    default: return error ?? "خرید ناموفق بود.";
  }
}

async function requestGroupShopPurchase(chatId: number, telegramUserId: number, itemKey: string, idempotencyKey: string) {
  const response = await fetch(apiUrl!.replace(/\/$/, "") + "/internal/telegram-groups/shop/purchase", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret! },
    body: JSON.stringify({ telegramChatId: chatId, telegramUserId, itemKey, idempotencyKey }),
  });
  const body = await response.json().catch(() => ({})) as { purchase?: GroupShopPurchase; error?: string };
  return { response, body };
}

async function replyGroupShop(ctx: Context) {
  if (!ctx.chat || !ctx.from || (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup")) {
    await ctx.reply("🛒 فروشگاه باشگاه؛ برای خرید امکانات و تجهیزات باشگاه، مینی‌اپ را باز کن.", {
      reply_markup: await appEntryKeyboard(ctx.chat?.type ?? "private", "🏪 ورود به فروشگاه", "shop-heading"),
    });
    return;
  }
  if (!apiUrl || !botInternalSecret) { await ctx.reply("فروشگاه گروهی در دسترس نیست."); return; }
  try {
    const url = new URL(apiUrl.replace(/\/$/, "") + "/internal/telegram-groups/shop");
    url.searchParams.set("chatId", String(ctx.chat.id));
    url.searchParams.set("telegramUserId", String(ctx.from.id));
    const response = await fetch(url, { headers: { "X-Bot-Internal-Secret": botInternalSecret } });
    const body = await response.json().catch(() => ({})) as GroupShopData & { error?: string };
    if (!response.ok) throw new Error(groupShopPurchaseError(body.error));
    const keyboard = new InlineKeyboard();
    for (const item of body.catalog ?? []) {
      const icon = item.item_type === "player_pack" ? "🎴" : item.scope === "union" ? "🤝" : item.category === "upgrade" ? "⚙️" : "🏅";
      const level = item.item_type === "upgrade" ? " · سطح " + Number(item.owned_level ?? 0) + "/" + item.max_level : "";
      keyboard.text(icon + " " + item.title + " · " + Number(item.price).toLocaleString("fa-IR") + level, "group_shop_buy:" + item.item_key).row();
    }
    keyboard.url("📲 امکانات بیشتر در مینی‌اپ", await groupStartUrl(ctx.chat.id));
    const unionLine = body.union ? "\n🤝 اتحادیه: " + body.union.name + " (" + body.union.tag + ")" : "";
    const cardsLine = body.cards?.length
      ? "\n🎴 کارت‌های گروهی شما: " + body.cards.slice(0, 4).map((entry) => (entry.card?.full_name ?? entry.card_id) + " ×" + entry.quantity).join("، ")
      : "";
    const shopTitle = body.union ? "فروشگاه گروه و اتحادیه " + body.union.tag : "فروشگاه اختصاصی گروه";
    const message = "🛒 " + shopTitle + "\nگروه: " + (body.groupTitle ?? ctx.chat.title ?? "گروه") +
      "\nموجودی شما: " + Number(body.balance ?? 0).toLocaleString("fa-IR") + " سکه گروهی" + unionLine + cardsLine +
      "\n\nخریدهای این فروشگاه از سکه گروهی کم می‌شوند؛ سکه باشگاه در اینجا استفاده نمی‌شود.";
    await ctx.reply(message, { reply_markup: keyboard });
  } catch (error) {
    console.error("Group shop list failed", error);
    await ctx.reply(error instanceof Error ? error.message : "بارگذاری فروشگاه انجام نشد؛ کمی بعد دوباره تلاش کن.");
  }
}

bot.command("shop", async (ctx) => replyGroupShop(ctx));
bot.hears(/^فروشگاه$/u, async (ctx) => replyGroupShop(ctx));

bot.callbackQuery(/^group_shop_buy:([a-z0-9_]{2,60})$/, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  const itemKey = ctx.match[1];
  if (!chatId || !ctx.from || !apiUrl || !botInternalSecret || !itemKey) { await ctx.answerCallbackQuery({ text: "سرویس فروشگاه در دسترس نیست.", show_alert: true }); return; }
  await ctx.answerCallbackQuery({ text: "در حال ثبت خرید…" });
  try {
    const result = await requestGroupShopPurchase(chatId, ctx.from.id, itemKey, "tg-group-shop-" + ctx.callbackQuery.id);
    if (!result.response.ok) { await ctx.reply(groupShopPurchaseError(result.body.error)); return; }
    const purchase = result.body.purchase ?? {};
    const cardLine = purchase.awarded_card_name
      ? "\n🎴 کارت جدید: " + purchase.awarded_card_name + " · " + (purchase.awarded_card_rarity === "mythic" ? "افسانه‌ای" : "حماسی")
      : purchase.inventory_level ? "\nسطح جدید: " + purchase.inventory_level : "";
    await ctx.reply("✅ خرید از فروشگاه گروه انجام شد.\nهزینه: " + Number(purchase.charged_amount ?? 0).toLocaleString("fa-IR") +
      " سکه گروهی\nموجودی باقی‌مانده: " + Number(purchase.balance ?? 0).toLocaleString("fa-IR") + " سکه گروهی" + cardLine);
  } catch (error) {
    console.error("Group shop purchase failed", error);
    await ctx.reply("ارتباط با فروشگاه گروه برقرار نشد؛ دوباره تلاش کن.");
  }
});

bot.callbackQuery(/^group_shop_pack:(epic|legendary|iconic)$/, async (ctx) => {
  const chatId = ctx.callbackQuery.message?.chat.id;
  const packKey = ctx.match[1];
  if (!chatId || !ctx.from || !apiUrl || !botInternalSecret || !packKey) { await ctx.answerCallbackQuery({ text: "سرویس فروشگاه در دسترس نیست.", show_alert: true }); return; }
  if (packKey === "iconic") {
    await ctx.answerCallbackQuery({ text: "بسته آیکونیک با ارز ویژه خریداری می‌شود.", show_alert: true });
    return;
  }
  await ctx.answerCallbackQuery({ text: "در حال بازکردن بسته…" });
  try {
    const itemKey = packKey === "epic" ? "group_epic_player_pack" : "group_legendary_player_pack";
    const result = await requestGroupShopPurchase(chatId, ctx.from.id, itemKey, "tg-group-shop-" + ctx.callbackQuery.id);
    if (!result.response.ok) { await ctx.reply(groupShopPurchaseError(result.body.error)); return; }
    const purchase = result.body.purchase ?? {};
    await ctx.reply("🎉 بسته با موفقیت باز شد!\nبازیکن: " + (purchase.awarded_card_name ?? "بازیکن جدید") +
      "\nهزینه: " + Number(purchase.charged_amount ?? 0).toLocaleString("fa-IR") +
      " سکه گروهی\nموجودی: " + Number(purchase.balance ?? 0).toLocaleString("fa-IR") + " سکه گروهی");
  } catch (error) {
    console.error("Group player pack open failed", error);
    await ctx.reply("ارتباط با فروشگاه برقرار نشد؛ دوباره تلاش کن.");
  }
});

bot.command("market", async (ctx) => {
  await ctx.reply("برای خریدوفروش بازیکنان، بازار نقل‌وانتقالات یازده را باز کن.", {
    reply_markup: await appEntryKeyboard(ctx.chat.type, "بازار نقل‌وانتقالات", "market-heading"),
  });
});
for (const [command, label, section] of [
  ["squad", "ترکیب و بازیکنان", "squad-heading"],
  ["matches", "مسابقات باشگاه", "matches-heading"],
  ["academy", "آکادمی", "academy-heading"],
  ["staff", "کادر فنی", "staff-heading"],
  ["tactics", "تاکتیک مسابقه", "tactics-heading"],
] as const) {
  bot.command(command, async (ctx) => {
    await ctx.reply(`برای مشاهدهٔ ${label}، مینی‌اپ یازده را باز کن.`, {
      reply_markup: await appEntryKeyboard(ctx.chat.type, label, section),
    });
  });
}

async function getServiceStatus() {
  if (!apiUrl) return "ربات فعال است؛ آدرس API در تنظیمات ربات ثبت نشده است.";
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(5000) });
    const body = await response.json().catch(() => ({})) as { status?: string; database?: string };
    if (!response.ok || body.status !== "ok") {
      return body.database === "unreachable"
        ? "ربات فعال است؛ API پاسخ می‌دهد اما پایگاه داده در دسترس نیست."
        : "ربات فعال است، اما API یا پایگاه داده آماده نیست.";
    }
    return body.database === "ok"
      ? "ربات، API و اتصال پایگاه داده پاسخ سالم می‌دهند."
      : "ربات و API پاسخ سالم می‌دهند؛ وضعیت پایگاه داده تأیید نشده است.";
  } catch {
    return "ربات فعال است، اما ارتباط با API برقرار نشد یا بیش از ۵ ثانیه طول کشید.";
  }
}


const sectionTitles: Record<string, string> = {
  overview: "🏟 وضعیت باشگاه", squad: "👥 ترکیب بازیکنان", matches: "⚽ مسابقات",
  finance: "💰 امور مالی", missions: "🎯 مأموریت‌ها", academy: "🎓 آکادمی",
  staff: "🧑‍💼 کادر فنی", tactics: "🧠 تاکتیک",
};

function formatDate(value: unknown) {
  if (typeof value !== "string") return "زمان نامشخص";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "زمان نامشخص" : date.toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tehran" });
}

function sectionMessage(section: string, data: Record<string, any>) {
  const title = sectionTitles[section] ?? "باشگاه";
  if (section === "overview") {
    const club = data.club ?? {};
    return `${title}
نام: ${club.name ?? "—"}
سطح: ${club.level ?? "—"} | اعتبار: ${club.reputation ?? "—"}
موجودی: ${Number(data.balance ?? 0).toLocaleString("fa-IR")} سکه
بازیکنان: ${Number(data.playerCount ?? 0).toLocaleString("fa-IR")}
مسابقات ثبت‌شده: ${Number(data.matchCount ?? 0).toLocaleString("fa-IR")}`;
  }
  if (section === "squad") {
    const players = Array.isArray(data.players) ? data.players : [];
    return `${title} | آرایش: ${data.formation ?? "تنظیم نشده"}
${players.length ? players.map((p: any) => `• ${p.full_name} — ${p.position} | قدرت ${p.overall} | آمادگی ${p.fitness ?? "—"}`).join("\n") : "هنوز بازیکنی در ترکیب ثبت نشده است."}`;
  }
  if (section === "matches") {
    const league = data.league ?? {};
    const tier = league.tier?.name ?? "پایه";
    const queue = league.queue;
    const season = league.currentSeason;
    const table = Array.isArray(league.standings) ? league.standings : [];
    const matches = Array.isArray(league.matches) ? league.matches : [];
    const next = matches.filter((m: any) => m.status === "scheduled").sort((a: any,b: any) => String(a.kickoffAt).localeCompare(String(b.kickoffAt)))[0];
    const recentResults = matches.filter((m: any) => m.status === "completed").sort((a: any,b: any) => String(b.kickoffAt).localeCompare(String(a.kickoffAt))).slice(0,5);
    const scorers = Array.isArray(league.topScorers) ? league.topScorers.slice(0,5) : [];
    const best = Array.isArray(league.bestPlayers) ? league.bestPlayers.slice(0,5) : [];
    const lines = [
      title,
      "سطح باشگاه: " + tier,
      season ? (season.status === "running" ? "لیگ فعال: " : "آخرین لیگ تکمیل‌شده: ") + season.name + " · فصل " + season.seasonNo :
        queue?.status === "waiting" ? "وضعیت: صف انتظار · جایگاه " + queue.position + " · " + queue.waitingCount + "/۸ تیم" :
        "هنوز در لیگی ثبت‌نام نکرده‌اید.",
      season && table.length ? "🏆 جدول لیگ\n" + table.map((row: any,index: number) => (index+1) + ". " + row.clubName + " · " + row.points + " امتیاز · " + row.played + " بازی").join("\n") : "",
      next ? "⏰ بازی بعدی: " + next.homeClubName + " - " + next.awayClubName + "\n" + formatDate(next.kickoffAt) : "",
      recentResults.length ? "📋 نتایج اخیر:\n" + recentResults.map((m: any) => m.homeClubName + " " + m.homeScore + " - " + m.awayScore + " " + m.awayClubName).join("\n") : "",
      scorers.length ? "🥅 گلزنان برتر: " + scorers.map((p: any) => p.playerName + " (" + p.goals + ")").join("، ") : "",
      best.length ? "⭐ بهترین بازیکنان: " + best.map((p: any) => p.playerName + " · " + Number(p.averageRating).toFixed(1)).join("، ") : "",
      "زمان مسابقات روزانه: " + (league.settings?.kickoffTime ?? "۲۰:۰۰") + " به وقت ایران",
    ].filter(Boolean);
    return lines.join("\n\n");
  }
  if (section === "finance") {
    const recent = Array.isArray(data.transactions) ? data.transactions : [];
    return `${title}
موجودی فعلی: ${Number(data.balance ?? 0).toLocaleString("fa-IR")} سکه
تراکنش‌های اخیر:
${recent.length ? recent.map((t: any) => {
      const entries = Array.isArray(t.entries) ? t.entries : [];
      const amount = entries.reduce((sum: number, entry: any) => sum + Number(entry.amount ?? 0), 0);
      return `• ${t.reason ?? "تراکنش"}: ${amount.toLocaleString("fa-IR")} سکه`;
    }).join("\n") : "تراکنشی ثبت نشده است."}`;
  }
  if (section === "missions") {
    const missions = Array.isArray(data.missions) ? data.missions : [];
    return `${title}
${missions.length ? missions.map((m: any) => `• ${m.title}: ${m.progress}/${m.targetCount} | پاداش ${Number(m.reward ?? 0).toLocaleString("fa-IR")} سکه ${m.claimed ? "✓ دریافت‌شده" : ""}`).join("\n") : "مأموریتی برای نمایش وجود ندارد."}`;
  }
  if (section === "staff") {
    const staff = Array.isArray(data.staff) ? data.staff : [];
    return `${title}
${staff.length ? staff.map((p: any) => `• ${p.full_name} — ${p.staff_role} | مهارت ${p.skill ?? "—"} | دستمزد ${Number(p.weekly_wage ?? 0).toLocaleString("fa-IR")}`).join("\n") : "کادر فنی فعالی ثبت نشده است."}`;
  }
  if (section === "academy") {
    const prospects = Array.isArray(data.prospects) ? data.prospects : [];
    return `${title}
${prospects.length ? prospects.map((p: any) => `• ${p.full_name} — ${p.position} | استعداد ${p.potential} | ${p.status}`).join("\n") : "استعدادی در آکادمی ثبت نشده است."}`;
  }
  const t = data.tactics;
  return `${title}
آرایش: ${t?.formation ?? "—"}
ذهنیت: ${t?.mentality ?? "—"}
سرعت بازی: ${t?.tempo ?? "—"}
پرس: ${t?.pressing ?? "—"}
برای تغییر تنظیمات تاکتیکی، مینی‌اپ را باز کن.`;
}

bot.callbackQuery(/^club_section:(overview|squad|matches|finance|missions|academy|staff|tactics)$/, async (ctx) => {
  const section = ctx.match[1] ?? "overview";
  await ctx.answerCallbackQuery({ text: "در حال دریافت اطلاعات باشگاه…" });
  if (!ctx.from || !apiUrl || !botInternalSecret) {
    await ctx.reply("اتصال امن به سرویس باشگاه در دسترس نیست.");
    return;
  }
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-clubs/section`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramUserId: ctx.from.id, section }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await response.json().catch(() => ({})) as Record<string, any>;
    if (!response.ok) {
      const errors: Record<string, string> = {
        telegram_user_not_registered: "ابتدا با ساخت باشگاه یا ورود از مینی‌اپ، حساب یازده را فعال کن.",
        club_not_found: "هنوز باشگاهی نداری؛ از دکمهٔ «ساخت باشگاه» استفاده کن.",
        database_not_configured: "پایگاه داده در حال حاضر پیکربندی نشده است.",
      };
      await ctx.reply(errors[String(body.error ?? "")] ?? `دریافت اطلاعات ناموفق بود (کد ${response.status}).`, { reply_markup: mainMenu() });
      console.error("Telegram club section request failed", { section, status: response.status, error: body.error ?? "non_json_error" });
      return;
    }
    const keyboard = new InlineKeyboard()
      .text("↻ به‌روزرسانی", "club_section:" + section)
      .text("☰ منوی اصلی", "main_menu");
    if (section === "matches") {
      const league = body.league ?? {};
      if (!league.currentSeason && league.queue?.status !== "waiting") keyboard.row().text("📝 ثبت‌نام در لیگ", "league_join");
      keyboard.row().webApp("📲 نمایش کامل لیگ", appSectionUrl("matches-heading"));
    }
    await ctx.reply(sectionMessage(section, body), { reply_markup: keyboard });
  } catch (error) {
    console.error("Telegram club section request failed", { section, error });
    await ctx.reply("ارتباط با سرویس باشگاه برقرار نشد؛ کمی بعد دوباره تلاش کن.");
  }
});

bot.callbackQuery("league_join", async (ctx) => {
  await ctx.answerCallbackQuery({ text: "در حال ثبت‌نام باشگاه در لیگ…" });
  if (!ctx.from || !apiUrl || !botInternalSecret) {
    await ctx.reply("اتصال امن به سرویس لیگ در دسترس نیست.");
    return;
  }
  try {
    const response = await fetch(apiUrl.replace(/\/$/, "") + "/internal/telegram-clubs/league/join", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramUserId: ctx.from.id }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await response.json().catch(() => ({})) as { result?: { status?: string; tierName?: string; queuePosition?: number; waitingCount?: number }; error?: string };
    if (!response.ok) {
      const errors: Record<string,string> = {
        telegram_user_not_registered: "ابتدا حساب یازده و باشگاهت را ایجاد کن.",
        club_not_found: "ابتدا یک باشگاه بساز.",
        league_already_queued: "باشگاهت از قبل در صف لیگ قرار دارد.",
        league_club_already_in_season: "باشگاهت هم‌اکنون در یک فصل لیگ حضور دارد.",
      };
      await ctx.reply(errors[body.error ?? ""] ?? "ثبت‌نام در لیگ ناموفق بود؛ دوباره تلاش کن.");
      return;
    }
    const result = body.result ?? {};
    const message = result.status === "assigned"
      ? "🏆 ثبت‌نام کامل شد! لیگ " + (result.tierName ?? "") + " با ۸ تیم تشکیل شد. برنامه مسابقات در بخش لیگ قابل مشاهده است."
      : "⏳ باشگاه در صف لیگ " + (result.tierName ?? "") + " ثبت شد.\nجایگاه شما: " + (result.queuePosition ?? 1) + " از " + (result.waitingCount ?? 1) + "\nبا تکمیل ۸ تیم، لیگ به‌صورت خودکار آغاز می‌شود.";
    await ctx.reply(message, { reply_markup: new InlineKeyboard().text("⚽ مشاهده وضعیت لیگ", "club_section:matches").webApp("📲 مینی‌اپ", appSectionUrl("matches-heading")) });
  } catch (error) {
    console.error("Telegram pyramid league registration failed", error);
    await ctx.reply("ارتباط با سرویس لیگ برقرار نشد؛ کمی بعد دوباره تلاش کن.");
  }
});

bot.callbackQuery("main_menu", async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.reply("منوی اصلی یازده", { reply_markup: mainMenu() });
});

bot.command("status", async (ctx) => {
  await replyRich(ctx, `🩺 <b>وضعیت سرویس</b>
${await getServiceStatus()}`, `وضعیت سرویس
${await getServiceStatus()}`);
});


bot.command("help", async (ctx) => {
  await ctx.reply(
    `📖 <b>راهنمای یازده</b>
از دکمه‌های زیر برای ورود به بخش‌های بازی استفاده کن.

⚽ چالش‌ها و لیگ محلی مستقیماً داخل گروه ایجاد، ثبت‌نام و مدیریت می‌شوند؛ ورود به مینی‌اپ برای مشاهده جزئیات و ادامه بازی اختیاری است.
🏟️ وضعیت باشگاه، ترکیب، مسابقات، مالی، مأموریت‌ها، آکادمی، کادر فنی و تاکتیک را می‌توانی مستقیماً از منوی ربات ببینی. بازار نقل‌وانتقالات و عملیات گرافیکی در مینی‌اپ انجام می‌شود.`,
    { reply_markup: ctx.chat?.type === "private" ? mainMenu() : await appEntryKeyboard(ctx.chat?.type ?? "group", "باز کردن یازده") },
  );
});
const clubCreationDrafts = new Map<number, { name?: string }>();

async function showStartMenuOrRegistration(ctx: Context) {
  if (ctx.chat?.type !== "private" || !ctx.from) {
    await beginClubCreation(ctx);
    return;
  }
  if (!apiUrl || !botInternalSecret) {
    await ctx.reply("سرویس باشگاه در دسترس نیست. کمی بعد دوباره /start را بزن.");
    return;
  }
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-clubs/section`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramUserId: ctx.from.id, section: "overview" }),
      signal: AbortSignal.timeout(10_000),
    });
    const responseText = await response.text();
    const body = (() => {
      try {
        return JSON.parse(responseText) as { error?: string };
      } catch {
        return {};
      }
    })();
    if (response.ok) {
      await ctx.reply("به یازده خوش آمدی! از منوی زیر می‌توانی وارد باشگاهت شوی.", {
        reply_markup: mainMenu(),
      });
      return;
    }
    if (body.error === "club_not_found" || body.error === "telegram_user_not_registered") {
      await beginClubCreation(ctx);
      return;
    }
    console.error("Telegram start club check failed", {
      apiOrigin: new URL(apiUrl).origin,
      endpoint: "/internal/telegram-clubs/section",
      status: response.status,
      contentType: response.headers.get("content-type"),
      error: body.error ?? "non_json_error",
      responsePreview: responseText.slice(0, 300),
    });
    await ctx.reply("بررسی وضعیت باشگاه انجام نشد. کمی بعد دوباره /start را بزن.");
  } catch (error) {
    console.error("Telegram start club check failed", error);
    await ctx.reply("ارتباط با سرویس باشگاه برقرار نشد. کمی بعد دوباره /start را بزن.");
  }
}

async function beginClubCreation(ctx: Context) {
  if (ctx.chat?.type !== "private" || !ctx.from) {
    await ctx.reply("برای ساخت باشگاه، این گزینه را در گفت‌وگوی خصوصی ربات باز کن.");
    return;
  }
  clubCreationDrafts.set(ctx.from.id, {});
  await ctx.reply("🏟 ساخت باشگاه\n\nنام باشگاهت را بفرست (۲ تا ۶۰ نویسه).", {
    reply_markup: new InlineKeyboard().text("لغو", "club_create_cancel"),
  });
}

bot.callbackQuery("club_create_help", async (ctx) => {
  await ctx.answerCallbackQuery();
  await beginClubCreation(ctx);
});

bot.callbackQuery("club_create_cancel", async (ctx) => {
  if (ctx.from) clubCreationDrafts.delete(ctx.from.id);
  await ctx.answerCallbackQuery({ text: "فرایند ساخت باشگاه لغو شد." });
  await ctx.reply("ثبت‌نام متوقف شد. هر زمان آماده بودی /start را بزن تا ثبت باشگاه را ادامه بدهی.");
});

bot.on("message:text", async (ctx, next) => {
  if (ctx.chat.type !== "private" || !ctx.from) return next();
  const draft = clubCreationDrafts.get(ctx.from.id);
  if (!draft) return next();
  const value = ctx.message.text.trim();
  if (/^\/cancel$/i.test(value)) {
    clubCreationDrafts.delete(ctx.from.id);
    await ctx.reply("ساخت باشگاه لغو شد.", { reply_markup: mainMenu() });
    return;
  }
  if (!draft.name) {
    if (value.length < 2 || value.length > 60) {
      await ctx.reply("نام باید بین ۲ تا ۶۰ نویسه باشد. دوباره بفرست.");
      return;
    }
    draft.name = value;
    await ctx.reply("حالا شناسهٔ لاتین باشگاه را بفرست؛ فقط حروف انگلیسی، عدد و خط تیره (۳ تا ۴۰ نویسه).\nنمونه: tehran-stars", {
      reply_markup: new InlineKeyboard().text("لغو", "club_create_cancel"),
    });
    return;
  }
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/i.test(value)) {
    await ctx.reply("شناسه معتبر نیست. از ۳ تا ۴۰ نویسهٔ انگلیسی، عدد یا خط تیره استفاده کن و دوباره بفرست.");
    return;
  }
  if (!apiUrl || !botInternalSecret) {
    clubCreationDrafts.delete(ctx.from.id);
    await ctx.reply("سرویس ساخت باشگاه در حال حاضر پیکربندی نشده است.");
    return;
  }
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-clubs/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({ telegramUserId: ctx.from.id, firstName: ctx.from.first_name, lastName: ctx.from.last_name, username: ctx.from.username, name: draft.name, slug: value.toLowerCase() }),
    });
    const body = await response.json().catch(() => ({})) as { error?: string; clubId?: string };
    if (!response.ok) {
      console.error("Guided Telegram club creation API rejected request", {
        endpoint: "/internal/telegram-clubs/create",
        apiOrigin: new URL(apiUrl).origin,
        status: response.status,
        error: body.error ?? "non_json_error",
      });
      const messages: Record<string, string> = {
        club_conflict_or_already_owned: "این شناسه تکراری است یا قبلاً باشگاه ساخته‌ای.",
        club_name_or_slug_invalid: "نام یا شناسهٔ باشگاه معتبر نیست.",
        club_creation_not_configured: "سرویس ساخت باشگاه هنوز پیکربندی نشده است.",
      };
      await ctx.reply(messages[body.error ?? ""] ?? `ساخت باشگاه انجام نشد (کد ${response.status}). کمی بعد دوباره تلاش کن.`);
      return;
    }
    clubCreationDrafts.delete(ctx.from.id);
    await ctx.reply(`باشگاه «${draft.name}» ساخته شد!\nشناسه: ${body.clubId ?? value}\nاز منوی زیر ادامه بده.`, { reply_markup: mainMenu() });
  } catch (error) {
    console.error("Guided Telegram club creation failed", error);
    await ctx.reply("ارتباط با API برقرار نشد. اتصال سرویس را بررسی کن و دوباره تلاش کن.");
  }
});

bot.callbackQuery("help", async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.reply(
    "از منوی اصلی وارد باشگاه شو. حساب تلگرام و باشگاهت بین ربات و مینی‌اپ مشترک است.",
    { reply_markup: ctx.chat?.type === "private" ? mainMenu() : await appEntryKeyboard(ctx.chat?.type ?? "group", "باز کردن یازده") },
  );
});

bot.callbackQuery("status", async (ctx) => {
  await ctx.answerCallbackQuery({ text: "در حال بررسی سرویس…" });
  await replyRich(ctx, `🩺 <b>وضعیت سرویس</b>
${await getServiceStatus()}`, `وضعیت سرویس
${await getServiceStatus()}`);
});


bot.on("message:new_chat_members", async (ctx) => {
  const addedBot = ctx.message.new_chat_members.some((member) => member.id === bot.botInfo.id);
  if (addedBot) {
    if (apiUrl && botInternalSecret && (ctx.chat.type === "group" || ctx.chat.type === "supergroup")) {
      try {
        const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
          body: JSON.stringify({ telegramChatId: ctx.chat.id, title: ctx.chat.title ?? "گروه تلگرام" }),
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({})) as { error?: string };
          console.error("Automatic Telegram group registration failed", { chatId: ctx.chat.id, status: response.status, error: body.error });
        }
      } catch (error) {
        console.error("Automatic Telegram group registration request failed", error);
      }
    }
    await ctx.reply("⚽ ربات یازده به گروه اضافه شد و گروه در فهرست بازی‌ها ثبت شد. برای ساخت چالش از «چالش درفت» یا «چالش پنالتی» استفاده کنید؛ برای دیدن بازی‌های فعال «چالش» را بفرستید.", {
      reply_markup: new InlineKeyboard().url("باز کردن بازی‌های گروه", await groupStartUrl(ctx.chat.id)),
    });
  }
});

bot.command("group", async (ctx) => {
  if (!ctx.from) return;
  if (ctx.chat.type === "private") {
    await ctx.reply("این دستور را داخل گروه تلگرام اجرا کنید تا راهنمای اتصال گروه و رقابت گروهی را ببینید.");
    return;
  }
  const isAdmin = await ctx.getChatMember(ctx.from.id).then((member) =>
    member.status === "creator" || member.status === "administrator",
  ).catch(() => false);
  if (!isAdmin) {
    await ctx.reply("اتصال گروه به بازی باید توسط مالک یا مدیر گروه انجام شود.");
    return;
  }
  if (!apiUrl || !botInternalSecret) {
    await ctx.reply("اتصال گروه هنوز در تنظیمات سرویس فعال نشده است.");
    return;
  }
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/internal/telegram-groups/link`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bot-Internal-Secret": botInternalSecret },
      body: JSON.stringify({
        telegramUserId: ctx.from.id,
        telegramChatId: ctx.chat.id,
        title: ctx.chat.title ?? "گروه تلگرام",
      }),
    });
    const body = await response.json() as { error?: string; linked?: boolean };
    if (!response.ok) {
      const message = body.error === "telegram_group_already_linked"
        ? "این گروه قبلاً به حساب دیگری متصل شده است؛ برای جلوگیری از تغییر مالکیت، اتصال مجدد مجاز نیست."
        : body.error === "telegram_user_not_registered"
        ? "ابتدا در مینی‌اپ وارد بازی شو و باشگاهت را بساز، سپس اتصال گروه را دوباره انجام بده."
        : body.error === "club_required_before_group_link"
          ? "برای اتصال گروه، ابتدا باید باشگاهت را در مینی‌اپ ایجاد کنی."
          : "ثبت اتصال گروه انجام نشد؛ کمی بعد دوباره تلاش کن.";
      await ctx.reply(message);
      return;
    }
    await ctx.reply("گروه با موفقیت به یازده متصل شد. از این پس می‌توان چالش‌های گروهی را برای این گروه ثبت کرد.", {
      reply_markup: new InlineKeyboard().url("باز کردن بازی‌های گروه", await groupStartUrl(ctx.chat.id)),
    });
  } catch (error) {
    console.error("Telegram group linking failed", error);
    await ctx.reply("ارتباط با سرویس بازی برقرار نشد؛ کمی بعد دوباره تلاش کن.");
  }
});

bot.catch((error) => {
  console.error("Telegram bot update failed", error);
});

export { bot };
