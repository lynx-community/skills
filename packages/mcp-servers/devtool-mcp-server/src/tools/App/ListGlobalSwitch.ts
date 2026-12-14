// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { listGlobalSwitches } from '@lynx-js/devtool-connector/_internal/command';
import { clientId } from '../../schema/index.ts';
import { defineTool } from '../defineTool.ts';

export const ListGlobalSwitch = /*#__PURE__*/ defineTool({
  name: 'App_listGlobalSwitch',
  description: 'List all global switch states by querying each supported key.',
  schema: {
    clientId,
  },
  annotations: {
    readOnlyHint: true,
  },
  async handler({ params, extra }, response, context) {
    const switches = await listGlobalSwitches(
      context.connector(),
      params.clientId,
      { signal: extra.signal },
    );
    response.appendLines(JSON.stringify({ switches }, null, 2));
  },
});
