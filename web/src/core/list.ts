export type Row = { name: string; to: string; amount: string };

/** Reads "name, address, amount" lines, in any order, from a spreadsheet or a text file. */
export function readList(text: string): Row[] | null {
  const rows = text.split(/\r?\n/).filter((l) => /0x[0-9a-f]{40}\b/i.test(l)).map((line) => {
    const cells = line.split(/[\t,;]/).map((c) => c.trim()).filter(Boolean);
    const to = cells.find((c) => /^0x[0-9a-f]{40}$/i.test(c)) ?? '';
    const numbers = cells.filter((c) => /^\d*\.?\d+$/.test(c));
    // "1,000" splits into two numbers. Leave it empty rather than guess a wrong amount.
    const amount = numbers.length === 1 ? numbers[0] : '';
    const name = cells.find((c) => c !== to && !numbers.includes(c)) ?? '';
    return { name: name.slice(0, 24), to, amount };
  });
  return rows.length && (rows.length > 1 || rows[0].name || rows[0].amount) ? rows : null;
}
