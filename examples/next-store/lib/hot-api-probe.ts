export const hotApi = {
  moduleHot: typeof module !== "undefined" && !!(module as any).hot,
  webpackHot: !!(import.meta as any).webpackHot,
  viteHot: !!(import.meta as any).hot,
};
(globalThis as any).__hotApi = hotApi;
