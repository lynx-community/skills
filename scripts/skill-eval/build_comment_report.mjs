// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

async function main() {
  const argv = process.argv.slice(2);
  const { values: args } = parseArgs({
    args: argv[0] === '--' ? argv.slice(1) : argv,
    options: {
      'definition-report': { type: 'string' },
      'task-report-dir': { type: 'string' },
      'task-error-file': { type: 'string' },
      'task-skip-file': { type: 'string' },
      'trigger-error-file': { type: 'string' },
      'trigger-skip-file': { type: 'string' },
      output: { type: 'string' },
    },
  });
  const definitionReportPath = resolveRequired(
    args['definition-report'],
    '--definition-report',
  );
  const outputPath = resolveRequired(args.output, '--output');
  const taskReportDir = resolve(args['task-report-dir'] ?? dirname(outputPath));
  const taskErrorFile = args['task-error-file']
    ? resolve(args['task-error-file'])
    : undefined;
  const taskSkipFile = args['task-skip-file']
    ? resolve(args['task-skip-file'])
    : undefined;
  const triggerErrorFile = args['trigger-error-file']
    ? resolve(args['trigger-error-file'])
    : undefined;
  const triggerSkipFile = args['trigger-skip-file']
    ? resolve(args['trigger-skip-file'])
    : undefined;

  const definitionReport = await readJson(definitionReportPath);
  if (definitionReport.kind !== 'skill_eval_definition') {
    throw new Error(
      `${definitionReportPath} must contain a skill_eval_definition report.`,
    );
  }

  const onlineReports = await readOnlineReports(taskReportDir);

  const report = {
    reports: [definitionReport, ...onlineReports],
    task_error: taskErrorFile && existsSync(taskErrorFile)
      ? (await readFile(taskErrorFile, 'utf8')).trim()
      : undefined,
    task_skip: taskSkipFile && existsSync(taskSkipFile)
      ? (await readFile(taskSkipFile, 'utf8')).trim()
      : undefined,
    trigger_error: triggerErrorFile && existsSync(triggerErrorFile)
      ? (await readFile(triggerErrorFile, 'utf8')).trim()
      : undefined,
    trigger_skip: triggerSkipFile && existsSync(triggerSkipFile)
      ? (await readFile(triggerSkipFile, 'utf8')).trim()
      : undefined,
  };
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);

  console.info(
    `[skill-eval] comment_report=${outputPath} definition=1 online=${onlineReports.length}`,
  );
}

function resolveRequired(value, name) {
  if (!value) throw new Error(`Missing required argument ${name}.`);
  return resolve(value);
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function readOnlineReports(root) {
  if (!existsSync(root)) return [];

  const reports = [];
  for (
    const entry of await readdir(root, { recursive: true, withFileTypes: true })
  ) {
    if (
      !entry.isFile()
      || (entry.name !== 'task-online-report.json'
        && entry.name !== 'trigger-online-report.json')
    ) continue;
    const report = await readJson(join(entry.parentPath, entry.name));
    if (report.kind === 'task_eval' || report.kind === 'trigger_eval') {
      reports.push(report);
    }
  }
  return reports.sort((left, right) =>
    stringValue(left.skill_name).localeCompare(stringValue(right.skill_name))
  );
}

function stringValue(value) {
  return typeof value === 'string' ? value.trim() : '';
}
