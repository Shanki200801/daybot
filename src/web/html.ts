import { ICON_HEAD } from "./icons";
/** Minimal HTML layout and escaping for the owner's pages. */

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const STYLE = `:root{color-scheme:light dark;--fg:#1d1d1f;--bg:#fff;--muted:#6e6e73;--line:#d2d2d7;--card:#f5f5f7;--accent:#0a66c2}
@media (prefers-color-scheme:dark){:root{--fg:#f5f5f7;--bg:#111;--muted:#a1a1a6;--line:#3a3a3c;--card:#1c1c1e;--accent:#4c9aff}}
body{font:16px/1.5 system-ui,-apple-system,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color:var(--fg);background:var(--bg)}
h1{font-size:1.6rem}h2{font-size:1.15rem;margin:0 0 .5rem}a{color:var(--accent)}
.card{background:var(--card);border:1px solid var(--line);border-radius:.75rem;padding:1rem;margin:1rem 0}
a.btn,button{display:inline-block;padding:.45rem 1rem;border-radius:.5rem;border:1px solid var(--line);background:var(--bg);color:var(--fg);text-decoration:none;cursor:pointer;font:inherit}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
label{display:block;margin:.6rem 0}label.inline{display:flex;gap:.5rem;align-items:center}
input[type=text],input[type=password],input[type=url],input[type=time],input[type=number],textarea,select{width:100%;padding:.45rem;box-sizing:border-box;border:1px solid var(--line);border-radius:.4rem;background:var(--bg);color:var(--fg);font:inherit}
.muted,small{color:var(--muted)}.ok{color:#1a7f37}.err{color:#d93025}code{background:var(--card);padding:0 .25rem;border-radius:.25rem}
nav{display:flex;gap:1rem;justify-content:flex-end}`;

/** `body` must already be escaped HTML; `css` is trusted, constant page styling; `head` is extra, already-escaped <head> markup. */
export function page(title: string, body: string, status = 200, headers: HeadersInit = {}, css = "", head = ""): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">${ICON_HEAD}<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${head}<style>${STYLE}${css}</style><script defer src="https://tally.shashank200801.workers.dev/t.js" data-site="daybot"></script></head><body>${body}</body></html>`;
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
