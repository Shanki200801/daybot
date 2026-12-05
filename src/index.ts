import { buildCtx } from "./core/ctx";
import { runDue } from "./core/scheduler";
import { defaultDeps, type Env } from "./env";
import { handleFetch } from "./web/routes";

export default {
  fetch: (req, env) => handleFetch(req, env, defaultDeps()),
  async scheduled(_event, env, c) {
    c.waitUntil(buildCtx(env, defaultDeps()).then((ctx) => runDue(ctx)).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
