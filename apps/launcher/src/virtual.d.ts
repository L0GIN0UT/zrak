declare module 'virtual:zrak-player' {
  /** Same shape as `PlayerParts` in `model/setup-html.ts` (an ambient module cannot import). */
  const parts: {
    template: string;
    fonts: Record<string, string>;
    ofl: string;
    credits: Record<string, string>;
  };
  export default parts;
}
