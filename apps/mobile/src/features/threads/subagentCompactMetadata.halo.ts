/**
 * The Agents sheet's quieter metadata: model and effort, or the provider's name when no model
 * is known. The caller leaves out workspace details.
 */
export function haloCompactSubagentLabels(input: {
  readonly modelSlug: string | null;
  readonly modelLabel: string;
  readonly effort: string | null;
  readonly hasProvider: boolean;
}): { readonly labels: ReadonlyArray<string>; readonly showName: boolean } {
  if (input.modelSlug !== null) {
    return { labels: [input.modelLabel, ...(input.effort ? [input.effort] : [])], showName: false };
  }
  return input.hasProvider
    ? { labels: [], showName: true }
    : { labels: [input.modelLabel], showName: false };
}
