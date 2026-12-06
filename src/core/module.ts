import type { Incoming, OutButton, Transport } from "tgnotify/core";
import type { Ai } from "../ai/models";
import type { Deps, Env } from "../env";
import type { Store } from "./store";

/** One setup-page field. Secrets are stored encrypted as `${module}.${key}`; others in settings. */
export type FieldSpec =
  | { key: string; label: string; type: "text" | "time" | "date" | "number" | "url" | "textarea"; default?: string; help?: string }
  | { key: string; label: string; type: "secret"; help?: string }
  | { key: string; label: string; type: "toggle"; default?: "on" | "off"; help?: string }
  | { key: string; label: string; type: "select"; options: string[]; default?: string; help?: string };

/** at = "HH:MM" local, daily (null = not today); every = minutes. */
export interface Schedule { id: string; at?: (ctx: Ctx) => string | null | Promise<string | null>; every?: number }

export interface CommandSpec { name: string; description: string; run: (ctx: Ctx, args: string) => Promise<void> }

export interface Section { heading: string; lines: string[]; buttons?: OutButton[][] }

export interface Module {
  id: string;
  title: string;
  settings: FieldSpec[];
  enabledByDefault: boolean;
  schedules?: Schedule[];
  runSchedule?: (ctx: Ctx, scheduleId: string) => Promise<void>;
  commands?: CommandSpec[];
  /** Button action "<module>:<name>:<arg>". A returned string is shown as the tap's toast. */
  actions?: Record<string, (ctx: Ctx, arg: string, inc: Incoming) => Promise<string | void>>;
  onText?: (ctx: Ctx, text: string) => Promise<void>;
  digest?: (ctx: Ctx) => Promise<Section | Section[] | null>;
  /** Extra HTML under the module's card on the setup page (e.g. Google connections). `hidden` carries the CSRF field. */
  setupHtml?: (ctx: Ctx, hidden: string) => Promise<string>;
  /** Handles a setup form posted with action "<module id>:<action>". Returns an error message, or null on success. */
  setupAction?: (ctx: Ctx, action: string, form: FormData) => Promise<string | null>;
}

export interface Ctx {
  env: Env;
  deps: Deps;
  store: Store;
  tz: string;
  now: Date;
  local: { date: string; time: string };
  transport: Transport;
  /** Falls back to the FieldSpec default, then "". */
  setting(module: string, key: string): Promise<string>;
  enabled(moduleId: string): Promise<boolean>;
  ai: Ai;
  /** Redacts every secret this ctx has seen. */
  log(msg: string): void;
}
