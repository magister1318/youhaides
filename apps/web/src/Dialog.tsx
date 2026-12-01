import { t as translate } from "./i18n/index.ts";
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import * as Radix from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useBackClose } from "./useBackClose.ts";

export const Portal = Radix.Portal;
export const Overlay = Radix.Overlay;
export const Close = Radix.Close;

export function Root(props: Omit<ComponentPropsWithoutRef<typeof Radix.Root>, "onOpenChange"> & {
  /** Returning false keeps a mobile back registration alive (for example, pending discard). */
  onOpenChange?: (open: boolean) => void | boolean;
}) {
  useBackClose(!!props.open, () => props.onOpenChange?.(false));
  return <Radix.Root {...props} />;
}

/** Keep the title and escape control outside the scroll body, even in long forms. */
export const Content = forwardRef<HTMLDivElement, Omit<ComponentPropsWithoutRef<typeof Radix.Content>, "title"> & {
  title: ReactNode;
  headerActions?: ReactNode;
}>(function Content({ title, headerActions, children, ...props }, ref) {
  return (
    <Radix.Content {...props} ref={ref}>
      <header className="sheet-head">
        <Radix.Title>{title}</Radix.Title>
        {headerActions}
        <Radix.Close className="icon-btn sheet-close" aria-label={translate("appSettings.close")}><X size={18} /></Radix.Close>
      </header>
      <div className="sheet-body">{children}</div>
    </Radix.Content>
  );
});
