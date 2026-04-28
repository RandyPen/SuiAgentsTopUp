import { SuiGrpcClient } from "@mysten/sui/grpc";
import { loadConfig, type SuiNetwork } from "../config.ts";

let cached: SuiGrpcClient | null = null;

const DEFAULT_GRPC_URL: Record<SuiNetwork, string> = {
  mainnet: "https://fullnode.mainnet.sui.io:443",
  testnet: "https://fullnode.testnet.sui.io:443",
  devnet: "https://fullnode.devnet.sui.io:443",
};

export function defaultGrpcUrl(network: SuiNetwork): string {
  return DEFAULT_GRPC_URL[network];
}

export function getSuiClient(): SuiGrpcClient {
  if (cached) return cached;
  const cfg = loadConfig();
  cached = new SuiGrpcClient({
    network: cfg.network,
    baseUrl: cfg.grpcUrl,
  });
  return cached;
}

export function setSuiClientForTest(client: SuiGrpcClient | null): void {
  cached = client;
}
