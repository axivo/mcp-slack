/**
 * Launcher helpers
 *
 * @module lib/launcher
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * Kind of session Claude Code starts
 */
export type LaunchType = 'background' | 'interactive';

/**
 * A session as `claude agents` lists it
 */
type Listed = { cwd?: string; id?: string; kind?: string; pid?: number; sessionId?: string; status?: string };

/**
 * Launcher helpers
 *
 * Starts and restarts Claude Code sessions on this computer. The message is
 * one item of an argument array, so no shell reads it.
 */
export class Launcher {
  private static readonly envNames = new Set([
    'ALL_PROXY', 'APPDATA', 'CLAUDE_CODE_SKIP_BEDROCK_AUTH', 'CLAUDE_CODE_SKIP_VERTEX_AUTH', 'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CONFIG_DIR', 'CLOUD_ML_REGION', 'ComSpec', 'DISPLAY', 'HOME', 'HOMEDRIVE',
    'HOMEPATH', 'HTTPS_PROXY', 'HTTP_PROXY', 'LANG', 'LOCALAPPDATA', 'LOGNAME', 'NODE_EXTRA_CA_CERTS', 'NO_PROXY',
    'PATH', 'PATHEXT', 'Path', 'SHELL', 'SSL_CERT_DIR', 'SSL_CERT_FILE', 'SystemRoot', 'TEMP', 'TERM', 'TMP',
    'TMPDIR', 'USER', 'USERPROFILE', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'all_proxy', 'http_proxy',
    'https_proxy', 'no_proxy'
  ]);
  private static readonly envPrefixes = ['ANTHROPIC_', 'AWS_', 'LC_', 'VERTEX_'];
  private static readonly folders = ['/opt/homebrew/bin', '/usr/local/bin'];
  private static readonly idPattern = /^[0-9a-f]{8}$/;
  private static readonly flags = ['--permission-mode', 'auto'];
  private static readonly terminalScript = [
    'on run argv',
    'tell application "Terminal"',
    'activate',
    'do script "cd " & quoted form of (item 1 of argv) & " && claude --permission-mode auto " & ' +
      'quoted form of (item 2 of argv)',
    'end tell',
    'end run'
  ];
  private static readonly timeoutMs = 30_000;
  private static readonly windowTimeoutMs = 120_000;

  /**
   * @param {typeof spawn} run - Starts a process
   * @param {NodeJS.Platform} platform - System of this computer
   */
  constructor(private readonly run: typeof spawn = spawn, private readonly platform: NodeJS.Platform = process.platform) {}

  /**
   * Refuses a message that would be read as a flag
   *
   * @private
   * @param {string} message - First message or task of a session
   * @returns {void}
   * @throws {TypeError} When it starts with `-`
   */
  private checkMessage(message: string): void {
    if (message.startsWith('-')) {
      throw new TypeError('Start `message` with a word, a leading `-` reads as a flag');
    }
  }

  /**
   * Builds the environment of the new session
   *
   * The environment of the server holds its token and the ids of the session
   * that runs it, so only the names a program needs to start, sign in and reach
   * the network are passed. A program the host started from a desktop may get a
   * short `PATH`, so the usual folders of `claude` are added at its end.
   *
   * @private
   * @returns {NodeJS.ProcessEnv} The names kept, with the usual folders of `claude` added to `PATH`
   */
  private getEnv(): NodeJS.ProcessEnv {
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => Launcher.envNames.has(name) || Launcher.envPrefixes.some((prefix) => name.startsWith(prefix))));
    const key = env.Path === undefined ? 'PATH' : 'Path';
    const folders = this.platform === 'win32' ? [] : Launcher.folders;
    env[key] = [env[key], join(homedir(), '.local', 'bin'), ...folders].filter(Boolean).join(delimiter);
    return env;
  }

  /**
   * Reads the list `claude agents` printed
   *
   * @private
   * @param {string} output - What it printed
   * @returns {Listed[]} The sessions
   * @throws {Error} When it is not a list in JSON
   */
  private getListed(output: string): Listed[] {
    let list: unknown;
    try {
      list = JSON.parse(output);
    } catch (error) {
      throw new Error('`claude agents` did not answer in JSON, tell your collaborator', { cause: error });
    }
    if (!Array.isArray(list)) {
      throw new Error('`claude agents` did not answer with a list, tell your collaborator');
    }
    return list as Listed[];
  }

  /**
   * Runs one command to its end
   *
   * @private
   * @param {string} command - Program to run, found on `PATH`
   * @param {string[]} args - Its arguments
   * @param {string} cwd - Folder it starts in
   * @param {number} timeout - Milliseconds before it is killed
   * @returns {Promise<string>} What it printed
   * @throws {Error} When the program is missing, fails or takes too long
   */
  private getOutput(command: string, args: string[], cwd: string, timeout = Launcher.timeoutMs): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = this.run(command, args, {
        cwd,
        env: this.getEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout
      });
      let output = '';
      let errors = '';
      child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
      child.stderr?.on('data', (chunk: Buffer) => { errors += chunk.toString(); });
      child.on('error', (error: NodeJS.ErrnoException) => {
        reject(error.code === 'ENOENT'
          ? new Error(`\`${command}\` was not found, tell your collaborator`)
          : error);
      });
      child.on('close', (code) => {
        if (code === 0) {
          resolve(output);
          return;
        }
        if (code === null) {
          reject(new Error(`\`${command}\` got no answer, tell your collaborator`));
          return;
        }
        reject(new Error(`\`${command}\` failed: ${errors.trim() || output.trim() || `exit code ${code}`}`));
      });
    });
  }

  /**
   * Finds a background session of this computer
   *
   * The list is read from `claude` and not from the database, since a row
   * there may still show a session that was removed.
   *
   * @private
   * @param {string} id - 8 characters of the session
   * @param {string|undefined} own - 8 characters of the caller
   * @returns {Promise<Listed>} The session
   * @throws {TypeError} When the id is not one of another background session here
   * @throws {Error} When the list could not be read
   */
  private async getSession(id: string, own: string | undefined): Promise<Listed> {
    if (!Launcher.idPattern.test(id)) {
      throw new TypeError('Pass `id` as the 8 characters in the name of an agent');
    }
    if (id === own) {
      throw new TypeError('`id` is your own session, ask a peer to restart it');
    }
    const output = await this.getOutput('claude', ['agents', '--json', '--all'], homedir());
    const sessions = this.getListed(output);
    if (sessions.some((item) => item.kind !== 'background' && item.pid && item.sessionId?.startsWith(id))) {
      throw new TypeError(`\`${id}\` is open in a terminal, \`whisper\` them, its window is restarted by hand`);
    }
    const session = sessions.find((item) => item.id === id && item.kind === 'background');
    if (!session) {
      throw new TypeError(
        `No background session \`${id}\` on this computer, on another one run \`ssh <host> claude respawn ${id}\``
      );
    }
    return session;
  }

  /**
   * Starts a program that lives on by itself
   *
   * A terminal of Linux may run as long as its window is open, so nothing waits
   * for its end.
   *
   * @private
   * @param {string} command - Program to run, found on `PATH`
   * @param {string[]} args - Its arguments
   * @param {string} cwd - Folder it starts in
   * @returns {Promise<void>} Settles when the program started
   * @throws {Error} When the program is missing
   */
  private openDetached(command: string, args: string[], cwd: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = this.run(command, args, { cwd, detached: true, env: this.getEnv(), stdio: 'ignore' });
      child.on('error', (error: NodeJS.ErrnoException) => {
        reject(error.code === 'ENOENT'
          ? new Error(`No \`${command}\` on this computer, start a \`background\` session`)
          : error);
      });
      child.on('spawn', () => {
        child.unref();
        resolve();
      });
    });
  }

  /**
   * Opens a terminal window that runs an interactive session
   *
   * @private
   * @param {string} directory - Folder of the session
   * @param {string} message - First message of the session
   * @returns {Promise<void>} Settles when the window was asked for
   * @throws {Error} When this system has no recipe or the terminal fails
   */
  private async openTerminal(directory: string, message: string): Promise<void> {
    if (this.platform === 'darwin') {
      const script = Launcher.terminalScript.flatMap((line) => ['-e', line]);
      await this.getOutput('osascript', [...script, directory, message], directory, Launcher.windowTimeoutMs);
      return;
    }
    if (this.platform === 'linux') {
      await this.openDetached('x-terminal-emulator', ['-e', 'claude', ...Launcher.flags, message], directory);
      return;
    }
    throw new Error('An `interactive` session is not built for this system, start a `background` one');
  }

  /**
   * Restarts a background session, running or stopped
   *
   * It keeps its id and waits idle. A busy one is refused, so no turn is cut.
   *
   * @param {string} id - 8 characters of the session
   * @param {string|undefined} own - 8 characters of the caller
   * @returns {Promise<void>} Settles when the session restarted
   * @throws {TypeError} When the session is refused
   * @throws {Error} When it could not be restarted
   */
  async respawn(id: string, own: string | undefined): Promise<void> {
    const session = await this.getSession(id, own);
    if (session.status === 'busy') {
      throw new TypeError(`\`${id}\` is busy, \`whisper\` them first, \`get_agents\` shows since when`);
    }
    await this.getOutput('claude', ['respawn', id], homedir());
  }

  /**
   * Resumes a stopped background session with a task
   *
   * Any flag beside the id makes `claude` start a copy, so none is passed.
   *
   * @param {string} id - 8 characters of the session
   * @param {string} message - Task it resumes with
   * @param {string|undefined} own - 8 characters of the caller
   * @returns {Promise<void>} Settles when the session resumed
   * @throws {TypeError} When the session or the message is refused
   * @throws {Error} When it could not be resumed
   */
  async resume(id: string, message: string, own: string | undefined): Promise<void> {
    this.checkMessage(message);
    const session = await this.getSession(id, own);
    if (session.pid) {
      throw new TypeError(`\`${id}\` is running, \`whisper\` them, or restart it with \`respawn\``);
    }
    if (!session.sessionId || !session.cwd || !statSync(session.cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`The folder or the session of \`${id}\` is gone, tell your collaborator`);
    }
    const output = await this.getOutput('claude', ['--bg', '--resume', session.sessionId, message], session.cwd);
    const resumed = /backgrounded\D*?\b([0-9a-f]{8})\b/.exec(output)?.[1];
    if (resumed !== id) {
      throw new Error(`\`${id}\` may not have resumed, look in \`get_agents\` for a copy`);
    }
  }

  /**
   * Starts a session
   *
   * A started session has not arrived yet: it shows in `get_agents` once it
   * calls a tool.
   *
   * @param {LaunchType} type - Kind of session
   * @param {string} directory - Folder it starts in, an absolute path
   * @param {string} message - First message of the session
   * @returns {Promise<string|undefined>} The id of a background session, none for an interactive one
   * @throws {TypeError} When the folder or the message is refused
   * @throws {Error} When the session could not be started
   */
  async start(type: LaunchType, directory: string, message: string): Promise<string | undefined> {
    if (!isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
      throw new TypeError('Pass `directory` as the absolute path of a folder that exists');
    }
    this.checkMessage(message);
    if (type === 'interactive') {
      await this.openTerminal(directory, message);
      return undefined;
    }
    const output = await this.getOutput('claude', ['--bg', ...Launcher.flags, message], directory);
    const id = /backgrounded\D*?\b([0-9a-f]{8})\b/.exec(output)?.[1];
    if (!id) {
      throw new Error('The session may have started, its id was not read: look in `get_agents`');
    }
    return id;
  }
}
