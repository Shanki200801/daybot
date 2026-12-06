declare module "*?raw" {
  const text: string;
  export default text;
}

/** Vite's import.meta.glob, as the tests use it (eager raw text). */
interface ImportMeta {
  glob(pattern: string, opts: { query: "?raw"; import: "default"; eager: true }): Record<string, unknown>;
}
