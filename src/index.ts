import { defaultDeps, type Env } from "./env";
import { handleFetch } from "./web/routes";

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handleFetch(req, env, defaultDeps());
  },
  async scheduled(_event: ScheduledController, _env: Env, _ctx: ExecutionContext): Promise<void> {},
} satisfies ExportedHandler<Env>;
