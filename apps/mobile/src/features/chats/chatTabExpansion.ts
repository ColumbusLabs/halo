export interface ChatTabExpansionPreferences {
  readonly chatTabCollapsedSections?: readonly string[];
  readonly chatTabExpandedProjects?: readonly string[];
}

const MAX_REMEMBERED_KEYS = 200;

function sanitizeKeys(value: readonly unknown[]) {
  const keys = new Set(value.filter((key): key is string => typeof key === "string" && key !== ""));
  return [...keys].slice(-MAX_REMEMBERED_KEYS);
}

export function sanitizeChatTabExpansionPreferences(parsed: {
  readonly chatTabCollapsedSections?: unknown;
  readonly chatTabExpandedProjects?: unknown;
}): ChatTabExpansionPreferences {
  const { chatTabCollapsedSections: sections, chatTabExpandedProjects: projects } = parsed;
  return {
    ...(Array.isArray(sections) ? { chatTabCollapsedSections: sanitizeKeys(sections) } : {}),
    ...(Array.isArray(projects) ? { chatTabExpandedProjects: sanitizeKeys(projects) } : {}),
  };
}

export function toggleRememberedKey(list: readonly string[] | undefined, key: string) {
  const current = list ?? [];
  const next = current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key];
  return next.slice(-MAX_REMEMBERED_KEYS);
}
