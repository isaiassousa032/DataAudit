export interface SearchableCommandItem {
  id: string;
  title: string;
  subtitle?: string;
  keywords?: string[];
  section: string;
}

export function normalizeSearchText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function scoreCommandMatch(item: SearchableCommandItem, rawQuery: string): number {
  const query = normalizeSearchText(rawQuery);
  if (!query) return 1;

  const title = normalizeSearchText(item.title);
  const subtitle = normalizeSearchText(item.subtitle ?? '');
  const keywords = normalizeSearchText((item.keywords ?? []).join(' '));
  const section = normalizeSearchText(item.section);
  const combined = `${title} ${subtitle} ${keywords} ${section}`;

  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 1;

  for (const token of tokens) {
    if (!combined.includes(token)) {
      return 0;
    }
  }

  let score = 10;
  if (title === query) score += 100;
  else if (title.startsWith(query)) score += 60;
  else if (title.includes(query)) score += 35;

  for (const token of tokens) {
    if (title.startsWith(token)) score += 15;
    else if (title.includes(token)) score += 8;
    else if (keywords.includes(token)) score += 5;
    else if (subtitle.includes(token)) score += 3;
  }

  return score;
}

export function filterAndRankCommands<T extends SearchableCommandItem>(
  items: T[],
  rawQuery: string
): T[] {
  const query = normalizeSearchText(rawQuery);
  if (!query) return items;

  return items
    .map((item, idx) => ({ item, idx, score: scoreCommandMatch(item, query) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((entry) => entry.item);
}
