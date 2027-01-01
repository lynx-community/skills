// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { Command } from 'commander';
import {
  createLynxStartupReminder,
  DEFAULT_LYNX_LLMS_URL,
} from '../startup-reminder.ts';

const program = new Command();

program
  .allowUnknownOption()
  .option('--hook <type>', 'The hook event type')
  .option('--write-antigravity-rules <file>', 'Write Antigravity rules file')
  .action(async (options) => {
    const llmsUrl = process.env['LYNX_LLMS_URL'] ?? DEFAULT_LYNX_LLMS_URL;
    if (typeof options.writeAntigravityRules === 'string') {
      const target = resolve(process.cwd(), options.writeAntigravityRules);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, `${createLynxStartupReminder({ llmsUrl })}\n`);
      return;
    }

    if (options.hook === 'SessionStart') {
      const output = {
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: createLynxStartupReminder({ llmsUrl }),
        },
      };

      console.log(JSON.stringify(output, null, 2));
    }
  });

await program.parseAsync(process.argv);
