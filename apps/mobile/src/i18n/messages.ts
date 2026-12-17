import type { M } from "gt-react-native";

export type MessageResolver = M;

// Halo code outside React still reads `m` here; upstream dropped its global resolver.
export { m } from "./haloMessages.halo";
