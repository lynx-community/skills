// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

export class SnapshotFormatError extends Error {
  constructor(file, reason) {
    super(`Incompatible snapshot ${file}: ${reason}`);
    this.name = 'SnapshotFormatError';
    this.file = file;
  }
}

function fail(file, reason) {
  throw new SnapshotFormatError(file, reason);
}

function assertIndex(file, label, value) {
  if (!Number.isInteger(value) || value < 0) {
    fail(file, `missing ${label}`);
  }
}

function getArrayValue(file, array, index, label) {
  if (!Number.isInteger(index) || index < 0 || index >= array.length) {
    fail(file, `invalid ${label} index`);
  }
  return array[index];
}

function readSnapshotJson(file) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    fail(file, error.code || error.message);
  }

  try {
    return JSON.parse(raw);
  } catch {
    fail(file, 'invalid JSON');
  }
}

export function loadSnapshot(file, options = {}) {
  const { keepGraph = true } = options;
  const data = readSnapshotJson(file);
  const meta = data?.snapshot?.meta;

  if (
    !meta
    || !Array.isArray(data.nodes)
    || !Array.isArray(data.edges)
    || !Array.isArray(data.strings)
  ) {
    fail(file, 'expected snapshot/meta/nodes/edges/strings');
  }

  const nodeFields = meta.node_fields;
  const nodeTypes = meta.node_types?.[0];
  const edgeFields = meta.edge_fields;
  const edgeTypes = meta.edge_types?.[0];

  if (
    !Array.isArray(nodeFields)
    || !Array.isArray(nodeTypes)
    || !Array.isArray(edgeFields)
    || !Array.isArray(edgeTypes)
  ) {
    fail(file, 'missing node/edge metadata');
  }

  const NF = nodeFields.length;
  const EF = edgeFields.length;
  const idx = {
    type: nodeFields.indexOf('type'),
    name: nodeFields.indexOf('name'),
    id: nodeFields.indexOf('id'),
    self: nodeFields.indexOf('self_size'),
    edgeCount: nodeFields.indexOf('edge_count'),
  };
  const edgeIdx = {
    type: edgeFields.indexOf('type'),
    nameOrIndex: edgeFields.indexOf('name_or_index'),
    toNode: edgeFields.indexOf('to_node'),
  };

  for (const [name, value] of Object.entries(idx)) {
    assertIndex(file, `node field ${name}`, value);
  }
  for (const [name, value] of Object.entries(edgeIdx)) {
    assertIndex(file, `edge field ${name}`, value);
  }

  if (data.nodes.length % NF !== 0 || data.edges.length % EF !== 0) {
    fail(file, 'malformed node or edge array');
  }

  const derivedNodeCount = data.nodes.length / NF;
  const declaredNodeCount = data.snapshot.node_count;
  if (
    declaredNodeCount !== undefined
    && (!Number.isInteger(declaredNodeCount) || declaredNodeCount < 0)
  ) {
    fail(file, 'invalid node_count');
  }
  const nodeCount = declaredNodeCount ?? derivedNodeCount;
  if (nodeCount !== derivedNodeCount) {
    fail(file, 'node_count does not match node array length');
  }

  const edgeCount = data.edges.length / EF;
  const sampleCount = Array.isArray(data.samples) ? data.samples.length / 2 : 0;
  const locationCount = Array.isArray(data.locations)
    ? data.locations.length / 4
    : 0;
  const edgeCounts = new Uint32Array(nodeCount);

  let declaredEdgeCount = 0;
  for (let i = 0; i < nodeCount; i++) {
    const base = i * NF;
    const nodeEdgeCount = data.nodes[base + idx.edgeCount];
    if (!Number.isInteger(nodeEdgeCount) || nodeEdgeCount < 0) {
      fail(file, 'invalid edge_count');
    }
    getArrayValue(file, nodeTypes, data.nodes[base + idx.type], 'node type');
    getArrayValue(file, data.strings, data.nodes[base + idx.name], 'node name');
    if (!Number.isFinite(data.nodes[base + idx.id])) {
      fail(file, 'invalid node id');
    }
    if (
      !Number.isFinite(data.nodes[base + idx.self])
      || data.nodes[base + idx.self] < 0
    ) {
      fail(file, 'invalid self_size');
    }
    edgeCounts[i] = nodeEdgeCount;
    declaredEdgeCount += nodeEdgeCount;
  }

  if (declaredEdgeCount !== edgeCount) {
    fail(file, 'edge_count does not match edge array length');
  }

  for (let edgeOffset = 0; edgeOffset < data.edges.length; edgeOffset += EF) {
    const typeIndex = data.edges[edgeOffset + edgeIdx.type];
    const type = getArrayValue(file, edgeTypes, typeIndex, 'edge type');
    const rawName = data.edges[edgeOffset + edgeIdx.nameOrIndex];
    if (type !== 'element' && type !== 'hidden') {
      getArrayValue(file, data.strings, rawName, 'edge name');
    }
    const rawToNode = data.edges[edgeOffset + edgeIdx.toNode];
    const toNode = rawToNode / NF;
    if (!Number.isInteger(toNode) || toNode < 0 || toNode >= nodeCount) {
      fail(file, 'edge target out of bounds');
    }
  }

  let firstEdge = null;
  if (keepGraph) {
    firstEdge = new Uint32Array(nodeCount + 1);
    let edgeCursor = 0;
    for (let i = 0; i < nodeCount; i++) {
      firstEdge[i] = edgeCursor;
      edgeCursor += edgeCounts[i];
    }
    firstEdge[nodeCount] = edgeCursor;
  }

  const ids = new Float64Array(nodeCount);
  const selfSize = new Float64Array(nodeCount);
  const typeIdx = new Uint16Array(nodeCount);
  const nameIdx = new Int32Array(nodeCount);
  const idToIndex = new Map();

  for (let i = 0; i < nodeCount; i++) {
    const base = i * NF;
    ids[i] = data.nodes[base + idx.id];
    selfSize[i] = data.nodes[base + idx.self];
    typeIdx[i] = data.nodes[base + idx.type];
    nameIdx[i] = data.nodes[base + idx.name];
    idToIndex.set(ids[i], i);
  }

  const rawData = keepGraph ? data : null;
  const rawNodes = keepGraph ? data.nodes : null;
  const rawEdges = keepGraph ? data.edges : null;
  const strings = data.strings;

  const snapshot = {
    file,
    path: file,
    base: basename(file),
    data: rawData,
    meta,
    nodeFields,
    edgeFields,
    nodeTypes,
    edgeTypes,
    nodeFieldCount: NF,
    edgeFieldCount: EF,
    idx,
    edgeIdx,
    nodes: rawNodes,
    edges: rawEdges,
    strings,
    nodeCount,
    edgeCount,
    sampleCount,
    locationCount,
    firstEdge,
    ids,
    selfSize,
    typeIdx,
    nameIdx,
    edgeCounts,
    idToIndex,
    nodeField(nodeIndex, field) {
      if (field === idx.type) return typeIdx[nodeIndex];
      if (field === idx.name) return nameIdx[nodeIndex];
      if (field === idx.id) return ids[nodeIndex];
      if (field === idx.self) return selfSize[nodeIndex];
      if (field === idx.edgeCount) return edgeCounts[nodeIndex];
      if (!rawNodes) throw new Error('raw snapshot nodes were not retained');
      return rawNodes[nodeIndex * NF + field];
    },
    nodeTypeName(nodeIndex) {
      return nodeTypes[typeIdx[nodeIndex]];
    },
    nodeName(nodeIndex) {
      return strings[nameIdx[nodeIndex]] ?? '';
    },
    nodeSelfSize(nodeIndex) {
      return selfSize[nodeIndex];
    },
    nodeId(nodeIndex) {
      return ids[nodeIndex];
    },
    edgeLabel(edgeRecordIndex) {
      if (!rawEdges) throw new Error('snapshot edge graph was not retained');
      const base = edgeRecordIndex * EF;
      const type = edgeTypes[rawEdges[base + edgeIdx.type]];
      const rawName = rawEdges[base + edgeIdx.nameOrIndex];
      const name = type === 'element' || type === 'hidden'
        ? String(rawName)
        : strings[rawName] ?? '';
      return { type, name };
    },
    forEachEdge(nodeIndex, cb) {
      if (!firstEdge || !rawEdges) {
        throw new Error('snapshot edge graph was not retained');
      }
      const start = firstEdge[nodeIndex];
      const end = firstEdge[nodeIndex + 1];
      for (let e = start; e < end; e++) {
        const base = e * EF;
        const { type, name } = snapshot.edgeLabel(e);
        cb(type, name, rawEdges[base + edgeIdx.toNode] / NF, e);
      }
    },
    classOf(nodeIndex) {
      return `${nodeTypes[typeIdx[nodeIndex]]}:${
        strings[nameIdx[nodeIndex]] ?? ''
      }`;
    },
    totalSelfSize() {
      let total = 0;
      for (let i = 0; i < nodeCount; i++) total += selfSize[i];
      return total;
    },
    nodeInfo(nodeIndex) {
      return {
        ord: nodeIndex,
        type: snapshot.nodeTypeName(nodeIndex),
        name: snapshot.nodeName(nodeIndex) || '(anonymous)',
        id: snapshot.nodeId(nodeIndex),
        self: snapshot.nodeSelfSize(nodeIndex),
        edgeCount: snapshot.nodeField(nodeIndex, idx.edgeCount),
      };
    },
  };

  return snapshot;
}

export function fmtBytes(value) {
  const sign = value < 0 ? '-' : '';
  const size = Math.abs(value);
  if (size < 1024) return `${sign}${size} B`;
  if (size < 1024 * 1024) return `${sign}${(size / 1024).toFixed(1)} KB`;
  return `${sign}${(size / 1024 / 1024).toFixed(2)} MB`;
}

export function fmtSigned(value) {
  return (value >= 0 ? '+' : '') + fmtBytes(value);
}

export function fmtClass(name, maxLen = 80) {
  if (name.length <= maxLen) return name;
  return name.slice(0, maxLen - 3) + '...';
}

export function aggregateFamilies(
  snapshot,
  { includeIds = true, skipSynthetic = false } = {},
) {
  const agg = new Map();
  for (let i = 0; i < snapshot.nodeCount; i++) {
    const type = snapshot.nodeTypeName(i);
    if (skipSynthetic && (type === 'hidden' || type === 'synthetic')) continue;
    const key = snapshot.classOf(i);
    let rec = agg.get(key);
    if (!rec) {
      rec = {
        count: 0,
        self: 0,
        ids: includeIds ? [] : undefined,
        sample: snapshot.nodeInfo(i),
      };
      agg.set(key, rec);
    }
    rec.count += 1;
    rec.self += snapshot.nodeSelfSize(i);
    if (includeIds) rec.ids.push(snapshot.nodeId(i));
  }
  return agg;
}

export function classDiff(aggLeft, aggRight) {
  const rows = [];
  const keys = new Set([...aggLeft.keys(), ...aggRight.keys()]);
  for (const klass of keys) {
    const left = aggLeft.get(klass) ?? { count: 0, self: 0, ids: [] };
    const right = aggRight.get(klass) ?? { count: 0, self: 0, ids: [] };
    rows.push({
      klass,
      countLeft: left.count,
      countRight: right.count,
      countDelta: right.count - left.count,
      selfLeft: left.self,
      selfRight: right.self,
      selfDelta: right.self - left.self,
    });
  }
  return rows;
}

export function addedNodes(left, right) {
  const out = [];
  for (let i = 0; i < right.nodeCount; i++) {
    if (!left.idToIndex.has(right.ids[i])) out.push(i);
  }
  return out;
}

export function leakedThroughCycle(A, B, C) {
  const out = [];
  for (let i = 0; i < C.nodeCount; i++) {
    const id = C.ids[i];
    if (A.idToIndex.has(id)) continue;
    if (!B.idToIndex.has(id)) continue;
    out.push(i);
  }
  return out;
}

export function buildIncoming(snapshot) {
  const incoming = Array.from({ length: snapshot.nodeCount }, () => []);
  for (let from = 0; from < snapshot.nodeCount; from++) {
    snapshot.forEachEdge(from, (type, name, to) => {
      if (type === 'weak') return;
      incoming[to].push({ from, type, name });
    });
  }
  return incoming;
}

export function isNoiseNode(node) {
  if (node.type === 'synthetic' || node.type === 'object shape') return true;
  if (node.type === 'code' && node.name === '(anonymous)') return true;
  if (
    node.type === 'native'
    && /shape|descriptor|atom|runtime|context/i.test(node.name)
  ) {
    return true;
  }
  if (node.type === 'string' && node.self < 8) return true;
  return false;
}

export function isNoiseFamily(node) {
  if (isNoiseNode(node)) return true;
  if (
    /^(?:Object|Array|Map|Set|WeakMap|WeakSet|system \/ |native:system)$/.test(
      node.name,
    )
  ) {
    return true;
  }
  if (/^(?:prototype|constructor)$/.test(node.name)) return true;
  return false;
}

export function isNoiseEdge(edge) {
  if (edge.type === 'weak') return true;
  if (
    edge.type === 'internal'
    && [
      'prototype',
      'proto',
      'map',
      'properties',
      'elements',
      'function_bytecode',
      'feedback_cell',
      'shared',
      'cell',
      'scope_info',
      'native_context',
    ].includes(edge.name)
  ) {
    return true;
  }
  if (edge.type === 'property' && edge.name === 'constructor') return true;
  return false;
}

export function isLongLivedHolder(node, edge) {
  if (node.type === 'synthetic') return true;
  if (edge.name === '__proto__') return false;
  if (
    /global|root|window|registry|service|manager|cache|store|singleton|subscription|observer|listener/i
      .test(
        node.name,
      )
  ) {
    return true;
  }
  if (
    /global|root|registry|services|managers|cache|store|listeners|observers|subscriptions/i
      .test(edge.name)
  ) {
    return true;
  }
  return false;
}

export function pathToHolder(snapshot, incoming, startOrd, maxDepth = 12) {
  const visited = new Set([startOrd]);
  const queue = [{ ord: startOrd, path: [] }];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const edge of incoming[current.ord]) {
      if (visited.has(edge.from)) continue;
      const fromNode = snapshot.nodeInfo(edge.from);
      if (isNoiseEdge(edge)) continue;

      const step = { from: fromNode, to: snapshot.nodeInfo(current.ord), edge };
      const nextPath = [step, ...current.path];
      if (isLongLivedHolder(fromNode, edge)) return nextPath;
      if (isNoiseNode(fromNode)) continue;
      visited.add(edge.from);
      if (nextPath.length < maxDepth) {
        queue.push({ ord: edge.from, path: nextPath });
      }
    }
  }
  return null;
}

export function reachableSize(
  snapshot,
  rootNodeIndex,
  maxNodes = 200_000,
  blockedNodes = null,
) {
  const visited = new Uint8Array(snapshot.nodeCount);
  const stack = [rootNodeIndex];
  visited[rootNodeIndex] = 1;
  let size = 0;
  let count = 0;
  while (stack.length && count < maxNodes) {
    const node = stack.pop();
    size += snapshot.nodeSelfSize(node);
    count++;
    snapshot.forEachEdge(node, (type, _name, to) => {
      if (type === 'weak') return;
      if (visited[to]) return;
      if (blockedNodes?.has(to)) return;
      visited[to] = 1;
      stack.push(to);
    });
  }
  return { size, count, truncated: count >= maxNodes };
}
