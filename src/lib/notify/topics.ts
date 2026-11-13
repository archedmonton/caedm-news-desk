/**
 * News topics people choose for their brief and alerts, and the Overview's Latest news tabs. A story can belong to
 * several topics (a Catholic school board in Edmonton is both a partner and Edmonton news). Topics come only from
 * the story's category and geography and its source's type, so the same story always lands in the same places.
 * Stories from non-Catholic sources (government, media) are "other"; choosing every topic means all monitored news.
 */
export const NEWS_TOPICS = ["local", "partners", "canada", "vatican", "world", "other"] as const;
export type NewsTopic = (typeof NEWS_TOPICS)[number];
export const CATHOLIC_TOPICS: readonly NewsTopic[] = ["local", "partners", "canada", "vatican", "world"];

export const TOPIC_LABELS: Record<NewsTopic, string> = {
  local: "Edmonton & Alberta Catholic news",
  partners: "Archdiocesan partner organizations",
  canada: "Canadian Catholic news",
  vatican: "Vatican & Pope",
  world: "Catholic world",
  other: "Other monitored news",
};

/** Shorter names for tabs and summaries. */
export const TOPIC_SHORT: Record<NewsTopic, string> = {
  local: "Edmonton & Alberta",
  partners: "Partners",
  canada: "Canada",
  vatican: "Vatican & Pope",
  world: "Catholic world",
  other: "Other news",
};

export const TOPIC_HINTS: Record<NewsTopic, string> = {
  local: "The Archdiocese, and Catholic news from Edmonton and Alberta.",
  partners: "Catholic school boards, Covenant Health and other partners.",
  canada: "The Canadian bishops and national Catholic news.",
  vatican: "The Holy Father and the Holy See.",
  world: "The Church beyond Canada, including Vatican News coverage.",
  other: "Government of Alberta and other non-Catholic sources.",
};

/** Source types whose stories are Catholic news. */
export const CATHOLIC_ORG_TYPES = ["archdiocese", "catholic_partner", "catholic_national", "vatican"];
const CATHOLIC_CATEGORIES = ["archdiocese", "canadian_catholic", "vatican"];

export function storyTopics(s: { category: string; geoRelevance: string; orgType: string }): NewsTopic[] {
  const catholic = CATHOLIC_ORG_TYPES.includes(s.orgType) || CATHOLIC_CATEGORIES.includes(s.category);
  if (!catholic) return ["other"];
  const out = new Set<NewsTopic>();
  if (s.orgType === "archdiocese" || s.category === "archdiocese" || s.geoRelevance === "edmonton" || s.geoRelevance === "alberta") out.add("local");
  if (s.orgType === "catholic_partner") out.add("partners");
  if (s.orgType === "catholic_national" || s.category === "canadian_catholic" || s.geoRelevance === "canada") out.add("canada");
  if (s.orgType === "vatican" || s.category === "vatican") out.add("vatican");
  if (s.orgType === "vatican" || (s.geoRelevance === "international" && s.category !== "vatican")) out.add("world");
  return NEWS_TOPICS.filter((t) => out.has(t));
}

export const matchesTopics = (topics: readonly NewsTopic[], chosen: readonly string[]) => topics.some((t) => chosen.includes(t));

/** Keeps known values, in display order. */
export function cleanTopics(values: readonly unknown[]): NewsTopic[] {
  return NEWS_TOPICS.filter((t) => values.includes(t));
}

/** "All monitored news", "All Catholic news", or the chosen topics' short names. */
export function topicsSummary(chosen: readonly string[]) {
  const picked = cleanTopics(chosen);
  if (picked.length === NEWS_TOPICS.length) return "All monitored news";
  if (picked.length === CATHOLIC_TOPICS.length && !picked.includes("other")) return "All Catholic news";
  return picked.map((t) => TOPIC_SHORT[t]).join(", ") || "Nothing selected";
}
