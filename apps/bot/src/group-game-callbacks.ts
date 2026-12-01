const groupCardIdPattern = /^[a-z0-9_-]{1,32}$/i;

/** Card ids are text slugs in group_legend_cards, not UUIDs. */
export function encodeGroupCardId(cardId: string): string {
  if (!groupCardIdPattern.test(cardId)) throw new Error("group_card_id_invalid");
  return cardId;
}

export function decodeGroupCardId(token: string): string | null {
  return groupCardIdPattern.test(token) ? token : null;
}
