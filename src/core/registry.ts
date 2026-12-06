import { aiModule } from "../ai/models";
import { boardModule } from "../modules/board/index";
import { calendarModule } from "../modules/calendar/index";
import { digestModule } from "../modules/digest";
import { githubModule } from "../modules/github";
import { inboxModule } from "../modules/inbox";
import { leetcodeModule } from "../modules/leetcode";
import { remindersModule } from "../modules/reminders";
import { studyModule } from "../modules/study/index";
import type { Module } from "./module";

/** Order = digest order: github, leetcode, calendar, reminders, inbox. Study sends its own message. */
export const modules: Module[] = [githubModule, leetcodeModule, calendarModule, remindersModule, boardModule, inboxModule, studyModule, aiModule, digestModule];

export const moduleById = (id: string): Module | undefined => modules.find((m) => m.id === id);
