// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Connector } from '@lynx-js/devtool-connector';
import type { Layer } from 'effect';
import type { McpConnectorService } from './effect/services.ts';
import type { Context } from './tools/defineTool.ts';

export class McpContext<ConnectorType extends Connector = Connector>
  implements Context
{
  #connector: ConnectorType | undefined;
  #effectConnectorLayer: Layer.Layer<McpConnectorService> | undefined;

  constructor(
    connector?: ConnectorType,
    effectConnectorLayer?: Layer.Layer<McpConnectorService>,
  ) {
    this.#connector = connector;
    this.#effectConnectorLayer = effectConnectorLayer;
  }

  static async withConnector(connector: Connector): Promise<McpContext> {
    return new McpContext(connector);
  }

  static withEffectConnector(
    layer: Layer.Layer<McpConnectorService>,
  ): McpContext {
    return new McpContext(undefined, layer);
  }

  connector(): ConnectorType {
    if (this.#connector === undefined) {
      throw new Error(
        'McpContext was created with an Effect connector layer and has no legacy Connector instance',
      );
    }
    return this.#connector;
  }

  effectConnectorLayer(): Layer.Layer<McpConnectorService> | undefined {
    return this.#effectConnectorLayer;
  }
}
