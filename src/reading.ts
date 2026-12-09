import { useState, useEffect, useLayoutEffect, type RefObject } from "react";

export function readSession<T>(key: string, fallback: T): T {
  try {
    return (
      JSON.parse(sessionStorage.getItem(`cooldevice.${key}`) ?? "null") ??
      fallback
    );
  } catch {
    return fallback;
  }
}
export function writeSession(key: string, value: unknown) {
  try {
    sessionStorage.setItem(`cooldevice.${key}`, JSON.stringify(value));
  } catch {
    /* Storage can be unavailable or full; reading remains usable. */
  }
}
export function useStoredState<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(() => readSession(key, fallback));
  useEffect(() => writeSession(key, value), [key, value]);
  return [value, setValue] as const;
}
export function useReadingScroll(
  ref: RefObject<HTMLElement | null>,
  key: string,
  ready = true,
) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !key || !ready) return;
    const position = readSession(`scroll.${key}`, 0);
    const restore = () => {
      el.scrollTop = position;
    };
    restore();
    const frame = requestAnimationFrame(restore);
    const save = () => writeSession(`scroll.${key}`, el.scrollTop);
    el.addEventListener("scroll", save, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      save();
      el.removeEventListener("scroll", save);
    };
  }, [key, ready]);
}
