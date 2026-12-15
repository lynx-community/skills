// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
  checkLynxmlSource,
  convertPageTags,
} from '../scripts/check-lynxml.mjs';

const wrap = blocks =>
  `<!doctype lynx>\n<lynx engine-version="4.2" config='{"note":"<page>"}'>\n${blocks}\n</lynx>`;
const main = script => `<script thread="main">${script}</script>`;
const cli = fileURLToPath(
  new URL('../scripts/check-lynxml.mjs', import.meta.url),
);

test('bundled tagged counter matches the converter output byte for byte', async () => {
  const examples = new URL('../assets/examples/', import.meta.url);
  const source = new URL('tagged-counter.tags.lynxml', examples);
  const artifact = new URL('tagged-counter.lynxml', examples);
  const result = spawnSync(process.execPath, [
    cli,
    '--convert-tags',
    fileURLToPath(source),
  ]);
  assert.equal(result.status, 0, result.stderr.toString());
  assert.deepEqual(result.stdout, await readFile(artifact));
  const runtime = await readFile(
    new URL(import.meta.resolve('@lynx-js/lynx-runtime/iife/mts')),
    'utf8',
  );
  assert.equal(result.stdout.toString().split(runtime).length, 2);
});

test('only the explicit CLI mode converts editable tag source', () => {
  const input = wrap('<page><text>Hello</text></page>');
  const run = args =>
    spawnSync(process.execPath, [cli, ...args, '-'], {
      input,
      encoding: 'utf8',
    });
  const check = run(['--json']);
  assert.equal(check.status, 1);
  assert.equal(
    JSON.parse(check.stdout).files[0].issues[0].code,
    'envelope-error',
  );
  const converted = run(['--convert-tags']);
  assert.equal(converted.status, 0, converted.stderr);
  assert.equal(converted.stdout, convertPageTags(input));
  assert.deepEqual(checkLynxmlSource(converted.stdout), {
    ok: true,
    issues: [],
  });
  assert.throws(() => convertPageTags(converted.stdout), /Expected one <page>/);
  const invalid = spawnSync(process.execPath, [cli, '--convert-tags', '-'], {
    input: wrap('<page><view></page>'),
    encoding: 'utf8',
  });
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /\d+:\d+ Missing end tag for element view/);
});

test('only tag main scripts receive the runtime, including hosts without an Engine event proxy', () => {
  const authoredMain = main(`
const page = __GetPageElement();
__SetAttribute(page, "label", LynxRuntime.getInitData().label);
LynxRuntime.onUpdateData((data, options) => {
  __SetAttribute(page, "label", data.label);
  LynxRuntime.flushElementTree(options);
});
LynxRuntime.onDestroy(() => __SetAttribute(page, "closed", true));`);
  const direct = checkLynxmlSource(wrap(authoredMain));
  assert.ok(direct.issues.some(issue => issue.symbol === 'LynxRuntime'));
  assert.throws(
    () =>
      convertPageTags(
        wrap(
          '<page/><script thread="background">LynxRuntime.bindPage();</script>',
        ),
      ),
    /LynxRuntime.*not a declared identifier/,
  );
  const output = convertPageTags(wrap('<page/>' + authoredMain));
  const script =
    output.split('<script thread="main">')[1].split('</script>')[0];
  const native = new EventTarget();
  const page = {};
  const flushes = [];
  const host = {
    lynx: { getNative: () => native },
    __CreatePage: () => page,
    __GetElementUniqueID: () => 1,
    __GetPageElement: () => page,
    __SetAttribute: (node, key, value) => {
      node[key] = value;
    },
    __FlushElementTree: (_root, options) => flushes.push(options.timingFlag),
  };
  runInNewContext(script, host);
  runInNewContext(
    'renderPage({label: "first"}); renderPage({label: "repeat"});',
    host,
  );
  assert.deepEqual(page, { label: 'first' });
  assert.deepEqual(flushes, []);
  runInNewContext('updatePage({label: "next"}, {timingFlag: "update"});', host);
  assert.deepEqual(page, { label: 'next' });
  assert.deepEqual(flushes, ['update']);
  native.dispatchEvent(new Event('__DestroyLifetime'));
  runInNewContext('updatePage({label: "too late"});', host);
  assert.deepEqual(page, { label: 'next', closed: true });
  assert.deepEqual(flushes, ['update']);
});

test('direct main statements query the mounted tree once and manage their own listeners', () => {
  const style = '<style>/* <page> */ .label { color: red; }</style>';
  const background =
    '<script thread="background">const untouched = "<page>";</script>';
  const authoredMain = `"use strict";
const page = __GetPageElement();
const node1 = __QuerySelector(page, "#photo", {});
const runMain = () => __SetAttribute(node1, "selected", true);
const options = {};
__AddEventListener(node1, "tap", runMain, options);
LynxRuntime.onDestroy(() => {
  __RemoveEventListener(node1, "tap", runMain, options);
}); // final line comment`;
  const input = wrap(`${style}
<!-- <page>not the tree</page> -->
<page id="home" data-item-id="12">
  <scroll-view scroll-orientation="vertical">
    <view style="width: 100%;">
      <text class="label title"> A&amp;B <text>&lt;/script &gt;&#x1f680;</text><!-- ignore --> tail </text>
      <image id="photo" src='a&gt;b&quot;c\\d' />
    </view>
  </scroll-view>
</page>
${main(authoredMain)}
${background}`);
  const output = convertPageTags(input);
  assert.equal(output.includes(style), true);
  assert.equal(output.includes(background), true);
  assert.equal(output.includes(`config='{"note":"<page>"}'`), true);
  const handle = tag => ({ tag, children: [] });
  const root = handle('page');
  const create = tag => owner => {
    assert.equal(owner, 42);
    return handle(tag);
  };
  const engine = new EventTarget();
  const native = new EventTarget();
  const bindings = [];
  let queries = 0;
  let mountedPhoto;
  const [script] = output.split('<script thread="main">')[1].split('</script>');
  runInNewContext(script, {
    lynx: { getEngine: () => engine, getNative: () => native },
    __CreatePage: (...args) => {
      assert.deepEqual(args, ['0', 0]);
      return root;
    },
    __GetElementUniqueID: node => {
      assert.equal(node, root);
      return 42;
    },
    __GetPageElement: () => root,
    __QuerySelector: (page, selector, options) => {
      queries++;
      assert.equal(page, root);
      assert.equal(selector, '#photo');
      assert.deepEqual(Object.keys(options), []);
      mountedPhoto = page.children[0].children[0].children.find(child =>
        child.id === 'photo'
      );
      assert.ok(mountedPhoto);
      return mountedPhoto;
    },
    __AddEventListener: (...binding) => bindings.push(binding),
    __RemoveEventListener: (...binding) =>
      assert.deepEqual(binding, bindings.pop()),
    __CreateText: create('text'),
    __CreateView: create('view'),
    __CreateImage: create('image'),
    __CreateScrollView: create('scroll-view'),
    __CreateRawText: text => text,
    __AppendElement: (parent, child) => parent.children.push(child),
    __SetClasses: (node, value) => {
      node.class = value;
    },
    __SetInlineStyles: (node, value) => {
      node.style = value;
    },
    __SetID: (node, value) => {
      node.id = value;
    },
    __AddDataset: (node, key, value) => {
      (node.dataset ??= {})[key] = value;
    },
    __SetAttribute: (node, key, value) => {
      node[key] = value;
    },
  });
  assert.deepEqual(root.children, []);
  assert.equal(queries, 0);
  engine.dispatchEvent(
    Object.assign(new Event('__RenderPage'), { data: ['mounted'] }),
  );
  engine.dispatchEvent(
    Object.assign(new Event('__RenderPage'), { data: ['again'] }),
  );
  assert.equal(queries, 1);
  assert.equal(bindings.length, 1);
  const [target, name, tap] = bindings[0];
  assert.equal(target, mountedPhoto);
  assert.equal(name, 'tap');
  tap();
  assert.deepEqual(root, {
    tag: 'page',
    id: 'home',
    dataset: { itemId: '12' },
    children: [{
      tag: 'scroll-view',
      'scroll-orientation': 'vertical',
      children: [{
        tag: 'view',
        style: 'width: 100%;',
        children: [
          {
            tag: 'text',
            class: 'label title',
            children: [
              ' A&B ',
              { tag: 'text', children: ['</script >🚀'] },
              ' tail ',
            ],
          },
          {
            tag: 'image',
            id: 'photo',
            src: 'a>b"c\\d',
            selected: true,
            children: [],
          },
        ],
      }],
    }],
  });
  native.dispatchEvent(new Event('__DestroyLifetime'));
  assert.equal(bindings.length, 0);
  native.dispatchEvent(new Event('__DestroyLifetime'));
});

function mountTags(tags, bindings) {
  const engine = new EventTarget();
  const native = new EventTarget();
  const root = { children: [] };
  const output = convertPageTags(wrap(`<page>${tags}</page>`));
  const script =
    output.split('<script thread="main">')[1].split('</script>')[0];
  runInNewContext(script, {
    lynx: { getEngine: () => engine, getNative: () => native },
    __CreatePage: () => root,
    __GetElementUniqueID: element => element === root ? 17 : element.uid,
    __AppendElement: (parent, child) => parent.children.push(child),
    __SetAttribute: (node, name, value) => {
      node[name] = value;
    },
    ...bindings,
  });
  engine.dispatchEvent(Object.assign(new Event('__RenderPage'), { data: [] }));
  return { root, native };
}

test('the XML tree preserves literal text, child order and decoded attributes', () => {
  const { root } = mountTags(
    "<!-- </page> --><text title='📋 > &quot;A&quot; &amp; B'>"
      + 'one\r\ntwo&#x20;&lt;<!--split--><![CDATA[</page> & <view/>]]>'
      + '<text >&#128640;</text > tail</text >',
    { __CreateText: () => ({ children: [] }), __CreateRawText: value => value },
  );
  assert.deepEqual(root.children, [{
    title: '📋 > "A" & B',
    children: [
      'one\ntwo <',
      '</page> & <view/>',
      { children: ['🚀'] },
      ' tail',
    ],
  }]);
});

test('raw sibling sections are never parsed as XML or normalized', () => {
  const style = '<style>/* </page> */ .a > .b { color: red; }</style>';
  const mainSource = 'const value = 1 < 2 && "&" !== "<page>";\r\nvoid value;';
  const background =
    '<script thread="background">if (1 < 2 && 3 > 2) void "</page>";</script>';
  const converted = convertPageTags(
    wrap(`${style}\r\n<page\t/>\r\n${main(mainSource)}\r\n${background}`),
  );
  for (const original of [style, mainSource, background]) {
    assert.ok(converted.includes(original));
  }
});

test('invalid XML reports the original document location after non-BMP text', () => {
  const bad = wrap('<page><text>😀🚀</text>\n<view a="x" a="y"/></page>');
  const lastLine = bad.split('\n')[3];
  assert.throws(
    () => convertPageTags(bad),
    new RegExp(`^Error: 4:${lastLine.indexOf('/>') + 1} Duplicate attribute`),
  );
});

test('dispatches dedicated constructors, rich text and arbitrary host elements', () => {
  const create = tag => (owner, info) => {
    assert.equal(owner, 17);
    return { tag: info?.tag ?? tag, children: [] };
  };
  const { root } = mountTags(
    '<frame src="card.bundle"/><overlay><viewpager><viewpager-item><x-acme-card/><input/><svg src="icon.svg"/></viewpager-item></viewpager></overlay>'
      + '<text>Hi <image/><view/><inline-text>there</inline-text><inline-truncation><inline-image/></inline-truncation><raw-text text="!"/></text>',
    {
      __CreateFrame: create('frame'),
      __CreateView: create('view'),
      __CreateText: create('text'),
      __CreateImage: create('image'),
      __CreateRawText: text => ({ text }),
      __CreateElement: (tag, owner) => {
        assert.ok(
          [
            'overlay',
            'viewpager',
            'viewpager-item',
            'x-acme-card',
            'input',
            'svg',
            'inline-truncation',
          ].includes(tag),
          tag,
        );
        return create(tag)(owner);
      },
    },
  );
  const [frame, overlay, text] = root.children;
  assert.equal(frame.src, 'card.bundle');
  const [pager] = overlay.children;
  assert.equal(pager.tag, 'viewpager');
  assert.deepEqual(pager.children[0].children.map(node => node.tag), [
    'x-acme-card',
    'input',
    'svg',
  ]);
  assert.deepEqual(text.children, [
    { text: 'Hi ' },
    { tag: 'image', children: [] },
    { tag: 'view', children: [] },
    { tag: 'inline-text', children: [{ text: 'there' }] },
    {
      tag: 'inline-truncation',
      children: [{ tag: 'inline-image', children: [] }],
    },
    { text: '!' },
  ]);
});

test('native lists publish metadata and materialize static rows only on SDK requests', () => {
  let nextUid = 100;
  const flushes = [];
  const { root, native } = mountTags(
    '<list><list-item item-key="one" sticky-top="true"><x-cell/></list-item><list-row estimated-main-axis-size-px="32"/></list><list/>',
    {
      __CreateList: (owner, single, enqueue, info, batch) => {
        assert.equal(owner, 17);
        assert.equal(info.tag, 'list');
        return { children: [], single, enqueue, batch };
      },
      __CreateElement: (tag, owner) => {
        assert.equal(owner, 17);
        return { tag, uid: nextUid++, children: [] };
      },
      __FlushElementTree: (node, options) =>
        flushes.push([node, JSON.parse(JSON.stringify(options))]),
    },
  );
  const [list, emptyList] = root.children;
  assert.deepEqual(list.children, []);
  assert.deepEqual(JSON.parse(JSON.stringify(list['update-list-info'])), {
    insertAction: [
      { position: 0, type: 'list-item', 'item-key': 'one', 'sticky-top': true },
      {
        position: 1,
        type: 'list-row',
        'item-key': '1',
        'estimated-main-axis-size-px': 32,
      },
    ],
    removeAction: [],
    updateAction: [],
  });
  assert.equal(emptyList.single(emptyList, 55, 0, 10), -1);
  assert.equal(list.single(list, 42, 0, 11), 100);
  assert.deepEqual(list.children[0].children.map(node => node.tag), ['x-cell']);
  list.enqueue(list, 42, 100);
  list.batch(list, 42, [1, 0], [12, 13], false, true);
  assert.deepEqual(list.children.map(node => node.uid), [100, 102]);
  assert.deepEqual(flushes, [
    [list.children[0], {
      triggerLayout: true,
      operationID: 11,
      elementID: 100,
      listID: 42,
    }],
    [list.children[1], { asyncFlush: true }],
    [list.children[0], { asyncFlush: true }],
    [list, {
      triggerLayout: true,
      operationIDs: [12, 13],
      elementIDs: [102, 100],
      listID: 42,
    }],
  ]);
  native.dispatchEvent(new Event('__DestroyLifetime'));
  assert.equal(list.single(list, 42, 0, 14), -1);
  const flushCount = flushes.length;
  list.batch(list, 42, [0], [15], false, false);
  assert.equal(flushes.length, flushCount);
});

test('malformed or unsupported tags fail rather than producing a different tree', () => {
  for (const [blocks, diagnostic] of [
    ['<view/>', /Self-closing|Unsupported top-level/],
    ['<page/><page/>', /exactly one <page>/],
    ['<page><page/></page>', /Unsupported child tag <page>/],
    ['<page><script/></page>', /Unsupported child tag <script>/],
    ['<page><list><view/></list></page>', /Expected a <list-item>/],
    [
      '<page><list><list-item item-key="1"/><list-row/></list></page>',
      /unique.*item-key/,
    ],
    ['<page><view>', /Missing end tag/],
    ['<page/>text', /Unexpected text/],
    ['<page/><style></style>', /Out-of-order/],
    [main('void 0;') + '<page/>', /before any scripts/],
    ['<page><view>Not a text node</view></page>', /inside <text>/],
    ['<page><image><text>not allowed</text></image></page>', /inside <image>/],
    ['<page><frame><view/></frame></page>', /inside <frame>/],
    ['<page class="a"class="b"/>', /Unclosed start tag/],
    ['<page id="a" id="b"/>', /Duplicate attribute/],
    ['<page bindtap="tap"/>', /Unsupported attribute/],
    ['<page><text>{{value}}</text></page>', /Template expressions/],
    ['<page id={value}/>', /Attribute value expected/],
    ['<page title="&nope;"/>', /entity isn't defined/i],
    ['<page><text>&#x110000;</text></page>', /invalid character/i],
    ['<page><text>bare & here</text></page>', /reference|entity/i],
    ['<page><text>bad\u0001text</text></page>', /invalid character/i],
    ['<page><!-- broken -- comment --></page>', /comment/i],
    ['<page><text>bad ]]></text></page>', /character data|CDATA|\\]\\]>/i],
    ['<page><!DOCTYPE text><text/></page>', /end tag|doctype/i],
    ['<page><?work </page>?></page>', /Processing instructions/],
    ['<page><View/></page>', /lowercase Lynx element/],
    ['<page data:field="x"/>', /lowercase Lynx attribute/],
    ['<page/>' + main('return;'), /return.*outside of function/i],
    [
      '<page/>'
      + main('native.addEventListener("__DestroyLifetime", () => {});'),
      /native.*not a declared identifier/,
    ],
    [
      '<page/>' + main('__SetID(page, "root");'),
      /page.*not a declared identifier/,
    ],
    ['<page/>' + main('} ); void 0; (() => {'), /syntax error/i],
    [
      '<page/><script thread="background">__CreateView(1);</script>',
      /__CreateView.*main-thread Element PAPI/,
    ],
  ]) {
    assert.throws(() => convertPageTags(wrap(blocks)), diagnostic, blocks);
  }
});
