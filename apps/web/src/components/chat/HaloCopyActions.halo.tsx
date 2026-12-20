import { useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { memo, useRef, type KeyboardEvent, type MouseEvent } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const stopPropagation = (event: MouseEvent | KeyboardEvent) => {
  event.stopPropagation();
};

export const HaloCopyTextButton = memo(function HaloCopyTextButton({
  text,
  label: labelProp,
  size = "icon-micro",
  className,
}: {
  readonly text: string;
  readonly label?: string;
  readonly size?: "icon-micro" | "icon-xs" | "xs";
  readonly className?: string;
}) {
  const m = useMessages();
  const gt = useGT();
  const idleLabel = labelProp ?? gt`Copy`;
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error: Error) => showAnchoredCopyErrorToast(ref, error, m),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
  });
  const label = isCopied ? gt`Copied` : idleLabel;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          ref={ref}
          type="button"
          size={size}
          variant="ghost-muted"
          aria-label={label}
          className={cn("shrink-0", className)}
          onClick={(event) => {
            event.stopPropagation();
            copyToClipboard(text);
          }}
          onKeyDown={stopPropagation}
        />
      }
      label={<p>{label}</p>}
    >
      {isCopied ? (
        <CheckIcon className="size-3 text-primary" aria-hidden />
      ) : (
        <CopyIcon className="size-3" aria-hidden />
      )}
    </SharedTooltipTrigger>
  );
});

/** Subtle copy bar shown below `send_to_user` agent messages. */
export const HaloSentMessageCopyBar = memo(function HaloSentMessageCopyBar({
  text,
}: {
  readonly text: string;
}) {
  const gt = useGT();
  if (!text.trim()) return null;
  return (
    <div className="mt-1 flex items-center opacity-0 transition-opacity duration-150 group-hover/sent-message:opacity-100 group-focus-within/sent-message:opacity-100 pointer-coarse:opacity-100">
      <HaloCopyTextButton text={text} label={gt`Copy message`} size="xs" />
    </div>
  );
});

/** Subtle copy button for failed timeline error rows. */
export const HaloErrorCopyButton = memo(function HaloErrorCopyButton({
  text,
}: {
  readonly text: string;
}) {
  const gt = useGT();
  if (!text.trim()) return null;
  return (
    <span className="inline-flex opacity-70 transition-opacity hover:opacity-100">
      <HaloCopyTextButton text={text} label={gt`Copy error`} />
    </span>
  );
});

/** Subtle copy button for expanded tool outputs and shell commands. */
export const HaloToolOutputCopyButton = memo(function HaloToolOutputCopyButton({
  text,
  label,
  className,
}: {
  readonly text: string | null | undefined;
  readonly label?: string;
  readonly className?: string;
}) {
  const gt = useGT();
  if (!text || !text.trim()) return null;
  return (
    <span className={cn("inline-flex opacity-65 transition-opacity hover:opacity-100", className)}>
      <HaloCopyTextButton text={text} label={label ?? gt`Copy output`} />
    </span>
  );
});
