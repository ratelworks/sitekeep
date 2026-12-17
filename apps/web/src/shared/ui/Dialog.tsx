import { Icon } from "./Icon";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keyboard use of a dialog (#207 §9): focus moves onto the dialog when it opens (a field with autoFocus
 * keeps it; screen readers read the title), Tab and Shift+Tab stay inside, and focus goes back to where
 * it was when it closes.
 */
function useFocusTrap(box: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const before = document.activeElement as HTMLElement | null;
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((f) => f.offsetParent !== null || f === document.activeElement);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !el.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !el.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, [box]);
}

export function Dialog({
  title,
  onClose,
  children,
  wide,
  layer,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
  wide?: boolean;
  /** Confirm sits above an already-open dialog. */
  layer?: "base" | "confirm";
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  useFocusTrap(box);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (layer === "confirm") e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, layer === "confirm");
    return () => window.removeEventListener("keydown", onKey, layer === "confirm");
  }, [layer, onClose]);
  return (
    <div
      className={`overlay${layer === "confirm" ? " confirm" : ""}`}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div ref={box} tabIndex={-1} className={`dialog${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="row" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>{title}</h2>
          <div className="spacer" />
          <button className="ghost" type="button" aria-label={t("actions.close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Same chrome as Dialog; only title, body and button labels change. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm(): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog title={title} onClose={busy ? () => undefined : onClose} layer="confirm">
      <p style={{ marginTop: 0 }}>{message}</p>
      <div className="dialog-actions">
        <button type="button" disabled={busy} onClick={onClose}>
          {cancelLabel ?? t("actions.cancel")}
        </button>
        <button type="button" className={danger ? "danger" : "primary"} disabled={busy} onClick={onConfirm}>
          {confirmLabel ?? t("actions.continue")}
        </button>
      </div>
    </Dialog>
  );
}

export function PromptDialog({
  title,
  message,
  defaultValue = "",
  confirmLabel,
  cancelLabel,
  password,
  onConfirm,
  onClose,
}: {
  title: string;
  message?: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  password?: boolean;
  onConfirm(value: string): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(defaultValue);
  return (
    <Dialog title={title} onClose={onClose} layer="confirm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(value);
        }}
      >
        {message && <p style={{ marginTop: 0 }}>{message}</p>}
        <input
          autoFocus
          type={password ? "password" : "text"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            {cancelLabel ?? t("actions.cancel")}
          </button>
          <button type="submit" className="primary">
            {confirmLabel ?? t("actions.save")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
