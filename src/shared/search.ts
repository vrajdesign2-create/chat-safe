// Search helpers shared by the database and the tests. Pure.

/** The words of a search box entry, lowercased. Empty when there is nothing to search for. */
export function searchWords(search: string | undefined): string[] {
  return (search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
}

/** True when every word appears in the haystack, case-insensitively. */
export function matchesWords(haystack: string, words: string[]): boolean {
  const h = haystack.toLowerCase();
  return words.every((w) => h.includes(w));
}
