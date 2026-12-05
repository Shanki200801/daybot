import { aiModule } from "../ai/models";
import { calendarModule } from "../modules/calendar/index";
import { digestModule } from "../modules/digest";
import { githubModule } from "../modules/github";
import { leetcodeModule } from "../modules/leetcode";
import { remindersModule } from "../modules/reminders";
import type { Module } from "./module";

/** Order = digest order: github, leetcode, calendar, reminders, digest. */
export const modules: Module[] = [githubModule, leetcodeModule, calendarModule, remindersModule, aiModule, digestModule];

export const moduleById = (id: string): Module | undefined => modules.find((m) => m.id === id);
