import { decryptSeed } from "./keys/seed.ts";
import { defaultGrpcUrl } from "./sui/client.ts";

export type SuiNetwork = "mainnet" | "testnet" | "devnet";

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") throw new Error(`Missing required env var: ${name}`);
  return v;
}

function optional(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() !== "" ? v : fallback;
}

export interface AppConfig {
  network: SuiNetwork;
  /** Sui gRPC-web fullnode base URL. Defaults to a public Mysten endpoint per network. */
  grpcUrl: string;
  port: number;
  adminToken: string;
  seedFile: string;
  seedPassphrase: string;
  dbFile: string;
  watcherIntervalMs: number;
  /** Decrypted master seed bytes, held in memory only. */
  masterSeed: Uint8Array;
}

let cached: AppConfig | null = null;

export function loadConfig(): AppConfig {
  if (cached) return cached;

  const network = optional("SUI_NETWORK", "mainnet") as SuiNetwork;
  if (network !== "mainnet" && network !== "testnet" && network !== "devnet") {
    throw new Error(`Invalid SUI_NETWORK: ${network}`);
  }

  const grpcUrl = optional("SUI_GRPC_URL", defaultGrpcUrl(network));
  const port = Number(optional("PORT", "3000"));
  const adminToken = required("ADMIN_TOKEN");
  if (adminToken.length < 16) {
    throw new Error("ADMIN_TOKEN must be at least 16 characters");
  }
  const seedFile = optional("SEED_FILE", "./data/seed.enc");
  const seedPassphrase = required("SEED_PASSPHRASE");
  const dbFile = optional("DB_FILE", "./data/app.db");
  const watcherIntervalMs = Number(optional("WATCHER_INTERVAL_MS", "5000"));

  const masterSeed = decryptSeed(seedFile, seedPassphrase);

  cached = {
    network,
    grpcUrl,
    port,
    adminToken,
    seedFile,
    seedPassphrase,
    dbFile,
    watcherIntervalMs,
    masterSeed,
  };
  return cached;
}
