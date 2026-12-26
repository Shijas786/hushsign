export type Row = { name: string; to: string; amount: string };

const ADDRESS = /^0x[0-9a-f]{40}$/i;

/**
 * Reads "name, address, amount" lines, in any order, from a spreadsheet or a text file.
 * Anything unclear is left empty for the person to fill in: a wrong guess would pay the wrong amount.
 */
export function readList(text: string): Row[] | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 1 && !/\d/.test(lines[0])) lines.shift();
  const rows = lines.map((line) => {
    const separator = ['\t', ';'].find((c) => line.includes(c)) ?? ',';
    const cells = line.split(separator).map((c) => c.trim()).filter(Boolean);
    const to = cells.find((c) => ADDRESS.test(c)) ?? cells.find((c) => /^0x/i.test(c)) ?? '';
    const numbers = cells.filter((c) => c !== to && /^\W*\d/.test(c));
    // More cells than expected means a comma inside a number, like "1,000" or "0,01".
    const clear = cells.length <= 3 && numbers.length === 1 && /^(0|[1-9]\d*)?(\.\d+)?$/.test(numbers[0]);
    const name = cells.find((c) => c !== to && !numbers.includes(c)) ?? '';
    return { name: name.slice(0, 24), to, amount: clear ? numbers[0] : '' };
  });
  const isList = rows.length > 1 || text.trim() !== rows[0]?.to;
  return isList && rows.some((r) => ADDRESS.test(r.to)) ? rows : null;
}
