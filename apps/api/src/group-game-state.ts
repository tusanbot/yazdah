type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Return safe, unused draft pools even when old/incomplete games have null or missing arrays. */
export function safeGroupDraftPools(state: JsonObject): Record<string, JsonObject[]> {
  const used = new Set(
    (Array.isArray(state.used) ? state.used : []).filter((id): id is string => typeof id === "string"),
  );
  const pools = isJsonObject(state.pools)
    ? state.pools
    : {
        goalkeeper: state.goalkeeper,
        defender: state.defender,
        midfielder: state.midfielder,
        attacker: state.attacker,
      };
  const result: Record<string, JsonObject[]> = {};
  for (const key of ["goalkeeper", "defender", "midfielder", "attacker"]) {
    const cards = pools[key];
    result[key] = Array.isArray(cards)
      ? cards.filter((card): card is JsonObject => isJsonObject(card) && typeof card.id === "string" && !used.has(card.id))
      : [];
  }
  return result;
}
