/**
 * Embedding function helpers
 *
 * @module lib/embed
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Embedding function helpers
 *
 * Adds the embedding function to a Supabase folder, so a database
 * administrator copies and edits no file by hand, and finds the address it
 * answers on. Stateless static methods, no instance required.
 *
 * @class Embed
 */
export class Embed {
  private static readonly localPattern = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d+(\.\d+){0,2}$/;

  /**
   * Gives the address the function answers on for a database
   *
   * A Supabase project names it in the host of its database, or in the user
   * of its pooler. A host of this computer or of a private network is taken
   * for a local stack, whose functions answer on port 54321. No address is
   * guessed for any other host, since a question would go there unasked.
   *
   * @static
   * @param {string} host - Database host
   * @param {string} user - Database user
   * @returns {string | undefined} Address of the `embed` function, `undefined` when the host names none
   */
  static getAddress(host: string, user: string): string | undefined {
    const hosted = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(host)?.[1];
    const pooled = host.endsWith('.pooler.supabase.com') ? user.split('.')[1] : undefined;
    const project = hosted ?? pooled;
    if (project) {
      return `https://${project}.supabase.co/functions/v1/embed`;
    }
    const local = host === 'localhost' || host.endsWith('.local') || Embed.localPattern.test(host);
    return local ? `http://${host}:54321/functions/v1/embed` : undefined;
  }

  /**
   * Gives a Supabase config that lets the function check its own caller
   *
   * The word the server sends is not a JWT, so the function is served with
   * `verify_jwt` off. A config that names the function is left as it is.
   *
   * @static
   * @param {string} config - Content of `config.jsonc` or `config.toml`
   * @param {boolean} toml - Whether it is the `toml` one
   * @returns {string} Content with the function declared
   * @throws {Error} When a `jsonc` config has no `project_id` line to add after
   */
  static getConfig(config: string, toml: boolean): string {
    if (toml) {
      return /^\s*\[functions\.embed\]/m.test(config) ? config : `${config}\n[functions.embed]\nverify_jwt = false\n`;
    }
    if (/^\s*"embed"\s*:/m.test(config) || /^\s*"functions"\s*:\s*\{\s*"embed"/m.test(config)) {
      return config;
    }
    const entry = '"embed": { "verify_jwt": false }';
    const functions = /^\s*"functions"\s*:\s*\{/m;
    if (functions.test(config)) {
      return config.replace(functions, (found) => `${found}\n    ${entry},`);
    }
    const project = /^(\s*)"project_id"\s*:[^\n]*$/m;
    if (!project.test(config)) {
      throw new Error('The config has no `project_id` line, is it the one `supabase init` made?');
    }
    return config.replace(project, (line, indent: string) => `${line}\n${indent}"functions": { ${entry} },`);
  }

  /**
   * Reads the version of `postgres` a manifest holds
   *
   * @static
   * @param {string} manifest - Text of the `package.json` of this package
   * @returns {string} The version without its range sign, like `4.3.0`
   * @throws {Error} When the manifest names no version of `postgres`
   */
  static getPostgres(manifest: string): string {
    const found = /^\D*(\d+\.\d+\.\d+)$/.exec(String(JSON.parse(manifest).dependencies?.postgres ?? ''));
    if (!found) {
      throw new Error('The `package.json` names no version of `postgres`');
    }
    return found[1];
  }

  /**
   * Copies the function into the Supabase folder of a working folder
   *
   * The function is copied to `functions/embed`, and the config declares it.
   * Deno reads no `package.json`, so a `deno.json` beside the function says
   * which `postgres` the bare import of the function means: the version this
   * package holds, so the manifest is the one source of it. The copy also
   * gets the name of the database, which the function cannot read from the
   * settings file, so nobody sets it a second time.
   *
   * @static
   * @param {string} workdir - Folder that holds the `supabase` folder, as `SUPABASE_WORKDIR` names it
   * @param {string} source - The function of this package
   * @param {string} postgres - Version of `postgres` this package holds, like `4.3.0`
   * @param {string} database - Name of the database of the workspace
   * @returns {string} What was done and what comes next
   * @throws {Error} When the folder holds no Supabase config, or the function has no line for the name
   */
  static install(workdir: string, source: string, postgres: string, database: string): string {
    const folder = join(workdir, 'supabase');
    const name = ['config.jsonc', 'config.toml'].find((file) => existsSync(join(folder, file)));
    if (!name) {
      throw new Error(`No Supabase config in ${folder}, run \`supabase init\` first`);
    }
    const path = join(folder, name);
    const config = Embed.getConfig(readFileSync(path, 'utf8'), name.endsWith('.toml'));
    const target = join(folder, 'functions', 'embed', 'index.ts');
    const line = /^const database = '';$/m;
    const code = readFileSync(source, 'utf8');
    if (!line.test(code)) {
      throw new Error('The function has no line for the name of the database');
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, code.replace(line, () => `const database = ${JSON.stringify(database)};`));
    const deno = join(dirname(target), 'deno.json');
    const kept = existsSync(deno) ? JSON.parse(readFileSync(deno, 'utf8')) : {};
    const imports = { ...kept, imports: { ...kept.imports, postgres: `npm:postgres@${postgres}` } };
    writeFileSync(deno, `${JSON.stringify(imports, null, 2)}\n`);
    writeFileSync(path, config);
    return `Added \`embed\` to ${folder}, for the database '${database}'. ` +
      'Now run `supabase start`, or `supabase stop` and `supabase start` if it runs.';
  }
}
