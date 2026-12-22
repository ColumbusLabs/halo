import * as NodeModule from "node:module";
import type * as NodeNet from "node:net";

// GitHub's hosted runners answer the cloud metadata address, which makes a server under test hide
// its LAN endpoints. Point that one address at a closed local port so tests act the same anywhere.
const net = process.getBuiltinModule("node:net");
const connect = net.connect;
net.connect = ((...args: Parameters<typeof connect>) => {
  const [options] = args as unknown as [NodeNet.NetConnectOpts | undefined];
  return typeof options === "object" && "host" in options && options.host === "169.254.169.254"
    ? connect({ ...options, host: "127.0.0.1", port: 1 })
    : connect(...args);
}) as typeof connect;
NodeModule.syncBuiltinESMExports();
