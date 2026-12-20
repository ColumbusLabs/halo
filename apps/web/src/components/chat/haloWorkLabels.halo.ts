import { fileDisplayName } from "@t3tools/shared/path";

/**
 * Halo shows file basenames rather than full or workspace-relative paths on tool rows,
 * matching mobile's compact feed presentation.
 */
export function haloWorkFileLabel(filePath: string): string {
  const trimmed = filePath.trim();
  if (trimmed.length === 0) return trimmed;
  return fileDisplayName(trimmed);
}
