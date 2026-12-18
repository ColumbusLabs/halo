const ISSUE_SEARCH_SYNONYMS = new Set([
  "linear",
  "jira",
  "issues",
  "ticket",
  "tickets",
  "tracker",
  "trackers",
]);

/**
 * Expands Halo issue-tracker search terms so queries like "linear", "jira", or "issues"
 * match the full set of issue tools without duplicating upstream descriptions or terms.
 */
export function expandHaloToolSearchTerms(terms: ReadonlyArray<string>): ReadonlyArray<string> {
  const expanded: string[] = [];
  const seen = new Set<string>();
  const add = (term: string) => {
    if (!seen.has(term)) {
      seen.add(term);
      expanded.push(term);
    }
  };
  for (const term of terms) {
    add(term);
  }
  if (terms.some((term) => ISSUE_SEARCH_SYNONYMS.has(term))) {
    add("issue");
  }
  return expanded;
}
