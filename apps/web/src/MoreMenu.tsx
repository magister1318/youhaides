import { t as translate } from "./i18n/index.ts";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal } from "lucide-react";

export function MoreMenu({ items }: { items: Array<{ label: string; run: () => void }> }) {
  return <Dropdown.Root>
    <Dropdown.Trigger asChild><button className="icon-btn" aria-label={translate("moreMenu.more")}><MoreHorizontal size={18} /></button></Dropdown.Trigger>
    <Dropdown.Portal><Dropdown.Content className="menu" align="end" sideOffset={4}>
      {items.map((item) => <Dropdown.Item key={item.label} className="menu-item" onSelect={item.run}>{item.label}</Dropdown.Item>)}
    </Dropdown.Content></Dropdown.Portal>
  </Dropdown.Root>;
}
