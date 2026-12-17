import { Icon } from "./Icon";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "./toast.css";

/**
 * Short notes at the bottom of the screen ("2 dosya silindi · Geri al", #207 §5). Any code may call
 * showToast(); the one <Toaster /> (main.tsx) shows them. A note with `undo` keeps a "Geri al" button
 * for its lifetime; pressing it runs undo once and tells whether it worked.
 */
export type ToastOptions = {
  message: string;
  /** Reverses what was just done; the note says "Geri alındı" or the error. */
  undo?: () => unknown;
  /** Runs when the note leaves without an undo (a delete that waits for its undo window). */
  onExpire?: () => void;
  tone?: "ok" | "error";
  /** Milliseconds; 6 s with undo, 4 s without. */
  duration?: number;
};

type Item = ToastOptions & { id: number; state: "shown" | "undoing" | "undone" | "failed"; error?: string };

const EVENT = "sitekeep:toast";
let next = 1;

export function showToast(options: ToastOptions): void {
  window.dispatchEvent(new CustomEvent<ToastOptions>(EVENT, { detail: options }));
}

/** How long a note with an undo stays: the undo window. */
export const UNDO_WINDOW_MS = 6000;

export function Toaster() {
  const { t } = useTranslation();
  const [items, setItems] = useState<Item[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = items;

  function drop(id: number, expired: boolean) {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    const item = itemsRef.current.find((i) => i.id === id);
    if (expired && item?.state === "shown") item.onExpire?.();
    setItems((all) => all.filter((i) => i.id !== id));
  }

  function arm(id: number, ms: number) {
    const old = timers.current.get(id);
    if (old) clearTimeout(old);
    timers.current.set(
      id,
      setTimeout(() => drop(id, true), ms),
    );
  }

  useEffect(() => {
    const onToast = (e: Event) => {
      const options = (e as CustomEvent<ToastOptions>).detail;
      const id = next++;
      setItems((all) => [...all.slice(-2), { ...options, id, state: "shown" }]);
      arm(id, options.duration ?? (options.undo ? UNDO_WINDOW_MS : 4000));
    };
    // A delete waiting for its undo window still happens when the page is left.
    const flush = () => {
      for (const item of itemsRef.current) if (item.state === "shown") item.onExpire?.();
    };
    window.addEventListener(EVENT, onToast);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener(EVENT, onToast);
      window.removeEventListener("pagehide", flush);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function undo(item: Item) {
    if (item.state !== "shown" || !item.undo) return;
    setItems((all) => all.map((i) => (i.id === item.id ? { ...i, state: "undoing" } : i)));
    const timer = timers.current.get(item.id);
    if (timer) clearTimeout(timer);
    try {
      await item.undo();
      setItems((all) => all.map((i) => (i.id === item.id ? { ...i, state: "undone" } : i)));
    } catch (e) {
      setItems((all) => all.map((i) => (i.id === item.id ? { ...i, state: "failed", error: (e as Error).message } : i)));
    }
    arm(item.id, 4000);
  }

  if (!items.length) return null;
  return (
    <div className="toaster" role="status" aria-live="polite">
      {items.map((item) => (
        <div key={item.id} className={`toast${item.tone === "error" || item.state === "failed" ? " error" : ""}`}>
          <span className="toast-text">
            {item.state === "undone"
              ? t("toast.undone")
              : item.state === "failed"
                ? t("toast.undoFailed", { error: item.error })
                : item.message}
          </span>
          {item.undo && item.state === "shown" && (
            <button type="button" className="toast-undo" onClick={() => void undo(item)}>
              {t("toast.undo")}
            </button>
          )}
          <button type="button" className="toast-close" aria-label={t("actions.close")} onClick={() => drop(item.id, true)}>
            <Icon name="close" />
          </button>
        </div>
      ))}
    </div>
  );
}
