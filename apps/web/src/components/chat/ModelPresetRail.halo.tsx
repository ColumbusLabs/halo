import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { sanitizeHaloModelPresets } from "@t3tools/contracts/haloModelPresets.halo";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { BoxIcon, ChevronRightIcon, SlidersHorizontalIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type RefObject, useId, useRef, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { cn } from "~/lib/utils";
import { AntigravityIcon, ClaudeAI, OpenAI } from "../Icons";
import { Button } from "../ui/button";
import { Popover, PopoverPopup } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useComposerMenuProps } from "./composerEventScope";
import {
  currentHaloPresetStop,
  describeModelPresetOptions,
  haloModelAccentColor,
  type HaloPresetModel,
  haloPresetModels,
  type HaloPresetStop,
  haloPresetStops,
  modelBrand,
  modelSupportsPresetRuntime,
  suggestedModelPresets,
} from "./modelPresets.halo";
import type { ModelEsque } from "./providerIconUtils";

// Match the thumb diameter so the first and last stops sit flush with the track.
const THUMB = 28;
const DRAG_THRESHOLD = 4;

function GeminiMark({ className }: { className?: string }) {
  const gradient = useId();
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      {/* oxlint-disable shadcn/no-raw-colors -- Google's Gemini gradient */}
      <defs>
        <linearGradient id={gradient} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#1C7DFF" />
          <stop offset="0.5" stopColor="#1C69FF" />
          <stop offset="1" stopColor="#B07CFF" />
        </linearGradient>
      </defs>
      {/* oxlint-enable shadcn/no-raw-colors */}
      <path
        d="M12 0C12.6 6.3 17.7 11.4 24 12C17.7 12.6 12.6 17.7 12 24C11.4 17.7 6.3 12.6 0 12C6.3 11.4 11.4 6.3 12 0Z"
        fill={`url(#${gradient})`}
      />
    </svg>
  );
}

/** The mark of the company behind a model, as on the phone. */
export function HaloModelBrandIcon(props: {
  readonly model: string;
  readonly driverKind: ProviderDriverKind | undefined;
  readonly className?: string;
}) {
  const className = cn("size-4 shrink-0", props.className);
  const brand = modelBrand(props.model, props.driverKind);
  if (brand === "google") return <GeminiMark className={className} />;
  if (brand === "anthropic")
    return <ClaudeAI className={cn(className, "text-[#d97757]")} aria-hidden />;
  if (brand === "openai") return <OpenAI className={className} aria-hidden />;
  if (props.driverKind === "antigravity")
    return <AntigravityIcon className={className} aria-hidden />;
  return <BoxIcon className={className} aria-hidden />;
}

export interface HaloPresetRailLabel {
  readonly label: string;
  readonly effort: string;
  readonly model: string;
  readonly driverKind: ProviderDriverKind | undefined;
  readonly providerAccentColor?: string | undefined;
}

function ModelPresetRail(props: {
  readonly stops: ReadonlyArray<HaloPresetStop>;
  readonly currentPresetId: string | undefined;
  /** Names the composer's model while no stop is previewed. */
  readonly active: HaloPresetRailLabel;
  readonly onApply: (selection: ModelSelection) => void;
  readonly onClose: () => void;
  readonly onAllModels: () => void;
  readonly onEditPresets: () => void;
  readonly initialFocusRef?: RefObject<HTMLButtonElement | null>;
}) {
  const gt = useGT();
  const { stops } = props;
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [dragFraction, setDragFraction] = useState<number | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    moved: boolean;
    rect: DOMRect;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const currentIndex = stops.findIndex((stop) => stop.id === props.currentPresetId);
  const previewIndex =
    previewId === null ? currentIndex : stops.findIndex((stop) => stop.id === previewId);
  const preview = stops[previewIndex];
  const focusIndex = Math.max(0, previewIndex);
  const shown: HaloPresetRailLabel = preview
    ? {
        label: preview.label,
        effort: preview.effort,
        model: preview.selection.model,
        driverKind: preview.driverKind,
        providerAccentColor: preview.providerAccentColor,
      }
    : props.active;
  const accent = haloModelAccentColor(shown.model, shown.driverKind, shown.providerAccentColor);
  const unavailable = gt`Unavailable`;

  const fractionForClientX = (clientX: number, rect: DOMRect) => {
    const travel = rect.width - THUMB;
    if (stops.length < 2 || travel <= 0) return stops.length === 1 ? 0.5 : 0;
    return Math.max(0, Math.min(1, (clientX - rect.left - THUMB / 2) / travel));
  };

  const stopIndexForFraction = (value: number) => {
    if (stops.length < 2) return 0;
    return Math.round(value * (stops.length - 1));
  };

  const cancelDrag = (pointerId: number) => {
    if (dragRef.current?.pointerId !== pointerId) return;
    dragRef.current = null;
    setDragFraction(null);
    setPreviewId(null);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      return;
    }
    if (
      event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "Enter" ||
      event.key === " "
    ) {
      suppressClickRef.current = false;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === "ArrowRight" ? 1 : -1;
    const next =
      stops[previewIndex < 0 ? 0 : Math.max(0, Math.min(stops.length - 1, previewIndex + step))];
    if (!next) return;
    setPreviewId(next.id);
    buttons.current.get(next.id)?.focus();
  };

  const color = accent ?? "var(--color-update-foreground)";
  const span = `(100% - ${THUMB}px)`;
  const fraction = (index: number) => (stops.length === 1 ? 0.5 : index / (stops.length - 1));
  const centerOf = (index: number) => `calc(${THUMB / 2}px + ${span} * ${fraction(index)})`;
  const activeFraction = dragFraction ?? fraction(focusIndex);
  const dragging = dragFraction !== null;
  const showThumb = dragging || previewIndex >= 0;
  const status = preview?.available === false ? unavailable : shown.effort;

  return (
    <div
      className="flex w-[min(15.75rem,calc(100vw-4rem))] flex-col gap-2.5 pb-0.5"
      data-model-preset-rail
      onKeyDown={onKeyDown}
    >
      <div className="relative flex h-7 items-center justify-center">
        <SharedTooltipTrigger
          label={[shown.label, status].filter(Boolean).join(" ")}
          render={
            <button
              type="button"
              data-model-preset-header
              aria-label={gt`All models`}
              onClick={props.onAllModels}
              className="flex h-full max-w-[calc(100%-3.5rem)] min-w-0 cursor-pointer items-center rounded-lg px-1.5 outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span
                className="flex min-w-0 items-center gap-1 whitespace-nowrap text-sm"
                aria-live="polite"
              >
                <HaloModelBrandIcon
                  model={shown.model}
                  driverKind={shown.driverKind}
                  className="me-0.5 size-3.5"
                />
                <span className="min-w-0 truncate font-medium text-foreground">{shown.label}</span>
                {status ? (
                  <span className="max-w-[45%] truncate text-muted-foreground">{status}</span>
                ) : null}
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              </span>
            </button>
          }
        />
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              className="absolute end-0 top-1/2 -translate-y-1/2"
              aria-label={gt`Edit presets`}
              onClick={props.onEditPresets}
            >
              <SlidersHorizontalIcon />
            </Button>
          }
          label={gt`Edit presets`}
        />
      </div>
      {stops.length > 0 ? (
        <div
          role="radiogroup"
          aria-label={gt`Model presets`}
          dir="ltr"
          className="relative h-7 w-full touch-none select-none before:absolute before:inset-x-0 before:inset-y-0.5 before:rounded-full before:bg-foreground/10 before:ring-1 before:ring-inset before:ring-foreground/5"
          onPointerDown={(event) => {
            if (event.button !== 0 || stops.length === 0) return;
            suppressClickRef.current = false;
            const rect = event.currentTarget.getBoundingClientRect();
            const value = fractionForClientX(event.clientX, rect);
            const stop = stops[stopIndexForFraction(value)];
            dragRef.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              moved: false,
              rect,
            };
            try {
              event.currentTarget.setPointerCapture?.(event.pointerId);
            } catch {
              // Synthetic pointer events without an active hardware pointer cannot be captured.
            }
            if (stop) setPreviewId(stop.id);
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            if (!drag.moved && Math.abs(event.clientX - drag.startX) >= DRAG_THRESHOLD) {
              drag.moved = true;
            }
            if (drag.moved) {
              const value = fractionForClientX(event.clientX, drag.rect);
              setDragFraction(value);
              setPreviewId(stops[stopIndexForFraction(value)]?.id ?? null);
            }
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            dragRef.current = null;
            setDragFraction(null);
            if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
            suppressClickRef.current = true;
            const stop = stops[stopIndexForFraction(fractionForClientX(event.clientX, drag.rect))];
            if (stop?.available) props.onApply(stop.selection);
          }}
          onPointerCancel={(event) => cancelDrag(event.pointerId)}
          onLostPointerCapture={(event) => cancelDrag(event.pointerId)}
          onClickCapture={(event) => {
            if (!suppressClickRef.current) return;
            suppressClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <span
            aria-hidden
            className={cn(
              "absolute inset-y-0.5 left-0 rounded-l-full transition-[width,background-color] duration-200 ease-out motion-reduce:transition-none",
              dragging && "transition-none",
              !showThumb && "opacity-0",
            )}
            style={{
              width: `calc(${THUMB / 2}px + ${span} * ${activeFraction})`,
              backgroundColor: color,
            }}
          />
          {stops.map((stop, index) => {
            const detail = stop.available ? stop.effort : unavailable;
            const label = detail ? `${stop.label}, ${detail}` : stop.label;
            return (
              <button
                key={stop.id}
                type="button"
                role="radio"
                aria-checked={stop.id === props.currentPresetId}
                aria-disabled={!stop.available}
                aria-label={label}
                tabIndex={index === focusIndex ? 0 : -1}
                ref={(button) => {
                  if (!button) return;
                  buttons.current.set(stop.id, button);
                  if (
                    props.initialFocusRef &&
                    index === Math.max(0, currentIndex) &&
                    previewId === null
                  ) {
                    props.initialFocusRef.current = button;
                  }
                  return () => {
                    buttons.current.delete(stop.id);
                  };
                }}
                className={cn(
                  "absolute top-0 flex size-7 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  !stop.available && "cursor-not-allowed",
                )}
                style={{ left: centerOf(index) }}
                onClick={() => {
                  if (stop.available) props.onApply(stop.selection);
                }}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1 rounded-full bg-foreground/60",
                    stop.available ? "opacity-60" : "opacity-22",
                  )}
                />
              </button>
            );
          })}
          <span
            aria-hidden
            data-model-preset-thumb
            className={cn(
              "pointer-events-none absolute top-0 size-7 -translate-x-1/2 rounded-full bg-white shadow-sm ring-1 ring-black/10 transition-[left] duration-200 ease-out motion-reduce:transition-none",
              dragging && "transition-none",
              !showThumb && "opacity-0",
            )}
            style={{ left: `calc(${THUMB / 2}px + ${span} * ${activeFraction})` }}
          />
        </div>
      ) : null}
    </div>
  );
}

/** What the composer hands its model chip so a click opens the preset rail. */
export interface HaloPresetRailInput {
  readonly current: ModelSelection;
  readonly reportedSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly onApply: (selection: ModelSelection) => void;
}

/** The composer's rail input. Several models at once have no single preset, so they get none. */
export function haloPresetRailInput(input: {
  readonly multipleModelSelections: ReadonlyArray<unknown> | null;
  readonly current: ModelSelection;
  readonly reportedSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly onProviderModelSelect: (
    instanceId: ProviderInstanceId,
    model: string,
    options: { readonly presetOptions: ReadonlyArray<ProviderOptionSelection> },
  ) => void;
}): HaloPresetRailInput | undefined {
  if (input.multipleModelSelections !== null) return undefined;
  return {
    current: input.current,
    reportedSelection: input.reportedSelection,
    runtimeMode: input.runtimeMode,
    onApply: (selection) =>
      input.onProviderModelSelect(selection.instanceId, selection.model, {
        presetOptions: selection.options ?? [],
      }),
  };
}

interface HaloPresetPickerState {
  readonly environmentId: EnvironmentId | null;
  readonly disabled?: boolean | undefined;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly lockedProvider: ProviderDriverKind | null;
  readonly lockedContinuationGroupKey?: string | null | undefined;
  readonly getModelDisabledReason?:
    | ((instanceId: ProviderInstanceId, model: string) => string | null)
    | undefined;
}

function HaloPresetRailPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly picker: HaloPresetPickerState;
  readonly rail: HaloPresetRailInput;
  readonly onClose: () => void;
  readonly onAllModels: () => void;
  readonly initialFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const navigate = useNavigate();
  const resolve = useMessages();
  const { picker, rail } = props;
  const saved = sanitizeHaloModelPresets(
    useEnvironmentSettings(props.environmentId).haloModelPresets,
  );
  const models = haloPresetModels(picker.instanceEntries, picker.modelOptionsByInstance);
  const presets =
    saved.length > 0
      ? saved
      : suggestedModelPresets(
          rail.current,
          models.filter((model) => modelSupportsPresetRuntime(model, rail.runtimeMode)),
        );
  const canSelect = (model: HaloPresetModel) => {
    if (picker.getModelDisabledReason?.(model.instanceId, model.model)) return false;
    if (picker.lockedProvider === null) return true;
    if (model.driverKind !== picker.lockedProvider) return false;
    return (
      !picker.lockedContinuationGroupKey ||
      picker.instanceEntries.find((entry) => entry.instanceId === model.instanceId)
        ?.continuationGroupKey === picker.lockedContinuationGroupKey
    );
  };
  const stops = haloPresetStops({
    presets,
    models,
    runtimeMode: rail.runtimeMode,
    resolve,
    canSelect,
  });
  const activeModel = models.find(
    (model) => model.instanceId === rail.current.instanceId && model.model === rail.current.model,
  );
  return (
    <ModelPresetRail
      stops={stops}
      currentPresetId={currentHaloPresetStop(stops, models, rail.current, rail.reportedSelection)}
      active={{
        label: activeModel?.name ?? rail.current.model,
        effort: activeModel
          ? describeModelPresetOptions(activeModel, rail.current, rail.reportedSelection, resolve)
          : "",
        model: rail.current.model,
        driverKind: activeModel?.driverKind,
        providerAccentColor: activeModel?.providerAccentColor,
      }}
      initialFocusRef={props.initialFocusRef}
      onApply={(selection) => {
        rail.onApply(selection);
        props.onClose();
      }}
      onClose={props.onClose}
      onAllModels={props.onAllModels}
      onEditPresets={() => {
        props.onClose();
        void navigate({
          to: "/settings/providers",
          search: { environmentId: props.environmentId, instanceId: undefined },
          hash: "model-presets",
        });
      }}
    />
  );
}

/**
 * Puts the preset rail in front of the model picker: a click on the composer's model chip opens
 * the rail, whose header reaches the full picker. Keybindings still open the
 * picker itself, as does the chip while the environment is disconnected.
 */
export function useHaloPresetRail(input: {
  readonly rail: HaloPresetRailInput | undefined;
  readonly picker: HaloPresetPickerState;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly fullPickerOpen: boolean;
  readonly openFullPicker: () => void;
}): {
  /** True when the rail took this open request, so the picker must stay closed. */
  readonly intercept: (
    open: boolean,
    details: { readonly reason: string; readonly event?: Event | undefined },
  ) => boolean;
  /** True when this press opens the rail on release, so the picker must not open on it. */
  readonly takesPress: (event: { readonly altKey: boolean }) => boolean;
  readonly popover: ReactNode;
} {
  const { rail, picker, triggerRef } = input;
  // The connected set changes only on connects and drops, unlike the environment's whole state.
  const connectedIds = useConnectedEnvironmentIds();
  const available =
    rail !== undefined &&
    picker.environmentId !== null &&
    picker.disabled !== true &&
    connectedIds.includes(picker.environmentId);
  const [open, setOpen] = useState(false);
  const [openingFullPicker, setOpeningFullPicker] = useState(false);
  const initialFocusRef = useRef<HTMLButtonElement | null>(null);
  const menuProps = useComposerMenuProps();
  if (open && (!available || input.fullPickerOpen)) setOpen(false);

  const intercept = (
    next: boolean,
    details: { readonly reason: string; readonly event?: Event | undefined },
  ) => {
    if (!available || !next || details.reason !== "trigger-press") return false;
    // Option/Alt-click on the model chip bypasses the preset rail to open the full picker directly.
    if (details.event && "altKey" in details.event && details.event.altKey === true) return false;
    const trigger = triggerRef.current;
    // composer.effort and composer.mode press the trigger to reach the picker's own columns.
    if (trigger?.dataset.openToEffort || trigger?.dataset.openToPermissions) return false;
    setOpeningFullPicker(false);
    setOpen((value) => !value);
    return true;
  };

  const popover = available ? (
    <Popover
      open={open && !input.fullPickerOpen}
      onOpenChange={(next, details) => {
        const event = details.event;
        const target =
          event instanceof FocusEvent ? (event.relatedTarget ?? event.target) : event.target;
        // The chip toggles the rail itself; closing here first would reopen it on the click.
        if (!next && target instanceof Node && triggerRef.current?.contains(target)) return;
        setOpen(next);
      }}
    >
      <PopoverPopup
        {...menuProps}
        // The picker takes focus itself, so the closing rail must not pull it to the composer.
        {...(openingFullPicker || input.fullPickerOpen ? { finalFocus: false } : {})}
        anchor={triggerRef}
        side="top"
        align="center"
        padding="compact"
        data-halo-preset-popup=""
        initialFocus={initialFocusRef}
      >
        <HaloPresetRailPanel
          environmentId={picker.environmentId!}
          picker={picker}
          rail={rail}
          initialFocusRef={initialFocusRef}
          onClose={() => setOpen(false)}
          onAllModels={() => {
            setOpeningFullPicker(true);
            setOpen(false);
            input.openFullPicker();
          }}
        />
      </PopoverPopup>
    </Popover>
  ) : null;

  return { intercept, takesPress: (event) => available && !event.altKey, popover };
}
