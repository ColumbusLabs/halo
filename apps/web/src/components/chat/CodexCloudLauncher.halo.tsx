import type { ScopedProjectRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CloudIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { create } from "zustand";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { ComposerControl } from "./ComposerControl";

const Dialog = lazy(() => import("./CodexCloudDialog.halo"));

export interface CloudRequest {
  readonly id: number;
  readonly project: ScopedProjectRef | null;
  readonly newChat: boolean;
}

const useRequest = create<{ request: CloudRequest | null }>(() => ({ request: null }));
let nextRequestId = 0;

export function openCodexCloud(project: ScopedProjectRef | null = null, newChat = false) {
  useRequest.setState({ request: { id: ++nextRequestId, project, newChat } });
}

export function CodexCloudDialogHost() {
  const request = useRequest((state) => state.request);
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <Dialog
        key={request.id}
        request={request}
        onClose={() => useRequest.setState({ request: null })}
      />
    </Suspense>
  );
}

export function CodexCloudLauncher({ project }: { project: ScopedProjectRef }) {
  const gt = useGT();
  return (
    <div className="flex shrink-0">
      <ComposerControl
        size="xs"
        aria-label={gt`Codex Cloud`}
        title={gt`Codex Cloud`}
        onClick={() => openCodexCloud(project, true)}
      >
        <CloudIcon aria-hidden />
        <ComposerContextLabel>{gt`Cloud`}</ComposerContextLabel>
      </ComposerControl>
    </div>
  );
}
