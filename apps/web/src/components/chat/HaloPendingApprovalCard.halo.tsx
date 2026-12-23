import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  isGenericCommandApprovalDetail,
  PROJECT_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type {
  ProviderApprovalDecision,
  ProviderApprovalOption,
  ProviderRequestKind,
} from "@t3tools/contracts/providerPolicy";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import {
  BanIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  EyeIcon,
  PencilIcon,
  ServerIcon,
  ShieldAlertIcon,
  TerminalIcon,
  TriangleAlertIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { memo, use, useState } from "react";

import { cn } from "~/lib/utils";
import { type PendingApproval } from "../../session-logic";
import { useEnvironmentScope } from "../../state/session";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { ApprovalText } from "./ApprovalText";
import { HaloCopyTextButton } from "./HaloCopyActions.halo";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";
import { TimelineRowCtx } from "./timelineRowContext";

const APPROVAL_KIND_META: Record<
  ProviderRequestKind,
  {
    readonly label: string | Msg;
    /** Names the card for screen readers, where it differs from the visible label. */
    readonly groupLabel?: string | Msg;
    readonly detailLabel: string | Msg;
    readonly icon: LucideIcon;
  }
> = {
  command: {
    label: msg("Command approval"),
    detailLabel: msg({ context: "noun, shell command awaiting approval" })`Command`,
    icon: TerminalIcon,
  },
  "file-change": {
    label: msg("File change approval"),
    detailLabel: msg("File change"),
    icon: PencilIcon,
  },
  "file-read": {
    label: msg("File read approval"),
    detailLabel: msg("File to read"),
    icon: EyeIcon,
  },
  "mcp-elicitation": {
    label: msg("Server request"),
    groupLabel: msg("App access approval"),
    detailLabel: msg("App access request"),
    icon: ServerIcon,
  },
  permission: {
    label: msg("Permission request"),
    groupLabel: msg("App permission approval"),
    detailLabel: msg("Permission request"),
    icon: ShieldAlertIcon,
  },
};

function approvalOptionMeta(decision: ProviderApprovalDecision): {
  readonly variant: "default" | "outline" | "destructive-outline";
  readonly icon: LucideIcon | null;
} {
  switch (decision) {
    case "accept":
      return { variant: "default", icon: CheckCircle2Icon };
    case "acceptForSession":
    case "acceptAlways":
      return { variant: "outline", icon: ZapIcon };
    case "decline":
      return { variant: "destructive-outline", icon: BanIcon };
    case "cancel":
      return { variant: "outline", icon: null };
  }
}

/** Halo approval card: kind icon, collapsible pill, command copy button, inline warning, and direct decision buttons. */
export const HaloPendingApprovalCard = memo(function HaloPendingApprovalCard({
  approval,
}: {
  readonly approval: PendingApproval;
}) {
  const { respondingRequestIds, canOperateThread, onRespondToApproval, activeThreadEnvironmentId } =
    use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const canRememberApproval = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthSettingsWriteScope,
  );

  const [collapsed, setCollapsed] = useState(false);
  const [selectedDecision, setSelectedDecision] = useState<ProviderApprovalDecision | null>(null);

  const meta = APPROVAL_KIND_META[approval.requestKind];
  const KindIcon = meta.icon;
  const { pushHooks } = approval;
  const rawDetail = !pushHooks ? approval.detail : undefined;
  const showCommandBox =
    approval.requestKind === "command" && !isGenericCommandApprovalDetail(rawDetail);
  const title = pushHooks ? m(PUSH_HOOKS_APPROVAL_QUESTION) : (approval.appName ?? m(meta.label));

  const options: ReadonlyArray<ProviderApprovalOption> = approval.options ?? [
    { decision: "accept", label: gt`Allow once` },
    { decision: "acceptForSession", label: gt`Allow session` },
    {
      decision: "decline",
      label: gt({ context: "verb, rejects the approval request" })`Decline`,
    },
  ];
  const visibleOptions = options.filter(
    (option) => option.scope !== "project" || canRememberApproval,
  );
  const warning = visibleOptions.find((option) => option.warning)?.warning;
  const canRespond = approval.responseCapability === "live";
  const isResponding = respondingRequestIds.includes(approval.requestId);
  const disabled = !canRespond || isResponding || !canOperateThread || !onRespondToApproval;

  if (collapsed) {
    const collapsedPreview = rawDetail?.trim().replace(/\s+/gu, " ");
    return (
      <button
        type="button"
        aria-expanded={false}
        aria-label={gt`Expand approval request: ${{ title }}`}
        data-v2-item-type="approval_request"
        onClick={() => setCollapsed(false)}
        className="my-1.5 flex w-full min-w-0 cursor-pointer items-center justify-between gap-2.5 rounded-xl border border-border/70 bg-card px-3 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/60 bg-muted/40">
            <KindIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                approval.requestKind === "permission"
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
              )}
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-foreground">{title}</div>
            {showCommandBox && collapsedPreview ? (
              <div className="truncate font-mono text-2xs text-muted-foreground">
                $ {collapsedPreview}
              </div>
            ) : null}
          </div>
        </div>
        <ChevronUpIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label={m(pushHooks ? PUSH_HOOKS_APPROVAL_LABEL : (meta.groupLabel ?? meta.label))}
      data-v2-item-type="approval_request"
      className="my-1.5 flex min-w-0 flex-col gap-2.5 rounded-xl border border-border/70 bg-card p-3.5 text-xs"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40">
            <KindIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0",
                approval.requestKind === "permission"
                  ? "text-warning-foreground"
                  : "text-foreground/85",
              )}
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
              {pushHooks ? m(PUSH_HOOKS_APPROVAL_LABEL) : <T>Approval needed</T>}
            </div>
            <div className="min-w-0 text-sm font-semibold leading-snug text-foreground wrap-anywhere">
              {title}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {approval.fullAccessOverride ? (
            <Popover>
              <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
                {m(FULL_ACCESS_OVERRIDE_QUESTION)}
              </PopoverTrigger>
              <PopoverPopup
                aria-label={m(FULL_ACCESS_OVERRIDE_QUESTION)}
                tooltipStyle
                side="top"
                className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
              >
                {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
              </PopoverPopup>
            </Popover>
          ) : null}
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            aria-expanded={true}
            aria-label={gt`Collapse approval request`}
            onClick={() => setCollapsed(true)}
          >
            <ChevronDownIcon aria-hidden className="size-3.5" />
          </Button>
        </div>
      </div>

      {pushHooks ? (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/80 bg-background px-3 py-2">
          <PushHooksApprovalDetails pushHooks={pushHooks} />
        </div>
      ) : rawDetail ? (
        showCommandBox ? (
          <div className="flex min-w-0 items-start gap-2 rounded-lg border border-border/80 bg-code px-3 py-2">
            <span
              aria-hidden
              className="mt-0.5 shrink-0 font-mono text-xs leading-5 text-muted-foreground select-none"
            >
              $
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <ApprovalText text={rawDetail} label={m(meta.detailLabel)} />
            </div>
            <HaloCopyTextButton text={rawDetail} label={gt`Copy command`} />
          </div>
        ) : approval.requestKind === "command" ? (
          <p className="text-xs leading-relaxed text-muted-foreground select-text wrap-anywhere">
            {rawDetail}
          </p>
        ) : (
          <div className="flex min-w-0 items-start gap-2 rounded-lg border border-border/80 bg-background px-3 py-2">
            <div className="min-w-0 flex-1 space-y-1">
              <ApprovalText
                text={rawDetail}
                label={m(meta.detailLabel)}
                className="font-sans text-muted-foreground"
              />
            </div>
            <HaloCopyTextButton text={rawDetail} label={gt`Copy`} />
          </div>
        )
      ) : null}

      {approval.reason ? (
        <p className="text-xs leading-relaxed text-muted-foreground select-text wrap-anywhere">
          {approval.reason}
        </p>
      ) : null}

      {warning ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning-surface px-2.5 py-2 text-warning-foreground"
        >
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <p className="min-w-0 flex-1 text-xs leading-relaxed wrap-anywhere">{warning}</p>
        </div>
      ) : null}

      {canRespond ? (
        onRespondToApproval ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5">
            {visibleOptions.map((option) => {
              const label = option.scope === "project" ? m(PROJECT_APPROVAL_LABEL) : option.label;
              const optionMeta = approvalOptionMeta(option.decision);
              const OptionIcon = optionMeta.icon;
              const optionLoading = isResponding && selectedDecision === option.decision;
              return (
                <Button
                  key={option.decision}
                  type="button"
                  size="sm-multiline"
                  variant={optionMeta.variant}
                  disabled={disabled}
                  aria-description={option.warning}
                  aria-busy={optionLoading}
                  onClick={() => {
                    if (disabled) return;
                    setSelectedDecision(option.decision);
                    void onRespondToApproval(approval.requestId, option.decision);
                  }}
                >
                  {optionLoading ? (
                    <Spinner size="xs" />
                  ) : OptionIcon ? (
                    <OptionIcon aria-hidden className="size-3.5 shrink-0" />
                  ) : null}
                  <span>{label}</span>
                </Button>
              );
            })}
          </div>
        ) : null
      ) : (
        <p className="text-warning-foreground">
          <T>Provider process is gone. Interrupt or restart the run to respond.</T>
        </p>
      )}

      {!canOperateThread && canRespond ? (
        <p className="text-2xs text-muted-foreground">
          <T>This connection cannot respond to approvals.</T>
        </p>
      ) : null}
    </div>
  );
});
