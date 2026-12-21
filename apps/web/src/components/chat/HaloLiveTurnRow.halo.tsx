import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { toolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import { truncate } from "@t3tools/shared/String";
import { msg, useGT, useMessages } from "gt-react";
import { EllipsisIcon, XIcon } from "lucide-react";
import { use, type ReactNode } from "react";

import type { MessageResolver } from "~/i18n/messages";
import type { TextDirection } from "~/textDirection";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useHaloRevealActive } from "./haloRevealActivity.halo";
import {
  HaloLiveAccentColorContext,
  HaloLiveActivityBox,
  HaloWorkingDots,
} from "./HaloWorkingDots.halo";
import { failedToolIconClassName } from "./TimelineToolActivityIcon";
import { TimelineRowCtx, type TimelineWorkEntry } from "./timelineRowContext";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import { WorkLogRow } from "./WorkLog";

const LIVE_INTENT_MAX_LENGTH = 120;

function compactIntent(value: string): string | undefined {
  const text = value.replace(/\s+/gu, " ").replace(/:$/u, "").trim();
  return text ? truncate(text, LIVE_INTENT_MAX_LENGTH) : undefined;
}

/**
 * The agent's own words for what it is doing: the headline or first sentence of its newest
 * thought or progress note. Text still streaming counts once its first sentence is complete.
 * Matches mobile's `intentHeadline`.
 */
export function haloIntentHeadline(text: string, complete: boolean): string | undefined {
  const trimmed = text.slice(0, 1000).trimStart();
  const newline = trimmed.indexOf("\n");
  const line = newline === -1 ? trimmed : trimmed.slice(0, newline);
  const lineComplete = complete || newline !== -1;
  const bold = /^\s*(?:#+\s*)?\*\*(.+?)\*\*\s*:?\s*$/u.exec(line);
  if (bold) return compactIntent(bold[1]!);
  const plain = line
    .replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/u, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/(\*\*|__|`)/gu, "");
  const sentence = /^(.+?[.!?…])(?=\s|$)/u.exec(plain)?.[1];
  if (sentence !== undefined) return compactIntent(sentence);
  return lineComplete ? compactIntent(plain) : undefined;
}

function simpleToolCommand(entry: TimelineWorkEntry): string | null {
  const command = entry.command;
  if (!command) return null;
  const text = commandDisplayText(command).trim();
  return /[;&|<>\n\r\x60$]/u.test(text) ? null : text;
}

function shellReadPath(command: string): string | null {
  const match =
    /^(?:cat|(?:head|tail)(?:\s+-n\s+\d+)?|sed\s+-n\s+['"]\d+(?:,\d+)?p['"])\s+(?:--\s+)?(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_./@+,:=-]+))$/u.exec(
      command,
    );
  const path = match?.[1] ?? match?.[2] ?? match?.[3];
  return path === undefined || path.startsWith("-") ? null : path;
}

function explorationAction(entry: TimelineWorkEntry): "read" | "search" | "list" | null {
  const item = entry.projectedItem?.item;
  const action = toolGroupAction(entry);
  if (action === "read") return "read";
  if (action === "code-search" || action === "file-search") {
    return item?.type === "dynamic_tool" &&
      /^(?:ls|list_directory|list_files)$/iu.test(item.toolName ?? "")
      ? "list"
      : "search";
  }
  const command = simpleToolCommand(entry);
  if (command === null) return null;
  if (shellReadPath(command) !== null) return "read";
  if (/^(?:ls|rg\s+--files)(?:\s|$)/u.test(command)) return "list";
  if (/^(?:rg|grep)(?:\s|$)/u.test(command)) return "search";
  if (
    /^find(?:\s|$)/u.test(command) &&
    !/(?:^|\s)-(?:delete|exec|execdir|ok|okdir|fls|fprint|fprint0|fprintf)(?:\s|$)/u.test(command)
  ) {
    return "search";
  }
  return null;
}

/**
 * Plain-language distillation for common tool work so the live turn row stays scannable
 * without dumping raw paths or program names. Matches mobile's `friendlyToolPhrase`.
 */
export function haloFriendlyToolPhrase(
  entry: TimelineWorkEntry,
  presentTense: boolean,
  resolve: MessageResolver,
): string | null {
  if (entry.itemType === "reasoning") return null;
  const action = toolGroupAction(entry);
  if (action === "command") {
    const command = simpleToolCommand(entry);
    if (
      command !== null &&
      /^(?:(?:vp|cargo|go|npm|pnpm|yarn|bun|swift)\s+test|(?:vitest|pytest|jest))(?:\s|$)/u.test(
        command,
      ) &&
      !/(?:^|\s)(?:-h|--help|-v|--version|--dry-run|--list|--listTests|--collect-only)(?:\s|$)/u.test(
        command,
      )
    ) {
      return resolve(presentTense ? msg("Running tests") : msg("Ran tests"));
    }
  }
  const exploration = explorationAction(entry);
  if (exploration === "read" || action === "read") {
    return resolve(presentTense ? msg("Reading files") : msg("Read files"));
  }
  if (exploration !== null || action === "code-search" || action === "file-search") {
    return resolve(presentTense ? msg("Searching the code") : msg("Searched the code"));
  }
  if (action === "search") {
    return resolve(presentTense ? msg("Searching the web") : msg("Searched the web"));
  }
  if (action === "edit") {
    return resolve(presentTense ? msg("Editing files") : msg("Edited files"));
  }
  if (action === "command") {
    return resolve(presentTense ? msg("Running a command") : msg("Ran a command"));
  }
  if (action === "browser") {
    return resolve(presentTense ? msg("Using the browser") : msg("Used the browser"));
  }
  return null;
}

function HaloLiveElapsedTimer({ startedAt }: { readonly startedAt: string }) {
  const m = useMessages();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  return (
    <span
      ref={tickTextContent(
        () => formatWorkingTimerNow(startedAt, activeThreadEnvironmentId, m),
        true,
      )}
      className="shrink-0 text-xs text-muted-foreground/80 tabular-nums"
    />
  );
}

/** Unified live working row with 4-dot morphing indicator, tinted label (no shimmer), timer, and quiet streaming mode. */
export function HaloLiveTurnRow({
  label,
  dir,
  iconNode,
  failed = false,
  active = false,
  workingSince,
  quiet,
  allowQuiet = true,
  hidden = false,
}: {
  readonly label: ReactNode;
  /** The direction of a label the agent wrote. */
  readonly dir?: TextDirection | undefined;
  readonly iconNode?: ReactNode;
  readonly failed?: boolean;
  readonly active?: boolean;
  readonly workingSince?: string | null | undefined;
  readonly quiet?: boolean | undefined;
  readonly allowQuiet?: boolean;
  readonly hidden?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const accentColor = use(HaloLiveAccentColorContext);
  const replyRevealing = useHaloRevealActive(ctx.routeThreadKey);

  if (hidden) return null;

  const animated = active && !failed;
  const isQuiet = animated && allowQuiet && (quiet ?? replyRevealing);

  const labelStyle =
    animated && accentColor
      ? { color: `color-mix(in srgb, ${accentColor} 68%, var(--foreground))` }
      : undefined;

  return (
    <HaloLiveActivityBox
      animated={animated}
      ref={animated ? observeVisibleAnimation : undefined}
      className="relative min-h-6 w-fit max-w-full min-w-0 overflow-hidden rounded-md text-sm leading-relaxed"
    >
      <WorkLogRow
        icon={
          <span
            className={cn(
              "flex size-4 items-center justify-center",
              failed ? failedToolIconClassName : "text-icon-muted",
            )}
            role={failed ? "img" : undefined}
            aria-label={failed ? gt`Tool call failed` : undefined}
          >
            {iconNode ? (
              <span className="flex opacity-85">{iconNode}</span>
            ) : animated ? (
              <HaloWorkingDots className="size-4" />
            ) : failed ? (
              <XIcon aria-hidden className={cn("size-3.5 shrink-0", failedToolIconClassName)} />
            ) : (
              <EllipsisIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
            )}
          </span>
        }
        label={
          isQuiet ? (
            <span className="sr-only">{label}</span>
          ) : (
            <span
              className={cn(
                "block truncate",
                animated && !accentColor && "text-foreground/85",
                failed && "text-destructive-foreground",
              )}
              style={labelStyle}
              dir={dir}
            >
              {label}
            </span>
          )
        }
        trailing={
          !isQuiet && animated && workingSince ? (
            <HaloLiveElapsedTimer startedAt={workingSince} />
          ) : null
        }
      />
    </HaloLiveActivityBox>
  );
}
