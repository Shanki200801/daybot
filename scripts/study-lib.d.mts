import type { Lesson, Track } from "../src/modules/study/types";

export declare const TRACKS: readonly Track[];
export declare function parseLesson(name: string, text: string): Lesson;
export declare function buildLessons(files: { name: string; text: string }[]): Lesson[];
export declare function renderModule(lessons: readonly Lesson[]): string;
