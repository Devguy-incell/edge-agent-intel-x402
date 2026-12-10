import { createApp } from "./app.js";
import type { WorkerEnv } from "./types.js";

let cachedKey = "";
let cachedApp: ReturnType<typeof createApp> | null = null;

export default {
  fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> | Response {
    const key = `${env.X402_PAY_TO ?? ""}|${env.X402_NETWORK ?? ""}|${env.X402_FACILITATOR_URL ?? ""}|${env.PUBLIC_BASE_URL ?? ""}`;
    if (!cachedApp || cachedKey !== key) {
      cachedKey = key;
      cachedApp = createApp(env);
    }
    return cachedApp.fetch(request, env, ctx);
  },
};
