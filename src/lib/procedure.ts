/**
 * Procedure helpers
 *
 * @module lib/procedure
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * One procedure as `load` returns it
 */
export interface ProcedureEntry {
  name: string;
  preamble?: string[];
  product?: 'code' | 'desktop';
  steps: Record<string, string>;
}

/**
 * One line of a procedure, as the `observation` table holds it
 */
export interface ProcedureRow {
  body: string;
  label?: string;
  ord: number;
  parent: string;
}

/**
 * Procedure helpers
 *
 * A procedure is something an agent walks step by step: a preamble of what
 * is true, then the steps in order. Its lines are rows of type
 * `instruction` in the `observation` table: `parent` is its name, `label`
 * the host it is written for, `ord` 0 a line of the preamble and 1 and up a
 * step. The steps are sorted by `ord` and numbered by their place, so a gap
 * in `ord` or a row left out shows no gap. How a tool behaves is not one,
 * that is the usage of the tool and stays in its definition. Stateless static
 * methods, no instance required.
 *
 * @class Procedure
 */
export class Procedure {
  private static readonly maxBody = 1000;
  private static readonly parentPattern = /^[a-z][a-z_]{0,39}$/;

  /**
   * Tells whether a row of the table can be used
   *
   * A row is input like any other: its text reaches an agent as something
   * to follow.
   *
   * @private
   * @static
   * @param {ProcedureRow} row - Row read from the `observation` table
   * @returns {boolean} True for a row with a name, an order and a text of sane size
   */
  private static isRow(row: ProcedureRow): boolean {
    const named = typeof row?.parent === 'string' && Procedure.parentPattern.test(row.parent);
    const placed = Number.isInteger(row?.ord) && row.ord >= 0;
    const written = typeof row?.body === 'string' && row.body.length > 0 && row.body.length <= Procedure.maxBody;
    const labeled = row?.label === undefined || row.label === 'code' || row.label === 'desktop';
    return named && placed && written && labeled;
  }

  /**
   * Builds the procedures a host reads from the rows of the table
   *
   * A reader gets one procedure for each name, the one written for its host
   * before the one written for both. A row that cannot be used is left out
   * and said in the log, since the steps that follow are numbered again.
   *
   * @static
   * @param {'code' | 'desktop'} host - Host of the reader, a row with no host is for both
   * @param {ProcedureRow[]} rows - Rows of type `instruction` of the `observation` table
   * @param {string} [name] - Name of one procedure, every procedure without it
   * @returns {ProcedureEntry[]} Procedures in alphabetical order, each with its preamble and its steps by number
   */
  static get(host: 'code' | 'desktop', rows: ProcedureRow[], name?: string): ProcedureEntry[] {
    const groups = new Map<string, ProcedureRow[]>();
    for (const row of rows) {
      if (!Procedure.isRow(row)) {
        console.error(`A row of the procedure ${String(row?.parent)} was left out, its order or its text is not valid`);
        continue;
      }
      const key = `${row.parent}\u0000${row.label ?? ''}`;
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    const best = new Map<string, ProcedureRow[]>();
    for (const group of groups.values()) {
      const first = group[0];
      if ((first.label !== undefined && first.label !== host) || (name !== undefined && first.parent !== name)) {
        continue;
      }
      if (!best.has(first.parent) || first.label !== undefined) {
        best.set(first.parent, group);
      }
    }
    const entries: ProcedureEntry[] = [];
    for (const group of best.values()) {
      const first = group[0];
      const lines = group.filter((row) => row.ord === 0).map((row) => row.body);
      const ordered = group.filter((row) => row.ord > 0).sort((left, right) => left.ord - right.ord);
      const steps = Object.fromEntries(ordered.map((row, index) => [String(index + 1), row.body]));
      const label = first.label;
      const known = label === 'code' || label === 'desktop';
      const product: Pick<ProcedureEntry, 'product'> = known ? { product: label } : {};
      const preamble: Pick<ProcedureEntry, 'preamble'> = lines.length > 0 ? { preamble: lines } : {};
      entries.push({ ...product, name: first.parent, ...preamble, steps });
    }
    return entries.sort((left, right) => (left.name < right.name ? -1 : 1));
  }
}
