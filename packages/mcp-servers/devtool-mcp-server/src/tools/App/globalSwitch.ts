// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { GLOBAL_SWITCH_KEYS } from '@lynx-js/devtool-connector';
import * as z from 'zod';

export { GLOBAL_SWITCH_KEYS };

export const globalSwitchKeySchema = z
  .enum(GLOBAL_SWITCH_KEYS)
  .describe('Global switch key');
