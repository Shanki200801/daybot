/** Minimal HTML layout and escaping for the owner's pages. */

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1d1d1f}
a.btn,button{display:inline-block;padding:.5rem 1rem;border-radius:.5rem;border:1px solid #ccc;background:#fff;color:inherit;text-decoration:none;cursor:pointer}
fieldset{border:1px solid #ddd;border-radius:.5rem;margin:1rem 0}label{display:block;margin:.5rem 0}
input[type=text],input[type=password],input[type=url],input[type=time],input[type=number],textarea,select{width:100%;padding:.4rem;box-sizing:border-box}
.muted{color:#666}.ok{color:#1a7f37}.err{color:#b42318}`;

/** `body` must already be escaped HTML. */
export function page(title: string, body: string, status = 200, headers: HeadersInit = {}): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
  const h = new Headers(headers);
  h.set("content-type", "text/html; charset=utf-8");
  h.set("x-frame-options", "DENY");
  h.set("referrer-policy", "no-referrer");
  return new Response(html, { status, headers: h });
}

export function redirect(location: string, cookies: string[] = []): Response {
  const h = new Headers({ location });
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(null, { status: 302, headers: h });
}
