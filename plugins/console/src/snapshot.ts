// The last good answer for each request, kept in memory for this app session so a page
// draws at once when it is opened again, and the fresh answer replaces it when it arrives.
//
// bb removes a page from the screen when another one is opened, so every card used to
// start empty and wait for the server on each visit. A map for this app session fixes
// that (leaving a page and coming back). Answers are never written to localStorage or any
// other disk store: they can hold mail, calendar and money details, and a reload starts
// clean. A saved answer never counts as fresh: the caller still asks the server every
// time, and rpc-flight's own clock is not touched.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

export type Snap<T> = { at: number; value: T };

const memory = new Map<string, Snap<unknown>>();

/** The saved answer for a key, or null when there is none. */
export function readSnap<T>(key: string): Snap<T> | null {
  const held = memory.get(key);
  return held ? (held as Snap<T>) : null;
}

/** Keep an answer for this app session. */
export function writeSnap<T>(key: string, value: T): void {
  if (value === null || value === undefined) return;
  memory.set(key, { at: Date.now(), value });
}

/** Forget the saved answers whose key starts with `prefix`, e.g. when an account is disconnected. */
export function clearSnapsWhere(prefix: string): void {
  let changed = false;
  for (const k of [...memory.keys()]) if (k.startsWith(prefix)) memory.delete(k);
  for (const k of [...shown.keys()]) if (k.startsWith(prefix)) changed = shown.delete(k) || changed;
  if (changed) announce();
}

/** Forget every saved answer. Called when a page fails to draw, so an answer in an older shape can break a card once at most. */
export function clearSnaps(): void {
  memory.clear();
  shown.clear();
  announce();
}

// Which cards are still showing a saved answer, and from when: the page says so, so a saved number never passes as live.
const shown = new Map<string, number>();
const listeners = new Set<() => void>();
let oldest: number | null = null;
function announce(): void {
  const next = shown.size ? Math.min(...shown.values()) : null;
  if (next === oldest) return;
  oldest = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** When the oldest saved answer now on screen was saved, or null once every card has its fresh answer. */
export function useSavedSince(): number | null {
  return useSyncExternalStore(subscribe, () => oldest, () => null);
}

/**
 * State for one request's answer. It starts from the saved answer for `key` (null when there is
 * none), and every value set is saved for the next visit. Setting a value marks the card as fresh.
 */
export function useSavedState<T>(key: string): [T | null, (value: T | null) => void] {
  const [first] = useState(() => readSnap<T>(key));
  const [value, setValue] = useState<T | null>(first?.value ?? null);
  useEffect(() => {
    if (first) {
      shown.set(key, first.at);
      announce();
    }
    return () => {
      shown.delete(key);
      announce();
    };
  }, [key, first]);
  const set = useCallback(
    (next: T | null) => {
      setValue(next);
      if (next !== null && next !== undefined) writeSnap(key, next);
      if (shown.delete(key)) announce();
    },
    [key],
  );
  return [value, set];
}
