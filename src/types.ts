import type { FacilitatorClient } from "@x402/core/server";
import type { Network } from "@x402/core/types";

export interface WorkerEnv {
  X402_PAY_TO?: string;
  X402_NETWORK?: string;
  X402_FACILITATOR_URL?: string;
  PUBLIC_BASE_URL?: string;
}

export interface AppOptions {
  facilitatorClient?: FacilitatorClient;
  network?: Network;
  payTo?: string;
  syncFacilitatorOnStart?: boolean;
  fetcher?: typeof fetch;
}
