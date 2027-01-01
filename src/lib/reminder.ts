/**
 * Reminder helpers
 *
 * @module lib/reminder
 * @author AXIVO
 * @license BSD-3-Clause
 */

/** A reminder, in the shape of a procedure: what is true, then what to do */
export type Reminder = { metrics: Record<string, string>; preamble: string[]; steps: Record<string, string> };

/**
 * The words of a reminder to an agent
 *
 * Built after a refused call, a long post or a read, from rows of
 * `observation`, with no database and no Slack.
 *
 * @class Reminders
 */
export class Reminders {
  private static readonly labels: Record<string, string> = {
    cant_update_message: 'not_yours',
    free_teams_cannot_create_standalone_canvases: 'free_plan',
    not_in_channel: 'not_in_channel',
    not_supported_free_team: 'free_plan',
    restricted_action: 'restricted',
    team_tier_cannot_create_channel_canvases: 'free_plan'
  };

  /**
   * Builds the reminder of one label from its rows
   *
   * A row with `ord` 0 is a line of the preamble, any other is a step. A
   * `{{metric.name}}` is filled from the metrics, which are returned with the
   * reminder, and a row that names a metric not given is left out. The steps
   * are sorted by `ord` and numbered by their place, so a step left out
   * leaves no gap. The shape is the one of a reminder of `mcp-ccp`.
   *
   * @static
   * @param {Array<{ body: string; ord: number }>} rows - Rows of the label, in order
   * @param {Record<string, string>} [metrics] - Values of this case, by name
   * @returns {Reminder | undefined} Reminder, `undefined` when there are no rows
   */
  static build(rows: { body: string; ord: number }[], metrics: Record<string, string> = {}): Reminder | undefined {
    const metric = (whole: string, name: string): string => (Object.hasOwn(metrics, name) ? metrics[name] : whole);
    const fill = (body: string): string => body.replace(/\{\{metric\.(\w+)\}\}/g, metric);
    const rendered = rows.map((row) => ({ body: fill(row.body), ord: row.ord }));
    const filled = rendered.filter((row) => !/\{\{[\w.]+\}\}/.test(row.body));
    if (filled.length === 0) {
      return undefined;
    }
    const ordered = filled.filter((row) => row.ord > 0).sort((left, right) => left.ord - right.ord);
    return {
      metrics,
      preamble: filled.filter((row) => row.ord === 0).map((row) => row.body),
      steps: Object.fromEntries(ordered.map((row, index) => [String(index + 1), row.body]))
    };
  }

  /**
   * Gives the label of the reminder for a refusal of Slack
   *
   * @static
   * @param {string} code - Error code of a Slack answer
   * @returns {string | undefined} Label, `undefined` for a code with no reminder
   */
  static getLabel(code: string): string | undefined {
    return Object.hasOwn(Reminders.labels, code) ? Reminders.labels[code] : undefined;
  }

  /**
   * Writes a reminder as text, for the message of an error
   *
   * @static
   * @param {Reminder} reminder - Reminder to write
   * @returns {string} The preamble lines, then the numbered steps
   */
  static getText(reminder: Reminder): string {
    const steps = Object.entries(reminder.steps).map(([number, body]) => `${number}. ${body}`);
    return [...reminder.preamble, ...steps].join('\n');
  }

  /**
   * Joins reminders into one, the preamble lines and then the steps of each in
   * turn, the steps numbered again from 1
   *
   * @static
   * @param {Reminder[]} reminders - Reminders to join, in the order to read them
   * @returns {Reminder | undefined} One reminder, `undefined` when there are none
   */
  static merge(reminders: Reminder[]): Reminder | undefined {
    if (reminders.length === 0) {
      return undefined;
    }
    return {
      metrics: Object.assign({}, ...reminders.map((reminder) => reminder.metrics)),
      preamble: [...new Set(reminders.flatMap((reminder) => reminder.preamble))],
      steps: Object.fromEntries(
        reminders.flatMap((reminder) => Object.values(reminder.steps)).map((body, index) => [String(index + 1), body])
      )
    };
  }
}
