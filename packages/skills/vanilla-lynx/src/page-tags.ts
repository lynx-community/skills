// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  parseXml,
  XmlComment,
  XmlElement,
  XmlError,
  XmlText,
} from '@rgrove/parse-xml';

declare const __INLINE_MAIN_RUNTIME__: string;

const constructors = new Map([
  ['view', '__CreateView'],
  ['scroll-view', '__CreateScrollView'],
  ['text', '__CreateText'],
  ['image', '__CreateImage'],
  ['frame', '__CreateFrame'],
  ['wrapper', '__CreateWrapperElement'],
]);

const textTags = new Set(['text', 'inline-text', 'x-text', 'x-inline-text']);
const imageTags = new Set([
  'image',
  'inline-image',
  'x-image',
  'x-inline-image',
]);
const reservedTags = new Set(['lynx', 'page', 'script', 'style', 'config']);
const listTags = new Set(['list', 'x-list']);
const listItemTags = new Set(['list-item', 'list-row']);

function createNode(tag: string): string {
  const create = constructors.get(tag);
  if (create) return `${create}(pageId)`;
  const taggedCreate = textTags.has(tag)
    ? '__CreateText'
    : imageTags.has(tag)
    ? '__CreateImage'
    : tag === 'x-scroll-view'
    ? '__CreateScrollView'
    : undefined;
  if (taggedCreate) return `${taggedCreate}(pageId, { tag: ${literal(tag)} })`;
  if (tag === 'raw-text') return '__CreateRawText("")';
  return `__CreateElement(${literal(tag)}, pageId)`;
}

type ListItemInfo = Record<string, string | number | boolean>;
interface OpenTag {
  tag: string;
  node: string;
  items?: ListItemInfo[];
  keys?: Set<string>;
  isListItem?: boolean;
}

const staticListHelper = `function createTagList(factories, tag) {
  const mounted = new Map();
  function materialize(list, index) {
    if (!factories[index]) return;
    if (!mounted.has(index)) {
      const row = factories[index]();
      mounted.set(index, row);
      __AppendElement(list, row);
    }
    return mounted.get(index);
  }
  function atIndex(list, listID, index, operationID) {
    const row = materialize(list, index);
    if (!row) return -1;
    const elementID = __GetElementUniqueID(row);
    __FlushElementTree(row, { triggerLayout: true, operationID, elementID, listID });
    return elementID;
  }
  function atIndexes(list, listID, indexes, operationIDs, notifyReuse, asyncFlush) {
    if (!factories.length) return;
    const elementIDs = indexes.map(index => {
      const row = materialize(list, index);
      if (!row) return -1;
      if (asyncFlush) __FlushElementTree(row, { asyncFlush: true });
      return __GetElementUniqueID(row);
    });
    __FlushElementTree(list, { triggerLayout: true, operationIDs, elementIDs, listID });
  }
  LynxRuntime.onDestroy(() => {
    factories.length = 0;
    mounted.clear();
  });
  return __CreateList(pageId, atIndex, () => {}, { tag }, atIndexes);
}`;

function literal(value: string | object): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c')
    .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

export function compilePageTags(
  xml: string,
  failAt: (offset: number, message: string) => never,
): string[] {
  let root: XmlElement | null;
  try {
    root = parseXml(xml, { includeOffsets: true, preserveComments: true }).root;
  } catch (error) {
    if (!(error instanceof XmlError)) throw error;
    const offset = Array.from(xml).slice(0, error.pos).join('').length;
    return failAt(offset, error.message.split(' (line ')[0]!);
  }
  if (!root || root.name !== 'page') {
    return failAt(0, 'Wrap the tag tree in <page>.');
  }

  const statements: string[] = [];
  let hasList = false;
  let count = 0;

  function finish(element: OpenTag): void {
    if (element.items) {
      const actions = literal({
        insertAction: element.items,
        removeAction: [],
        updateAction: [],
      });
      statements.push(
        `__SetAttribute(${element.node}, "update-list-info", ${actions});`,
      );
    }
    if (element.isListItem) statements.push(`return ${element.node};`, '});');
  }

  function checkLiteral(value: string, offset: number): void {
    if (value.includes('{{') || value.includes('${')) {
      failAt(
        offset,
        'Template expressions are not supported; use main-thread JavaScript.',
      );
    }
  }

  function visit(parsed: XmlElement, parent?: OpenTag): void {
    const fail = (message: string): never => failAt(parsed.start, message);
    const tag = parsed.name;
    if (!/^[a-z][a-z0-9-]*$/.test(tag)) {
      fail('Expected a lowercase Lynx element tag.');
    }
    const node = parent ? `node${++count}` : 'page';
    const element: OpenTag = { tag, node };
    let itemInfo: ListItemInfo | undefined;
    if (parent) {
      if (reservedTags.has(tag)) fail(`Unsupported child tag <${tag}>.`);
      if (
        imageTags.has(parent.tag) || parent.tag === 'raw-text'
        || parent.tag === 'frame'
      ) {
        fail(`Cannot place <${tag}> inside <${parent.tag}>.`);
      }
      if (tag === 'raw-text' && !textTags.has(parent.tag)) {
        fail('Place <raw-text> inside <text>.');
      }
      if (parent.items) {
        if (!listItemTags.has(tag)) {
          fail(`Expected a <list-item> or <list-row> inside <${parent.tag}>.`);
        }
        itemInfo = {
          position: parent.items.length,
          type: tag,
          'item-key': String(parent.items.length),
        };
        parent.items.push(itemInfo);
        element.isListItem = true;
        statements.push(`${parent.node}Rows.push(() => {`);
      }
      if (listTags.has(tag)) {
        hasList = true;
        element.items = [];
        element.keys = new Set();
        statements.push(
          `const ${node}Rows = [];`,
          `const ${node} = createTagList(${node}Rows, ${literal(tag)});`,
        );
      } else {
        statements.push(`const ${node} = ${createNode(tag)};`);
      }
    }

    for (const [name, decoded] of Object.entries(parsed.attributes)) {
      if (!/^[a-z][a-z0-9-]*$/.test(name)) {
        fail(`Expected a lowercase Lynx attribute, got "${name}".`);
      }
      if (
        /^(?:bind|catch|capture-|on[a-z]|wx-|tt-|v-)/.test(name)
        || ['ref', 'key', 'slot', 'for', 'if', 'else'].includes(name)
      ) {
        fail(
          `Unsupported attribute "${name}"; wire behavior in main-thread JavaScript.`,
        );
      }
      checkLiteral(decoded, parsed.start);
      const value = literal(decoded);
      if (element.items && name === 'update-list-info') {
        fail('The converter owns static list item metadata.');
      }
      if (itemInfo) {
        if (name === 'item-key' || name === 'reuse-identifier') {
          itemInfo[name] = decoded;
        }
        if (
          ['full-span', 'sticky-top', 'sticky-bottom', 'recyclable'].includes(
            name,
          )
        ) {
          if (decoded !== 'true' && decoded !== 'false') {
            fail(`Expected true or false for "${name}".`);
          }
          itemInfo[name] = decoded === 'true';
        }
        if (
          name === 'estimated-main-axis-size-px'
          || name === 'estimated-height-px'
        ) {
          const size = Number(decoded);
          if (!decoded.trim() || !Number.isFinite(size) || size < 0) {
            fail(`Expected a non-negative size for "${name}".`);
          }
          itemInfo[name] = size;
        }
      }
      switch (name) {
        case 'class':
          statements.push(`__SetClasses(${node}, ${value});`);
          break;
        case 'id':
          statements.push(`__SetID(${node}, ${value});`);
          break;
        case 'style':
          statements.push(`__SetInlineStyles(${node}, ${value});`);
          break;
        default:
          if (name.startsWith('data-')) {
            const key = name.slice(5).replace(
              /-([a-z])/g,
              (_, letter: string) => letter.toUpperCase(),
            );
            if (!key) fail('A data- attribute needs a name.');
            statements.push(
              `__AddDataset(${node}, ${literal(key)}, ${value});`,
            );
          } else {
            statements.push(
              `__SetAttribute(${node}, ${literal(name)}, ${value});`,
            );
          }
      }
    }
    if (itemInfo && parent?.keys) {
      const key = String(itemInfo['item-key']);
      if (!key || parent.keys.has(key)) {
        fail(
          `Expected a unique, non-empty list item-key, got ${literal(key)}.`,
        );
      }
      parent.keys.add(key);
    }
    if (parent && !element.isListItem) {
      statements.push(`__AppendElement(${parent.node}, ${node});`);
    }
    for (const child of parsed.children) {
      if (child instanceof XmlElement) {
        visit(child, element);
      } else if (child instanceof XmlText) {
        if (textTags.has(tag)) {
          checkLiteral(child.text, child.start);
          statements.push(
            `__AppendElement(${node}, __CreateRawText(${
              literal(child.text)
            }));`,
          );
        } else if (!/^[\t\n\r ]*$/.test(child.text)) {
          failAt(child.start, 'Visible text must be inside <text>.');
        }
      } else if (!(child instanceof XmlComment)) {
        failAt(
          child.start,
          'Processing instructions are not supported inside <page>.',
        );
      }
    }
    finish(element);
  }

  visit(root);
  if (hasList) statements.unshift(staticListHelper);
  return statements;
}

export function pageMainScript(
  statements: string[],
  authoredMain?: string,
): string {
  const hasMain = authoredMain !== undefined;
  return `
${__INLINE_MAIN_RUNTIME__}
((${hasMain ? 'runMain' : ''}) => {
  const page = __CreatePage("0", 0);
  const pageId = __GetElementUniqueID(page);
  const unsubscribe = LynxRuntime.onRenderPage(() => {
    unsubscribe();
${statements.map(statement => `    ${statement}`).join('\n')}${
  hasMain ? '\n    runMain();' : ''
}
  });
})(${hasMain ? `() => {\n${authoredMain}\n}` : ''});
`;
}
