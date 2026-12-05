import type { Module } from "./module";

/** Order = digest order: github, leetcode, calendar, reminders, digest. */
export const modules: Module[] = [];

export const moduleById = (id: string): Module | undefined => modules.find((m) => m.id === id);
