#!/usr/bin/env node
// npx entry point. stdout is the MCP JSON-RPC channel (AD-12): this file never writes to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const nodeVer = process.env.CARDLOOM_TEST_NODE_VERSION ?? process.versions.node;
const major = Number(String(nodeVer).split('.')[0]);
if (!Number.isFinite(major) || major < 22) {
  console.error(
    `[cardloom-mcp] Node >= 22 is required (found v${nodeVer}). Switch your PATH or nvm default to Node 22+ and try again.`,
  );
  process.exit(1);
}

const USAGE = [
  'Usage: cardloom-mcp                start the MCP server on stdio',
  '       cardloom-mcp doctor         check the store and index',
  '       cardloom-mcp triage         list drafts with the cards to compare them with',
  '       cardloom-mcp report         show what the store did in the last days (--days <n>, --json)',
  '       cardloom-mcp reconfirm      re-confirm old verified cards (--stale lists them, --confirm <id>@<hash> applies)',
  '       cardloom-mcp gaps           show how searches ended and what found no answer (needs CARDLOOM_TELEMETRY=local; --json)',
  '       cardloom-mcp upgrade-check  list cards affected by a version change (--to <tech>@<version>)',
  '       cardloom-mcp context        print the verified cards of this project for a SessionStart hook (--project <key>, --max-cards, --max-estimated-tokens)',
  '       cardloom-mcp install        register the server and instructions with the agent CLIs found (plan; --yes applies; --hooks adds the SessionStart hook)',
].join('\n');

// Unknown arguments must not start the server (or create ~/.cardloom): print usage to stderr only.
const arg = process.argv[2];
if (arg !== undefined && arg !== 'doctor' && arg !== 'triage' && arg !== 'report' && arg !== 'upgrade-check' && arg !== 'reconfirm' && arg !== 'gaps' && arg !== 'context' && arg !== 'install') {
  console.error(USAGE);
  process.exit(arg === '--help' || arg === '-h' ? 0 : 1);
}

// install talks to the agent CLIs and edits their instruction files, not the store: it runs before the env
// defaults below and never creates ~/.cardloom (a CLI: stdout is fine).
if (arg === 'install') {
  try {
    const { runInstall, parseInstallArgs, createCommandRunner, INSTALL_USAGE } = await import('../dist/cli/install.js');
    const args = parseInstallArgs(process.argv.slice(3));
    if (args === null) {
      console.error(INSTALL_USAGE);
      process.exitCode = 1;
    } else if (args.help) {
      console.log(INSTALL_USAGE);
    } else {
      const env = {
        pathDirs: (process.env.PATH ?? '').split(path.delimiter),
        home: os.homedir(),
        codexHome: process.env.CODEX_HOME?.trim() ? process.env.CODEX_HOME : undefined,
      };
      const { lines, exitCode } = await runInstall(env, args, createCommandRunner(), fs);
      (exitCode === 0 ? console.log : console.error)(lines.join('\n'));
      process.exitCode = exitCode;
    }
  } catch (err) {
    console.error('[install] failed:', err);
    process.exitCode = 1;
  }
} else {
  const { resolveLauncherEnv } = await import('../dist/cli/launcher-env.js');
  const resolved = resolveLauncherEnv(process.env, os.homedir());
  for (const [key, value] of Object.entries(resolved)) {
    const current = process.env[key];
    if (current === undefined || current.trim() === '') process.env[key] = value;
  }

  if (arg === 'doctor') {
    // doctor's own isMain guard is false when imported, so run it explicitly (a CLI: stdout is fine).
    try {
      const { runDoctor, formatDoctorReport, parseDoctorArgs, DOCTOR_USAGE } = await import('../dist/cli/doctor.js');
      const args = parseDoctorArgs(process.argv.slice(3));
      if (args === null) {
        console.error(DOCTOR_USAGE);
        process.exitCode = 1;
      } else if (args.help) {
        console.log(DOCTOR_USAGE);
      } else {
        const report = await runDoctor(process.env.KNOWLEDGE_STORE_PATH, process.env.INDEX_DB_PATH);
        console.log(formatDoctorReport(report));
      }
    } catch (err) {
      console.error('[doctor] failed:', err);
      process.exitCode = 1;
    }
  } else if (arg === 'triage') {
    try {
      const { runTriage, parseTriageArgs, TRIAGE_USAGE } = await import('../dist/cli/triage-drafts.js');
      const args = parseTriageArgs(process.argv.slice(3));
      if (args === null) {
        console.error(TRIAGE_USAGE);
        process.exitCode = 1;
      } else if (args.help) {
        console.log(TRIAGE_USAGE);
      } else {
        console.log(await runTriage(process.env.KNOWLEDGE_STORE_PATH, args));
      }
    } catch (err) {
      console.error('[triage] failed:', err);
      process.exitCode = 1;
    }
  } else if (arg === 'report') {
    try {
      const { runReport, parseReportArgs, REPORT_USAGE } = await import('../dist/cli/report.js');
      const args = parseReportArgs(process.argv.slice(3));
      if (args === null) {
        console.error(REPORT_USAGE);
        process.exitCode = 1;
      } else if (args.help) {
        console.log(REPORT_USAGE);
      } else {
        console.log(await runReport(process.env.KNOWLEDGE_STORE_PATH, args));
      }
    } catch (err) {
      console.error('[report] failed:', err);
      process.exitCode = 1;
    }
  } else if (arg === 'reconfirm') {
    try {
      const { runReconfirmCommand, parseReconfirmArgs, RECONFIRM_USAGE } = await import('../dist/cli/reconfirm.js');
      const args = parseReconfirmArgs(process.argv.slice(3));
      if (args === null) {
        console.error(RECONFIRM_USAGE);
        process.exitCode = 1;
      } else if ('help' in args) {
        console.log(RECONFIRM_USAGE);
      } else {
        const { stdout, stderr, exitCode } = await runReconfirmCommand(process.env.KNOWLEDGE_STORE_PATH, process.env.INDEX_DB_PATH, args);
        if (stdout !== '') console.log(stdout);
        if (stderr !== '') console.error(stderr);
        process.exitCode = exitCode;
      }
    } catch (err) {
      console.error('[reconfirm] failed:', err);
      process.exitCode = 1;
    }
  } else if (arg === 'gaps') {
    try {
      const { runGapsCommand, parseGapsArgs, GAPS_USAGE } = await import('../dist/cli/gaps.js');
      const args = parseGapsArgs(process.argv.slice(3));
      if (args === null) {
        console.error(GAPS_USAGE);
        process.exitCode = 1;
      } else if (args.help) {
        console.log(GAPS_USAGE);
      } else {
        console.log(runGapsCommand(args));
      }
    } catch (err) {
      console.error('[gaps] failed:', err);
      process.exitCode = 1;
    }
  } else if (arg === 'context') {
    // A SessionStart hook runs this: it only reads the existing index and prints nothing when anything is missing.
    try {
      const { runContext, parseContextArgs, CONTEXT_USAGE } = await import('../dist/cli/context.js');
      const args = parseContextArgs(process.argv.slice(3));
      if (args === null) {
        console.error(CONTEXT_USAGE);
        process.exitCode = 1;
      } else if (args.help) {
        console.log(CONTEXT_USAGE);
      } else {
        const { stdout, exitCode } = await runContext(process.env, process.cwd(), args);
        if (stdout !== '') console.log(stdout);
        process.exitCode = exitCode;
      }
    } catch {
      // a hook never breaks the session
    }
  } else if (arg === 'upgrade-check') {
    try {
      const { runUpgradeCheckCommand, parseUpgradeCheckArgs, UPGRADE_CHECK_USAGE } = await import('../dist/cli/upgrade-check.js');
      const args = parseUpgradeCheckArgs(process.argv.slice(3));
      if (args === null) {
        console.error(UPGRADE_CHECK_USAGE);
        process.exitCode = 1;
      } else if (args.help) {
        console.log(UPGRADE_CHECK_USAGE);
      } else {
        const { stdout, stderr, exitCode } = await runUpgradeCheckCommand(process.env.KNOWLEDGE_STORE_PATH, process.cwd(), args);
        if (stdout !== '') console.log(stdout);
        if (stderr !== '') console.error(stderr);
        process.exitCode = exitCode;
      }
    } catch (err) {
      console.error('[upgrade-check] failed:', err);
      process.exitCode = 1;
    }
  } else {
    await import('../dist/index.js');
  }
}
