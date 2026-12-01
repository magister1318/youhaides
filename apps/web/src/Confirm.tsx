import { t as translate } from "./i18n/index.ts";
import type { ReactNode } from "react";
import * as Dialog from "./Dialog.tsx";

/** A question before something that cannot be undone, with what it does and what it leaves. */
export function ConfirmDialog({ open, onOpenChange, title, children, confirm, onConfirm }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  children: ReactNode;
  confirm: string;
  onConfirm: () => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content title={title} className="dialog confirm" aria-describedby={undefined}>
          <div className="confirm-body">{children}</div>
          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button className="btn ghost">{translate("backup.cancel")}</button>
            </Dialog.Close>
            <button className="btn danger" onClick={() => (onConfirm(), onOpenChange(false))}>{confirm}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
