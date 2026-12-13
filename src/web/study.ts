/**
 * Study pages moved to Strata. GET /study goes to Strata's library and /study/<id> to the same
 * lesson there (the lesson ids carried over unchanged). Nothing here reads or writes progress.
 */
import { STRATA_LIBRARY, strataLesson } from "../modules/study/strata";

export function handleStudy(req: Request): Response {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const m = /^\/study\/([^/]+)\/?$/.exec(new URL(req.url).pathname);
  let id = "";
  try { id = m ? decodeURIComponent(m[1]!) : ""; } catch { /* malformed escape: send to the library */ }
  const location = /^[a-z]+-\d+$/.test(id) ? strataLesson(id) : STRATA_LIBRARY;
  return new Response(null, { status: 301, headers: { location, "cache-control": "public, max-age=3600" } });
}
