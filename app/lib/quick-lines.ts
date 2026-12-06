/** One line of a pasted order: an item id and a quantity. */
export interface OrderLine {
  catalogItemId: string;
  quantity: number;
}

export interface ParsedLines {
  lines: OrderLine[];
  /** One message per refused input line, each naming its 1-based line number. */
  errors: string[];
}

/** The BFF's batch limit: 1 to 50 distinct items (delivery-promise ADR 0019). */
export const MAX_LINES = 50;
/** shopping-cart's own per-line limit: a quick order cannot put more of one item in the cart. */
export const MAX_CART_QUANTITY = 99;
/** delivery-promise's batch-estimate limit: a bulk quote may price more than a cart line holds. */
export const MAX_QUOTE_QUANTITY = 999;

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
// "<item id>", then optionally a separator (space, tab, comma or semicolon) and a whole quantity.
const LINE = /^([^\s,;]+)(?:[\s,;]+(\d+))?$/;

/**
 * Parses what a buyer pastes into the quick-order or quote form: one item per line, "item-id quantity"
 * (separated by space, tab, comma or semicolon; a spreadsheet's CSV or TSV rows work as they are), quantity
 * 1 when omitted. A repeated item id is added up, because the BFF takes each item once. Blank lines and
 * `#` comments are skipped. Nothing here is a business rule beyond the two limits the contract states.
 */
export function parseLines(text: string, maxQuantity: number): ParsedLines {
  const lines: OrderLine[] = [];
  const at = new Map<string, number>();
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const row = raw.trim();
    if (row === "" || row.startsWith("#")) return;
    const m = LINE.exec(row);
    const id = m?.[1] ?? "";
    if (!m || !ID.test(id)) {
      errors.push(`Line ${i + 1}: "${row.slice(0, 40)}" is not an item id with an optional quantity.`);
      return;
    }
    const quantity = m[2] === undefined ? 1 : Number(m[2]);
    if (quantity < 1) {
      errors.push(`Line ${i + 1}: the quantity of ${id} must be at least 1.`);
      return;
    }
    const seen = at.get(id);
    if (seen !== undefined) {
      const line = lines[seen];
      if (line) line.quantity += quantity;
      return;
    }
    at.set(id, lines.length);
    lines.push({ catalogItemId: id, quantity });
  });
  for (const l of lines) {
    if (l.quantity > maxQuantity) errors.push(`${l.catalogItemId}: the quantity is ${l.quantity}; at most ${maxQuantity} per item.`);
  }
  if (lines.length === 0 && errors.length === 0) errors.push("Enter at least one item id.");
  if (lines.length > MAX_LINES) errors.push(`At most ${MAX_LINES} different items at a time (you entered ${lines.length}).`);
  return { lines, errors };
}

/** The number of units of a basket. */
export const unitsOf = (lines: OrderLine[]): number => lines.reduce((n, l) => n + l.quantity, 0);
