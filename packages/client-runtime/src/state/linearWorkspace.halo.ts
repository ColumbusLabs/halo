interface WorkspacePage<T> {
  readonly nodes: readonly T[];
  readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
}

export async function collectLinearWorkspaceOptions<T extends { readonly name: string }>(
  first: WorkspacePage<T>,
  load: (after: string) => Promise<WorkspacePage<T>>,
  invalidCursor: () => unknown,
) {
  const items = [...first.nodes];
  let page = first;
  const seen = new Set<string>();
  while (page.pageInfo.hasNextPage) {
    const cursor = page.pageInfo.endCursor;
    if (!cursor || seen.has(cursor)) throw invalidCursor();
    seen.add(cursor);
    page = await load(cursor);
    items.push(...page.nodes);
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}
