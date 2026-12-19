import type { AccountSummary, CategoryOption } from "@money/db";
import type { ComboOption } from "./Combobox.tsx";
import { t } from "../i18n/index.ts";

/**
 * Category picker options in tree order with group headings (Rashodi / Prihodi / Prijenosi).
 * Ids are prefixed: "c:<categoryId>" for categories, "x:<accountId>" for transfers.
 */
export function categoryComboOptions(categories: readonly CategoryOption[], transferTo: readonly AccountSummary[] = []): ComboOption[] {
  const out: ComboOption[] = [];
  const group = (kind: "expense" | "income", title: string) => {
    const list = categories.filter((c) => c.kind === kind);
    if (!list.length) return;
    out.push({ id: `h:${kind}`, label: title, header: true });
    for (const c of list) out.push({ id: `c:${c.id}`, label: c.path, treeLabel: c.name, depth: c.depth });
  };
  group("expense", t("Rashodi"));
  group("income", t("Prihodi"));
  if (transferTo.length) {
    out.push({ id: "h:xfer", label: t("Prijenos na račun"), header: true });
    for (const a of transferTo) out.push({ id: `x:${a.id}`, label: `[${a.name}]`, depth: 1, hint: t("prijenos") });
  }
  return out;
}
