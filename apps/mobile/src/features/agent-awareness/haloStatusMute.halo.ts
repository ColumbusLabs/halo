import * as Crypto from "expo-crypto";

const endpoint = "https://halo-push.zspringhorn.workers.dev/v1/status-mute";
const confirmed = new Map<string, boolean>();
const pending = new Map<string, Promise<void>>();

// Serialize rapid Off/On changes for one phone and Mac without waiting on other Macs.
export function syncHaloStatusMute(environmentId: string, token: string, enabled: boolean) {
  const key = JSON.stringify(["halo-status-preference", environmentId, token.toLowerCase()]);
  const previous = pending.get(key);
  if (!previous && confirmed.get(key) === enabled) return;
  const next = (previous ?? Promise.resolve())
    .then(async () => {
      if (confirmed.get(key) === enabled) return;
      confirmed.delete(key);
      const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, key, {
        encoding: Crypto.CryptoEncoding.BASE64,
      });
      const proof = digest.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await fetch(endpoint, {
          method: enabled ? "DELETE" : "PUT",
          headers: { Authorization: `Bearer ${proof}` },
          signal: controller.signal,
        });
        if (response.ok) confirmed.set(key, enabled);
      } finally {
        clearTimeout(timeout);
      }
    })
    .catch(() => {
      // Failed writes remain unconfirmed for the next network or foreground sync.
    })
    .finally(() => {
      if (pending.get(key) === next) pending.delete(key);
    });
  pending.set(key, next);
  return next;
}
