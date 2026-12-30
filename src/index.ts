#!/usr/bin/env node
/**
 * Slack MCP Server Entry Point
 *
 * Main entry point for the Slack MCP server application. Handles
 * environment validation, server initialization and stdio serving.
 *
 * @module index
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Embed } from './lib/embed.js';
import { Failure } from './lib/failure.js';
import { Settings } from './lib/settings.js';
import { Client } from './server/client.js';
import { Config } from './server/config.js';
import { Inbox } from './server/inbox.js';
import { Listener } from './server/listener.js';
import { Mcp } from './server/mcp.js';
import { Watcher } from './server/watcher.js';

/**
 * Main entry point for the Slack MCP Server
 *
 * Validates the environment, builds the client, loads the skills and
 * serves the MCP server over stdio for both the 2025-era and the 2026-07-28
 * protocol revisions.
 *
 * @async
 * @function main
 * @returns {Promise<void>}
 * @throws {Error} When server initialization fails
 */
async function main(): Promise<void> {
  if (process.argv[2] === 'embed') {
    const source = fileURLToPath(new URL('../supabase/functions/embed/index.ts', import.meta.url));
    const manifest = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const workdir = process.env.SUPABASE_WORKDIR || process.cwd();
    const database = Config.load(process.env.SLACK_CONFIG_PATH).getDatabase().name;
    console.log(Embed.install(workdir, source, Embed.getPostgres(manifest), database));
    return;
  }
  process.on('uncaughtException', (error) => {
    if (Failure.isPipeClosed(error)) {
      process.exit(0);
    }
    console.error('Fatal error:', error);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason, promise) => {
    if (Failure.isPipeClosed(reason)) {
      process.exit(0);
    }
    console.error('Unhandled rejection at:', promise, 'reason:', reason);
  });
  const environment = Object.fromEntries(
    Settings.getNames()
      .map((name) => [name, process.env[name] ?? ''])
      .filter(([, value]) => value)
  );
  const client = new Client(
    environment.SLACK_BOT_TOKEN ?? '',
    environment.SLACK_TEAM_ID ?? '',
    Config.load(process.env.SLACK_CONFIG_PATH),
    process.env.SLACK_DB_OPTIONS,
    environment.SLACK_CHANNEL_IDS,
    process.env.SLACK_FILES_DIR
  );
  const settings = await client.loadSettings(environment);
  const teamId = settings.SLACK_TEAM_ID.value ?? '';
  const unset = Settings.getUnset(settings);
  if (unset) {
    console.error(unset);
  }
  const holder = randomUUID();
  const sessionId = client.detectSessionId() || undefined;
  const appToken = unset ? undefined : settings.SLACK_APP_TOKEN.value;
  let inbox: Inbox | undefined;
  let watcher: Watcher | undefined;
  let pushed = false;
  if (appToken) {
    const lease = `listener:${Mcp.getMachineId()}`;
    const listener = new Listener({
      appToken: () => client.getAppToken(),
      channelIds: settings.SLACK_CHANNEL_IDS.value,
      getBotId: () => client.getBotUserId(),
      getCalled: (names) => client.getCalled(names),
      getMissedMessages: (channelId, threadTs, oldest) => client.getMissedMessages(channelId, threadTs, oldest),
      getName: (userId) => client.getUserName(userId),
      getNamed: (username, botId) => client.getNamed(username, botId),
      getPost: (channelId, ts) => client.getPostAt(channelId, ts),
      getReadBy: (channelId, threadTs, ts) => client.getReadBy(channelId, threadTs, ts),
      getUploadNames: (fileIds) => client.getUploadNames(fileIds),
      loadNamed: (messages) => client.loadNamed(messages),
      notifyFrom: settings.SLACK_NOTIFY_FROM.value,
      relay: {
        lease: () => client.getLease(teamId, lease, holder, 30),
        plan: () => client.getScans(teamId, holder),
        release: () => client.setLease(teamId, lease, holder),
        scanned: (channel, threadTs, ts) => client.setScan(teamId, channel, threadTs, ts),
        set: (record) => client.setEvent(teamId, record)
      }
    });
    const pushing = settings.SLACK_PUSH_NOTIFICATIONS.value === 'true';
    const push = pushing ? process.env.CLAUDE_CODE_MESSAGING_SOCKET : undefined;
    const interval = Number(settings.SLACK_PUSH_NOTIFICATIONS_INTERVAL.value || 60000);
    client.getStatus().catch((error) => {
      console.error('Status not read:', Failure.getReason(error));
    });
    try {
      listener.start();
      inbox = new Inbox(client, settings.SLACK_NOTIFY_FROM.value, sessionId, push, interval);
      if (process.env.CLAUDECODE && sessionId) {
        watcher = new Watcher(client, sessionId, { gapMs: interval });
        watcher.start();
      }
      pushed = push !== undefined && sessionId !== undefined;
      const stop = () => {
        watcher?.stop();
        inbox?.stop();
        listener.stop()
          .then(() => client.stop())
          .catch((error) => console.error('Server did not stop cleanly:', Failure.getReason(error)))
          .finally(() => process.exit(0));
      };
      process.stdin.on('close', stop);
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    } catch (error) {
      listener.stop().catch((failure) => console.error('Listener did not stop:', Failure.getReason(failure)));
      watcher?.stop();
      watcher = undefined;
      inbox?.stop();
      inbox = undefined;
      console.error('Notifications are off:', Failure.getReason(error));
    }
  }
  const mcp = new Mcp(
    client,
    process.env.CLAUDECODE ? 'code' : 'desktop',
    sessionId,
    inbox,
    pushed,
    undefined,
    settings.SLACK_POST_NUDGE.value
  );
  await mcp.loadRows();
  inbox?.start();
  await mcp.loadSkills();
  serveStdio(() => mcp.createServer());
}

main().catch((error) => {
  console.error('Fatal error in main():', error);
  process.exit(1);
});
