interface Row {
  readonly id: string;
  readonly target?: string;
  readonly onPress?: () => void;
}

interface Section<R extends Row> {
  readonly title?: string;
  readonly rows: readonly R[];
}

export function haloPhoneSettingsSections<R extends Row, S extends Section<R>>(
  sections: readonly S[],
  searching: boolean,
  openUsage: () => void,
): S[] {
  const notifications = sections
    .flatMap((section) => section.rows)
    .filter((row) => row.id === "SettingsNotifications");
  const kept = sections.map((section, index) => {
    const rows = section.rows.flatMap((row): R[] => {
      if (row.id === "SettingsNavigation") return [];
      if (row.id === "SettingsNotifications") return [];
      if (row.id !== "SettingsUsage") return [row];
      if (!searching) return [];
      return [{ ...row, target: undefined, onPress: openUsage }];
    });
    return { ...section, rows: index === 0 ? [...rows, ...notifications] : rows };
  });
  return kept.filter((section) => section.rows.length > 0);
}
