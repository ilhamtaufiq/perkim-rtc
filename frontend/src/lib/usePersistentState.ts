import { useEffect, useState } from "react";

/** useState yang diingat per browser. Nilai tersimpan yang tidak lolos `valid` diabaikan. */
export function usePersistentState<T>(key: string, initial: T, valid: (value: unknown) => boolean) {
  const storageKey = `liveview:${key}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      return valid(stored) ? (stored as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      // Penyimpanan diblokir/penuh: preferensi hanya berlaku selama halaman terbuka.
    }
  }, [storageKey, value]);
  return [value, setValue] as const;
}
