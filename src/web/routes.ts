import type { Deps, Env } from "../env";

export async function handleFetch(req: Request, env: Env, deps: Deps): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/health") return new Response("ok");
  return new Response("Not found", { status: 404 });
}
