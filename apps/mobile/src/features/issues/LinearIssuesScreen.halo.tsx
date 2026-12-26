import { LegendList } from "@legendapp/list/react-native";
import { useStableCallback } from "../../lib/useStableCallback";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import {
  memo,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, Linking, Pressable, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { RelativeTime } from "../../components/RelativeTime";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useDebouncedValue } from "../../state/queries";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { notifyHaloLinearConnected } from "./haloLinearSync.halo";
import { connectLinear, disconnectLinear, restoreLinear } from "./linearStorage.halo";
import {
  initialFilters,
  type LinearChoice,
  type LinearClient,
  type LinearIssue,
  type LinearWorkspace,
} from "./linearApi.halo";
import { LinearMenu, useLinearError, usePriorities } from "./LinearControls.halo";
import { LinearIssueSheet } from "./LinearIssueSheet.halo";

const LINEAR_NAME = "Linear";
const LIST_FRESH_MS = 30_000;
const FULL_REFRESH_MS = 5 * 60_000;

function firstPageMatchesExisting(
  incoming: readonly LinearIssue[],
  existing: readonly LinearIssue[],
): boolean {
  if (incoming.length === 0 || existing.length < incoming.length) return false;
  for (let i = 0; i < incoming.length; i += 1) {
    const next = incoming[i]!;
    const prev = existing[i]!;
    if (
      next.id !== prev.id ||
      next.updatedAt !== prev.updatedAt ||
      next.state.id !== prev.state.id ||
      next.priority !== prev.priority
    ) {
      return false;
    }
  }
  return true;
}

const LinearIssueRow = memo(function LinearIssueRow({
  item,
  priorities,
  onPress,
}: {
  readonly item: LinearIssue;
  readonly priorities: readonly LinearChoice[];
  readonly onPress: (item: LinearIssue) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress(item)}
      className="mx-4 gap-1.5 border-b border-border-subtle py-3 active:opacity-60"
    >
      <View className="flex-row items-center gap-2">
        <View className="size-2 rounded-full" style={{ backgroundColor: item.state.color }} />
        <Text className="text-xs font-t3-medium text-foreground-muted">{item.identifier}</Text>
        <Text numberOfLines={1} className="flex-1 text-xs text-foreground-muted">
          {item.state.name}
        </Text>
        <Text className="text-xs text-foreground-muted">
          <RelativeTime timestamp={item.updatedAt} />
        </Text>
      </View>
      <Text numberOfLines={3} className="text-base font-t3-semibold text-foreground">
        {item.title}
      </Text>
      <Text numberOfLines={1} className="text-sm text-foreground-muted">
        {[
          item.project?.name ?? item.team.name,
          item.assignee?.name,
          item.priority ? priorities[item.priority]?.name : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
    </Pressable>
  );
});
export function LinearIssuesScreen() {
  const gt = useGT();
  const describe = useLinearError();
  const [api, setClient] = useState<LinearClient | null>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const keyReadFailed = useEffectEvent(() => setError(gt`Couldn’t read the key on this iPhone.`));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The iPhone Keychain becomes readable after the first unlock.
  useEffect(() => {
    let mounted = true;
    void restoreLinear().then(
      (saved) => {
        if (mounted) setClient(saved);
      },
      () => {
        if (mounted) {
          setClient(null);
          keyReadFailed();
        }
      },
    );
    return () => {
      mounted = false;
    };
  }, []);
  const connect = async () => {
    const trimmed = token.trim();
    if (busy || !trimmed) return;
    setBusy(true);
    setError("");
    try {
      const next = await connectLinear(trimmed);
      notifyHaloLinearConnected();
      setToken("");
      setClient(next);
    } catch (e) {
      setError(describe(e));
    }
    setBusy(false);
  };
  const disconnect = () =>
    Dialog.confirm({
      title: gt`Disconnect Linear?`,
      message: gt`Remove the saved API key from this iPhone. Your Linear issues won’t change.`,
      confirmText: gt`Disconnect`,
      destructive: true,
      onConfirm: () => {
        void disconnectLinear().then(
          () => {
            setError("");
            setClient(null);
          },
          () => Dialog.alert(gt`Couldn’t remove the key from this iPhone.`),
        );
      },
    });
  if (api === undefined) return <AppActivityIndicator colorClassName="accent-icon" />;
  if (api) return <LinearList api={api} onDisconnect={disconnect} />;
  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      className="flex-1 bg-screen"
      contentContainerClassName="gap-4 px-5 pt-6 pb-32"
    >
      <Text className="text-xl font-t3-bold text-foreground">{gt`Connect Linear`}</Text>
      <Text className="text-base text-foreground-muted">{gt`Use a personal API key with access to your teams. Halo stores it in Keychain and syncs it to your connected Mac so agents can access Linear issues.`}</Text>
      <TextInput
        value={token}
        onChangeText={setToken}
        autoCorrect={false}
        autoCapitalize="none"
        autoComplete="off"
        textContentType="none"
        secureTextEntry
        editable={!busy}
        accessibilityLabel={gt`Personal API key`}
        placeholder={gt`Personal API key`}
        placeholderTextColorClassName="accent-foreground-muted"
        className="min-h-12 rounded-xl bg-grouped-card px-4 text-base text-foreground"
      />
      {error ? <Text className="text-danger-foreground">{error}</Text> : null}
      <Button
        fullWidth
        tone="contrast"
        label={gt`Connect Linear`}
        disabled={!token.trim()}
        loading={busy}
        onPress={() => void connect()}
      />
      <Button
        fullWidth
        tone="text"
        label={gt`Get a Linear API key`}
        onPress={() => void Linking.openURL("https://linear.app/settings/account/security")}
      />
    </ScreenScrollView>
  );
}

function LinearList({ api, onDisconnect }: { api: LinearClient; onDisconnect: () => void }) {
  const gt = useGT();
  const describe = useLinearError();
  const priorities = usePriorities();
  const tab = useWorkspaceTabsSelector((state) => state.tabs.issues)!;
  const bottom = useWorkspaceTabControls()?.bottomClearance ?? 0;
  const active = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const focused = useIsFocused();
  const query = useDebouncedValue(tab.searchMode === "resting" ? "" : tab.query.trim(), 300);
  const [filters, setFilters] = useState(initialFilters);
  const [workspace, setWorkspace] = useState<LinearWorkspace | undefined>(() =>
    api.peekWorkspace?.(),
  );
  const [workspaceError, setWorkspaceError] = useState("");
  const workspaceLoading = useRef<object | null>(null);
  const [editing, setEditing] = useState<LinearIssue | "new" | null>(null);
  const [items, setItems] = useState<readonly LinearIssue[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<{
    key: string;
    busy: boolean;
    error: string;
  } | null>(null);
  const request = useRef(0);
  const activeRequest = useRef(false);
  const filterKey = JSON.stringify([filters, query]);
  const [loadedKey, setLoadedKey] = useState("");
  const loadedPages = useRef(1);
  const lastFetched = useRef<{
    key: string;
    at: number;
    fullAt: number;
    firstSize: number;
    firstCursor: string | null;
  } | null>(null);
  // Kept apart from the list's request, which is dropped when an issue opens or the tab blurs.
  const loadWorkspace = (force = false) => {
    if (workspaceLoading.current && !force) return;
    const token = {};
    workspaceLoading.current = token;
    setWorkspaceError("");
    void api.workspace(force ? { force: true } : undefined).then(
      (next) => {
        if (workspaceLoading.current !== token) return;
        workspaceLoading.current = null;
        setWorkspace(next);
      },
      (e) => {
        if (workspaceLoading.current !== token) return;
        workspaceLoading.current = null;
        setWorkspaceError(describe(e));
      },
    );
  };
  const fetchIssues = async (id: number, mode: "more" | "refresh" | "auto" | "filter") => {
    if (!workspace || mode === "refresh") loadWorkspace(mode === "refresh");
    const append = mode === "more" && lastFetched.current?.key === filterKey;
    const page = await api.list(filters, query, append ? cursor : null);
    if (id !== request.current) return;
    let last = page;
    let count = append ? loadedPages.current + 1 : 1;
    const pages = [page];
    const targetPages =
      loadedKey === filterKey ? loadedPages.current + (mode === "more" ? 1 : 0) : 1;
    const prev = lastFetched.current;
    if (
      mode === "auto" &&
      filters.sort === "updatedAt" &&
      targetPages > 1 &&
      prev?.key === filterKey &&
      Date.now() - prev.fullAt < FULL_REFRESH_MS &&
      page.pageInfo.hasNextPage &&
      page.pageInfo.endCursor &&
      page.pageInfo.endCursor === prev.firstCursor &&
      page.nodes.length === prev.firstSize &&
      firstPageMatchesExisting(page.nodes, items)
    ) {
      lastFetched.current = { ...prev, at: Date.now() };
      return;
    }
    while (count < targetPages && last.pageInfo.hasNextPage && last.pageInfo.endCursor) {
      last = await api.list(filters, query, last.pageInfo.endCursor);
      if (id !== request.current) return;
      pages.push(last);
      count++;
    }
    loadedPages.current = count;
    const merged = new Map((append ? items : []).map((item) => [item.id, item]));
    for (const slice of pages) for (const item of slice.nodes) merged.set(item.id, item);
    setItems([...merged.values()]);
    setLoadedKey(filterKey);
    setCursor(last.pageInfo.hasNextPage ? last.pageInfo.endCursor : null);
    if (!append) {
      const now = Date.now();
      lastFetched.current = {
        key: filterKey,
        at: now,
        fullAt: now,
        firstSize: page.nodes.length,
        firstCursor: page.pageInfo.endCursor,
      };
    }
  };
  const load = async (mode: "more" | "refresh" | "auto" | "filter") => {
    if (activeRequest.current && (mode === "more" || mode === "auto")) return;
    if (mode === "refresh") lastFetched.current = null;
    const id = ++request.current;
    activeRequest.current = true;
    setLoadState({ key: filterKey, busy: true, error: "" });
    let error = "";
    try {
      await fetchIssues(id, mode);
    } catch (e) {
      error = describe(e);
    }
    if (id === request.current) {
      setLoadState(error ? { key: filterKey, busy: false, error } : null);
      activeRequest.current = false;
    }
  };
  const reload = useEffectEvent((mode: "auto" | "filter") => {
    if (mode === "filter") {
      const prev = lastFetched.current;
      if (prev && prev.key === filterKey && Date.now() - prev.at < LIST_FRESH_MS) return;
    }
    void load(mode);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retained native tabs must stop polling offscreen and resync when the app returns.
  useEffect(() => {
    if (!active || !focused || editing) return;
    const start = requestAnimationFrame(() => {
      if (AppState.currentState === "active") reload("filter");
    });
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") reload("filter");
    });
    const interval = setInterval(() => {
      if (AppState.currentState === "active") reload("auto");
    }, 60000);
    return () => {
      cancelAnimationFrame(start);
      subscription.remove();
      clearInterval(interval);
      request.current++;
      activeRequest.current = false;
      setLoadState(null);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Every server filter or search change invalidates the in-flight page.
  }, [active, focused, editing, filterKey]);
  const busy = loadState?.key === filterKey && loadState.busy;
  const error = loadState?.key === filterKey ? loadState.error : "";
  const visible = loadedKey === filterKey ? items : [];
  const all = gt`All`;
  const openLabel = gt`Open`;
  const archivedLabel = gt`Archived`;
  const noProjectLabel = gt`No project`;
  const unassignedLabel = gt`Unassigned`;
  const recentlyUpdatedLabel = gt`Recently updated`;
  const recentlyCreatedLabel = gt`Recently created`;
  const team = filters.team;
  const filtersLoading = !workspace && !workspaceError;

  const projectChoices = useMemo(
    () => [
      { id: "none", name: noProjectLabel },
      ...(workspace?.projects ?? []).filter(
        (p) => !team || p.teams.nodes.some((t) => t.id === team),
      ),
    ],
    [workspace?.projects, team, noProjectLabel],
  );
  const statusChoices = useMemo(
    () => [
      { id: "open", name: openLabel },
      { id: "archived", name: archivedLabel },
      ...(workspace?.states ?? [])
        .filter((s) => !team || s.team.id === team)
        .map((s) => ({
          ...s,
          name: team ? s.name : [s.team.name, s.name].join(" · "),
        })),
    ],
    [workspace?.states, team, openLabel, archivedLabel],
  );
  const assigneeChoices = useMemo(
    () => [{ id: "none", name: unassignedLabel }, ...(workspace?.users ?? [])],
    [workspace?.users, unassignedLabel],
  );
  const labelChoices = useMemo(
    () => (workspace?.labels ?? []).filter((l) => !team || !l.team || l.team.id === team),
    [workspace?.labels, team],
  );
  const sortChoices = useMemo(
    () => [
      { id: "updatedAt", name: recentlyUpdatedLabel },
      { id: "createdAt", name: recentlyCreatedLabel },
    ],
    [recentlyUpdatedLabel, recentlyCreatedLabel],
  );

  const handlePressItem = useStableCallback((item: LinearIssue) => {
    setEditing(item);
    if (!workspace) loadWorkspace();
  });
  const renderItem = useCallback(
    ({ item }: { readonly item: LinearIssue }) => (
      <LinearIssueRow item={item} priorities={priorities} onPress={handlePressItem} />
    ),
    [priorities, handlePressItem],
  );
  return (
    <View className="flex-1 bg-screen">
      <LegendList
        renderScrollComponent={NativeScrollView}
        estimatedItemSize={92}
        extraData={priorities}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: bottom + 24 }}
        data={visible}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl
            refreshing={busy && visible.length > 0}
            onRefresh={() => void load("refresh")}
          />
        }
        ListHeaderComponent={
          <>
            <View className="flex-row items-center px-4 py-2 gap-2">
              <Pressable
                onPress={onDisconnect}
                accessibilityRole="button"
                accessibilityLabel={gt`Disconnect Linear`}
                className="flex-1 flex-row items-center gap-2 min-h-11"
              >
                <Text numberOfLines={1} className="shrink font-t3-semibold text-foreground">
                  {workspace?.organization.name ?? LINEAR_NAME}
                </Text>
                <SymbolView
                  name="ellipsis.circle"
                  size={16}
                  tintColorClassName="accent-icon-muted"
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Refresh issues`}
                onPress={() => void load("refresh")}
                disabled={busy}
                className="size-11 items-center justify-center"
              >
                {busy ? (
                  <AppActivityIndicator colorClassName="accent-icon" />
                ) : (
                  <SymbolView name="arrow.clockwise" size={19} tintColorClassName="accent-icon" />
                )}
              </Pressable>
              <Button
                size="compact"
                label={gt`New issue`}
                tone="contrast"
                disabled={!workspace?.teams.length}
                onPress={() => setEditing("new")}
              />
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-2 px-4 pb-3"
            >
              <Chip
                label={gt`Mine`}
                disabled={!workspace}
                selected={Boolean(workspace) && filters.assignee === workspace?.viewer.id}
                onPress={() => {
                  if (!workspace) return;
                  setFilters({
                    ...filters,
                    assignee: filters.assignee === workspace.viewer.id ? "" : workspace.viewer.id,
                  });
                }}
              />
              <LinearMenu
                title={gt`Project`}
                value={filters.project}
                loading={filtersLoading}
                choices={projectChoices}
                empty={all}
                onChange={(project) => setFilters({ ...filters, project })}
              />
              <LinearMenu
                title={gt`Status`}
                value={filters.status}
                loading={filtersLoading}
                choices={statusChoices}
                empty={all}
                onChange={(status) => setFilters({ ...filters, status })}
              />
              <LinearMenu
                title={gt`Team`}
                value={team}
                loading={filtersLoading}
                choices={workspace?.teams ?? []}
                empty={all}
                onChange={(team) =>
                  setFilters({ ...filters, team, project: "", status: "open", label: "" })
                }
              />
              <LinearMenu
                title={gt`Assignee`}
                value={filters.assignee}
                loading={filtersLoading}
                choices={assigneeChoices}
                empty={all}
                onChange={(assignee) => setFilters({ ...filters, assignee })}
              />
              <LinearMenu
                title={gt`Priority`}
                value={filters.priority}
                choices={priorities}
                empty={all}
                onChange={(priority) => setFilters({ ...filters, priority })}
              />
              <LinearMenu
                title={gt`Label`}
                value={filters.label}
                loading={filtersLoading}
                choices={labelChoices}
                empty={all}
                onChange={(label) => setFilters({ ...filters, label })}
              />
              <LinearMenu
                title={gt`Sort`}
                value={filters.sort}
                choices={sortChoices}
                onChange={(sort) => setFilters({ ...filters, sort })}
              />
              <Chip label={gt`Reset filters`} onPress={() => setFilters(initialFilters)} />
            </ScrollView>
            {error || workspaceError ? (
              <Text className="mx-4 py-3 text-danger-foreground">{error || workspaceError}</Text>
            ) : null}
          </>
        }
        renderItem={renderItem}
        ListEmptyComponent={
          !busy && !error ? (
            <Text className="py-12 text-center text-foreground-muted">{gt`No matching issues`}</Text>
          ) : null
        }
        ListFooterComponent={
          cursor && loadedKey === filterKey ? (
            <Button
              fullWidth
              tone="text"
              label={gt`Load more`}
              disabled={busy}
              onPress={() => void load("more")}
            />
          ) : null
        }
      />
      {editing ? (
        <LinearIssueSheet
          api={api}
          workspace={workspace}
          workspaceError={workspaceError}
          filters={filters}
          issue={editing}
          onMutated={() => {
            lastFetched.current = null;
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </View>
  );
}
