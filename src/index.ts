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
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client } from './server/client.js';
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
  const client = new Client(botToken, teamId, process.env.SLACK_CHANNEL_IDS, process.env.SLACK_FILES_DIR);
  const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
  const appToken = process.env.SLACK_APP_TOKEN;
  let inbox: Inbox | undefined;
  let pushed = false;
  if (appToken) {
    const stateDir = process.env.SLACK_STATE_DIR || join(homedir(), '.mcp-slack', teamId);
    const listener = new Listener({
      appToken,
      channelIds: process.env.SLACK_CHANNEL_IDS,
      getName: (userId) => client.getUserName(userId),
      getSignature: (text) => client.getSignature(text),
      getStatusLine: (text) => client.getStatusLine(text),
      notifyFrom: process.env.SLACK_NOTIFY_FROM,
      stateDir
    });
    const push = process.env.SLACK_PUSH_NOTIFICATIONS === 'true' ? process.env.CLAUDE_CODE_MESSAGING_SOCKET : undefined;
    const interval = Number(process.env.SLACK_PUSH_NOTIFICATIONS_INTERVAL || 60000);
    try {
      listener.start();
      inbox = new Inbox(stateDir, sessionId, push, Number.isFinite(interval) ? interval : 60000);
      inbox.start();
      pushed = push !== undefined && sessionId !== undefined;
      const stop = () => {
        listener.stop();
        inbox?.stop();
        process.exit(0);
      };
      process.stdin.on('close', stop);
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    } catch (error) {
      listener.stop();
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
