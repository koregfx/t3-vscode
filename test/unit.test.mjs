import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildQuickActionMessage,
  DEFAULT_QUICK_ACTIONS,
  extractErrorText,
  extractToolOutput,
  formatMultipleAttachmentsMessage,
  formatSelectionMessage,
  isSessionError,
  matchWorkspaceProject,
  parseMcpHttpBody,
  parseSseJsonRpc,
  parseWwwAuthenticateResourceMetadata,
  renderMarkdown,
  resolveModelSelection,
  splitSelectionContextMessage,
} from '../dist/test-lib.mjs';

test('renderMarkdown sanitizes XSS and dangerous URI schemes without inline onclick', () => {
  const md = [
    'Hola <script>alert(1)</script> y <img src=x onerror="alert(2)">',
    '',
    'Enlace malo: [click](javascript:alert(1)) y [data](data:text/html,hi)',
    '',
    'Enlace web: [T3](https://app.t3.codes)',
  ].join('\n');

  const html = renderMarkdown(md, []);
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('onerror="alert'), false);
  assert.equal(html.includes('javascript:'), false);
  assert.equal(html.includes('data:text/html'), false);
  assert.equal(html.includes('onclick='), false);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /data-action="open-url" data-url="https:\/\/app\.t3\.codes"/);
});

test('renderMarkdown handles 4-backtick fenced blocks, tables, lists, and file links', () => {
  const blocks = [];
  const md = [
    '# Título',
    '',
    'Revisa `src/app.ts:42` y [http.ts](file:///home/user/repo/http.ts#L15-L20).',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| uno | dos |',
    '',
    '- item 1',
    '- item 2',
    '',
    '````markdown',
    '```ts',
    'const x = 1;',
    '```',
    '````',
  ].join('\n');

  const html = renderMarkdown(md, blocks);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0], '```ts\nconst x = 1;\n```');
  assert.match(html, /<h1>Título<\/h1>/);
  assert.match(html, /data-action="open-file" data-file="src\/app\.ts" data-line="42"/);
  assert.match(html, /data-action="open-file" data-file="\/home\/user\/repo\/http\.ts" data-line="15"/);
  assert.match(html, /<table><thead><tr><th>Col A<\/th><th>Col B<\/th><\/tr><\/thead>/);
  assert.match(html, /<ul><li>item 1<\/li><li>item 2<\/li><\/ul>/);
  assert.match(html, /data-action="copy-code" data-block-id="0"/);
  assert.match(html, /data-action="insert-code" data-block-id="0"/);
  assert.equal(html.includes('onclick='), false);
});

test('quickActionsPure defines all 8 actions and handles backtick fences + diagnostics', () => {
  assert.equal(DEFAULT_QUICK_ACTIONS.length, 8);
  assert.deepEqual(
    DEFAULT_QUICK_ACTIONS.map((a) => a.id),
    ['explain', 'bugs', 'refactor', 'tests', 'optimize', 'docs', 'diagnostics', 'custom']
  );

  const ctx = {
    filepath: '/home/user/proj/index.ts',
    relativePath: 'src/index.ts',
    startLine: 10,
    endLine: 14,
    languageId: 'typescript',
    text: 'const md = "```js\\nalert(1)\\n```";',
    diagnosticsText: '- [ERROR] L12: Cannot find name foo',
  };

  const plainMsg = formatSelectionMessage(ctx, 'Mira esto');
  assert.match(plainMsg, /^Mira esto\n\nContexto desde `src\/index\.ts:10-14`:\n````typescript\n/);
  assert.match(plainMsg, /\n````$/);

  const diagAction = DEFAULT_QUICK_ACTIONS.find((a) => a.id === 'diagnostics');
  const diagMsg = buildQuickActionMessage(diagAction, ctx);
  assert.match(diagMsg, /Diagnósticos detectados:\n- \[ERROR\] L12: Cannot find name foo/);

  const multiMsg = formatMultipleAttachmentsMessage(
    [
      { id: '1', label: 'a.ts:1-2', context: { ...ctx, relativePath: 'a.ts', startLine: 1, endLine: 2 } },
      { id: '2', label: 'b.ts:5', context: { ...ctx, relativePath: 'b.ts', startLine: 5, endLine: 5, text: 'return 1;' } },
    ],
    'Compara ambos'
  );
  const split = splitSelectionContextMessage(multiMsg);
  assert.ok(split);
  assert.equal(split.instruction, 'Compara ambos');
  assert.equal(split.attachments.length, 2);
  assert.equal(split.attachments[0].location, 'a.ts:1-2');
  assert.equal(split.attachments[1].location, 'b.ts:5');
  assert.equal(split.attachments[1].code, 'return 1;');
});

test('mcpProtocol parses SSE, tool outputs, session errors, workspace project match, and model selection', () => {
  const sse = [
    'event: message',
    'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\\"ok\\":true}"}]}}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":2,"result":{"structuredContent":{"threads":[{"threadId":"t1"}]}}}',
    '',
  ].join('\n');

  const picked = parseSseJsonRpc(sse, 2);
  assert.equal(picked?.id, 2);
  assert.deepEqual(extractToolOutput(picked.result), { threads: [{ threadId: 't1' }] });

  const jsonBody = parseMcpHttpBody('{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"hola"}]}}', 'application/json', 3);
  assert.equal(extractToolOutput(jsonBody.result), 'hola');

  assert.equal(extractErrorText({ content: [{ type: 'text', text: 'boom' }] }), 'boom');
  assert.equal(isSessionError(404, null), true);
  assert.equal(isSessionError(400, { error: { message: 'Unknown session id' } }), true);
  assert.equal(isSessionError(500, { error: { message: 'Internal failure' } }), false);

  assert.equal(
    parseWwwAuthenticateResourceMetadata('Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource"'),
    'https://example.com/.well-known/oauth-protected-resource'
  );

  const projects = [
    { id: 'p-root', title: 'root', workspaceRoot: '/home/user/workspace/' },
    { id: 'p-app', title: 'app', workspaceRoot: '/home/user/workspace/my-app' },
  ];
  const matched = matchWorkspaceProject(['/home/user/workspace/my-app/packages/web'], projects);
  assert.equal(matched?.id, 'p-app');

  const resolvedFromProj = resolveModelSelection({
    defaultModel: null,
    project: { id: 'p-app', defaultModelSelection: { model: 'gpt-6.1-sol', instanceId: 'codex' } },
    threads: [],
    capabilities: { providers: [{ providerInstanceId: 'antigravity', models: [{ id: 'gemini-pro' }] }] },
  });
  assert.deepEqual(resolvedFromProj, {
    model: 'gpt-6.1-sol',
    instanceId: 'codex',
    provider: 'codex',
  });

  const resolvedFromCap = resolveModelSelection({
    defaultModel: null,
    project: null,
    threads: [],
    capabilities: {
      providers: [
        { providerInstanceId: 'disabled-p', constraints: ['disabled'], models: [{ id: 'x' }] },
        { providerInstanceId: 'antigravity', driverKind: 'antigravity', models: [{ id: 'gemini-pro' }] },
      ],
    },
  });
  assert.deepEqual(resolvedFromCap, {
    provider: 'antigravity',
    instanceId: 'antigravity',
    model: 'gemini-pro',
  });
});
