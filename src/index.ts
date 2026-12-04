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
import { Signature } from './lib/signature.js';
import { Status } from './lib/status.js';
import { Client } from './server/client.js';
import { Config } from './server/config.js';
import { Inbox } from './server/inbox.js';
import { Listener } from './server/listener.js';
import { Mcp } from './server/mcp.js';

/**
 * Main entry point for the Slack MCP Server
 *
 * Validates the environment, builds the client, loads the skills and serves the MCP server
 * over stdio for both the 2025-era and the 2026-07-28 protocol revisions.
 *
 * @async
 * @function main
 * @returns {Promise<void>}
 * @throws {Error} When server initialization fails
 */
async function main(): Promise<void> {
  process.on('uncaughtException', (error: NodeJS.ErrnoException) => {
    if (error.message.includes('EPIPE') || error.code === 'EPIPE') {
      process.exit(0);
    }
    console.error('Fatal error:', error);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason, promise) => {
    if (reason instanceof Error && ((reason as NodeJS.ErrnoException).code === 'EPIPE' || reason.message.includes('EPIPE'))) {
      process.exit(0);
    }
    console.error('Unhandled rejection at:', promise, 'reason:', reason);
  });
  const botToken = process.env.SLACK_BOT_TOKEN;
  const teamId = process.env.SLACK_TEAM_ID;
  if (!botToken || !teamId) {
    console.error('Please set SLACK_BOT_TOKEN and SLACK_TEAM_ID environment variables');
    process.exit(1);
  }
  const client = new Client(botToken, teamId, Config.load(process.env.SLACK_CONFIG_PATH), process.env.SLACK_DB_OPTIONS, process.env.SLACK_CHANNEL_IDS, process.env.SLACK_FILES_DIR);
  try {
    Status.load(await client.getStatuses());
  } catch (error) {
    console.error('Statuses not loaded, a post shows no status until the database answers:', error instanceof Error ? error.message : error);
  }
  const holder = randomUUID();
  const sessionId = client.detectSessionId() || undefined;
  const appToken = process.env.SLACK_APP_TOKEN;
  let inbox: Inbox | undefined;
  let pushed = false;
  if (appToken) {
    const lease = `listener:${Mcp.getMachineId() ?? 'unknown'}`;
    const listener = new Listener({
      appToken,
      channelIds: process.env.SLACK_CHANNEL_IDS,
      getMissed: (channelId, threadTs, oldest) => client.getMissed(channelId, threadTs, oldest),
      getName: (userId) => client.getUserName(userId),
      getNamed: (username, botId) => client.getNamed(username, botId),
      getSignature: (text) => Signature.getSignature(text),
      getStatusLine: (text) => Signature.getStatusLine(text),
      notifyFrom: process.env.SLACK_NOTIFY_FROM,
      relay: {
        lease: () => client.getLease(teamId, lease, holder, 30),
        plan: () => client.getScans(teamId, holder),
        prune: () => client.deleteEvents(teamId).then(() => client.deleteFollows()),
        release: () => client.setLease(teamId, lease, holder),
        scanned: (channel, threadTs, ts) => client.setScan(teamId, channel, threadTs, ts),
        set: (record) => client.setEvent(teamId, record)
      }
    });
    const push = process.env.SLACK_PUSH_NOTIFICATIONS === 'true' ? process.env.CLAUDE_CODE_MESSAGING_SOCKET : undefined;
    const interval = Number(process.env.SLACK_PUSH_NOTIFICATIONS_INTERVAL || 60000);
    client.getStatus().catch(() => undefined);
    try {
      listener.start();
      inbox = new Inbox(client, process.env.SLACK_NOTIFY_FROM, sessionId, push, Number.isFinite(interval) ? interval : 60000);
      inbox.start();
      pushed = push !== undefined && sessionId !== undefined;
      const stop = () => {
        inbox?.stop();
        listener.stop().then(() => client.stop()).catch(() => undefined).finally(() => process.exit(0));
      };
      process.stdin.on('close', stop);
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    } catch (error) {
      listener.stop().catch(() => undefined);
      inbox = undefined;
      console.error('Notifications are off:', error instanceof Error ? error.message : error);
    }
  }
  const mcp = new Mcp(client, process.env.CLAUDECODE ? 'code' : 'desktop', sessionId, inbox, pushed);
  await mcp.loadSkills();
  serveStdio(() => mcp.createServer());
}

main().catch((error) => {
  console.error('Fatal error in main():', error);
  process.exit(1);
});
