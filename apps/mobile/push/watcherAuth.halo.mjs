import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import { DpopProof } from "@t3tools/client-runtime/relay";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthOrchestrationReadScope,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts/auth";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import { WatcherError } from "./watcher-core.mjs";

function signer(privateKey) {
  const key = {
    publicJwk: NodeCrypto.createPublicKey(privateKey).export({ format: "jwk" }),
    sign: (data) =>
      Effect.sync(() =>
        NodeCrypto.sign("sha256", data, { key: privateKey, dsaEncoding: "ieee-p1363" }),
      ),
  };
  return (method, url, accessToken) =>
    Effect.runPromise(
      DpopProof.createProof({ method, url, accessToken, key }).pipe(
        Effect.provide(Digest.layerWebCrypto),
        Effect.provide(SecureRandom.layerWebCrypto),
      ),
    );
}

async function exchange(origin, proof, subject, pairing, fetchImpl) {
  const url = new URL("/oauth/token", origin).href;
  const response = await fetchImpl(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: { dpop: await proof("POST", url) },
    body: new URLSearchParams({
      grant_type: AuthTokenExchangeGrantType,
      subject_token: subject,
      subject_token_type: pairing ? AuthEnvironmentBootstrapTokenType : AuthAccessTokenType,
      requested_token_type: AuthAccessTokenType,
      ...(pairing ? { scope: AuthOrchestrationReadScope, client_label: "Halo push watcher" } : {}),
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new WatcherError(response.status === 401 ? "session_auth" : "session_http");
  }
  const result = await response.json();
  if (
    result.token_type !== "DPoP" ||
    result.scope !== AuthOrchestrationReadScope ||
    typeof result.access_token !== "string" ||
    !result.access_token ||
    !Number.isSafeInteger(result.expires_in) ||
    result.expires_in < 1
  ) {
    throw new WatcherError("session_scope");
  }
  return result;
}

export async function openWatcherSession(config, configPath, fetchImpl = fetch) {
  if (!config.pairingCode && !config.dpopPrivateKey) return config;
  const privateKey = config.pairingCode
    ? NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey
    : NodeCrypto.createPrivateKey({ key: config.dpopPrivateKey, format: "jwk" });
  const proof = signer(privateKey);
  const token = await exchange(
    config.origin,
    proof,
    config.pairingCode ?? config.t3Token,
    Boolean(config.pairingCode),
    fetchImpl,
  );
  if (config.pairingCode) {
    const { pairingCode: _pairingCode, ...rest } = config;
    const paired = {
      ...rest,
      t3Token: token.access_token,
      dpopPrivateKey: privateKey.export({ format: "jwk" }),
    };
    const temporary = configPath + "." + NodeCrypto.randomUUID() + ".tmp";
    try {
      await NodeFSP.writeFile(temporary, JSON.stringify(paired), { mode: 0o600, flag: "wx" });
      await NodeFSP.rename(temporary, configPath);
    } finally {
      await NodeFSP.rm(temporary, { force: true });
    }
    delete config.pairingCode;
    Object.assign(config, paired);
  }
  // The original key-bound token remains a renewal credential throughout the sliding session window.
  // Keep new access tokens in memory so routine renewals never rewrite the user's configuration.
  const keepAlive = Effect.gen(function* () {
    let current = token;
    while (true) {
      yield* Effect.sleep(current.expires_in * 1000 * 0.75);
      current = yield* Effect.tryPromise({
        try: () => exchange(config.origin, proof, current.access_token, false, fetchImpl),
        catch: () => new WatcherError("session_renewal"),
      });
    }
  });
  return { origin: config.origin, t3Token: token.access_token, proof, keepAlive };
}
