import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildPromptButtonPayload,
  buildQuickActionMessage,
  classifyThreadBucket,
  DEFAULT_PROMPT_BUTTONS,
  DEFAULT_QUICK_ACTIONS,
  extractErrorText,
  extractRunFileChanges,
  extractToolOutput,
  formatMultipleAttachmentsMessage,
  formatSelectionMessage,
  groupThreadsByBucket,
  hasInputPlaceholder,
  interpolatePromptTemplate,
  isFavoriteModel,
  isSessionError,
  matchWorkspaceProject,
  mergeFavorites,
  mergeThreadItems,
  parseCheckpointFiles,
  parseFileChangeItemPaths,
  parseMcpHttpBody,
  parseSseJsonRpc,
  parseWwwAuthenticateResourceMetadata,
  partitionModelsByFavorites,
  renderMarkdown,
  renderUnifiedDiffHtml,
  resolveModelSelection,
  sanitizePromptButtons,
  splitSelectionContextMessage,
  toggleFavorite,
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

test('fileChanges parses checkpoint JSON, file_change paths, merges truncated/full items, and renders safe diff HTML', () => {
  const checkpoint = parseCheckpointFiles(
    JSON.stringify([
      { path: 'src/a.ts', kind: 'modified', additions: 10, deletions: 4 },
      { path: 'src/b.ts', kind: 'added', additions: 25, deletions: 0 },
    ])
  );
  assert.equal(checkpoint.length, 2);
  assert.equal(checkpoint[0].path, 'src/a.ts');
  assert.equal(parseCheckpointFiles('not-json').length, 0);

  const paths = parseFileChangeItemPaths(
    '/repo/src/a.ts\n/repo/src/c.ts\n/repo/src/a.ts\n',
    '/repo'
  );
  assert.deepEqual(paths, ['src/a.ts', 'src/c.ts']);

  const merged = mergeThreadItems(
    [
      {
        position: 5,
        itemId: 'm1',
        runId: 'r1',
        type: 'assistant_message',
        text: 'full long message from messages view',
        textTruncated: false,
      },
    ],
    [
      {
        position: 5,
        itemId: 'm1',
        runId: 'r1',
        type: 'assistant_message',
        text: 'full long',
        textTruncated: true,
      },
      {
        position: 6,
        itemId: 'fc1',
        runId: 'r1',
        type: 'file_change',
        text: '/repo/src/c.ts',
      },
      {
        position: 7,
        itemId: 'cp1',
        runId: 'r1',
        type: 'checkpoint',
        text: JSON.stringify([{ path: 'src/a.ts', kind: 'modified', additions: 3, deletions: 1 }]),
      },
    ]
  );
  assert.equal(merged.length, 3);
  assert.equal(merged[0].text, 'full long message from messages view');

  const extracted = extractRunFileChanges(merged, '/repo');
  assert.equal(extracted.byRun.r1.length, 2);
  assert.deepEqual(
    extracted.all.map((f) => f.path),
    ['src/a.ts', 'src/c.ts']
  );

  const diffHtml = renderUnifiedDiffHtml(
    '@@ -1,2 +1,2 @@\n-old <script>\n+new line\n ctx'
  );
  assert.match(diffHtml, /class="diff-line diff-hunk"/);
  assert.match(diffHtml, /class="diff-line diff-del".*&lt;script&gt;/);
  assert.match(diffHtml, /class="diff-line diff-add"/);
  assert.equal(diffHtml.includes('<script>'), false);
  assert.equal(diffHtml.includes('onclick='), false);
});

test('favorites handles seed merging, tombstones, toggling, and capabilities partitioning', () => {
  const seed = [
    { provider: 'codex', model: 'gpt-6.1-sol' },
    { provider: 'antigravity', model: 'gemini-4-neon' },
  ];
  const merged = mergeFavorites([], ['codex::gpt-6.1-sol'], seed);
  assert.deepEqual(merged, [{ provider: 'antigravity', model: 'gemini-4-neon' }]);

  const toggledOn = toggleFavorite(merged, ['codex::gpt-6.1-sol'], {
    provider: 'codex',
    model: 'gpt-6.1-sol',
  });
  assert.equal(toggledOn.isFavorite, true);
  assert.equal(toggledOn.favorites.length, 2);
  assert.equal(toggledOn.removedKeys.includes('codex::gpt-6.1-sol'), false);
  assert.equal(isFavoriteModel(toggledOn.favorites, 'codex', 'gpt-6.1-sol'), true);

  const toggledOff = toggleFavorite(toggledOn.favorites, toggledOn.removedKeys, {
    provider: 'antigravity',
    model: 'gemini-4-neon',
  });
  assert.equal(toggledOff.isFavorite, false);
  assert.equal(toggledOff.removedKeys.includes('antigravity::gemini-4-neon'), true);

  const caps = {
    providers: [
      {
        providerInstanceId: 'codex',
        driverKind: 'codex',
        displayName: 'Codex',
        models: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-6.2-sol' }],
      },
      {
        providerInstanceId: 'antigravity',
        driverKind: 'antigravity',
        displayName: 'Antigravity',
        models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }],
      },
    ],
  };
  const partitioned = partitionModelsByFavorites(caps, toggledOff.favorites);
  assert.deepEqual(
    partitioned.favorites.map((m) => m.modelId),
    ['gpt-6.1-sol']
  );
  assert.deepEqual(
    partitioned.others.map((m) => m.modelId),
    ['gpt-6.2-sol', 'gemini-4-neon']
  );
});

test('threadGrouping separates working, completed, and settled with workspace priority', () => {
  const threads = [
    { threadId: 't-set', projectId: 'p1', status: 'completed', settled: true, updatedAt: '2026-11-26T09:00:00Z' },
    { threadId: 't-run', projectId: 'p2', status: 'running', settled: false, updatedAt: '2026-11-26T08:00:00Z' },
    { threadId: 't-wait', projectId: 'p1', status: 'waiting', settled: false, updatedAt: '2026-11-26T07:00:00Z' },
    { threadId: 't-done-other', projectId: 'p2', status: 'completed', settled: false, updatedAt: '2026-11-26T10:00:00Z' },
    { threadId: 't-done-local', projectId: 'p1', status: 'idle', settled: false, updatedAt: '2026-11-26T06:00:00Z' },
  ];

  assert.equal(classifyThreadBucket(threads[0]), 'settled');
  assert.equal(classifyThreadBucket(threads[1]), 'working');
  assert.equal(classifyThreadBucket(threads[2]), 'working');
  assert.equal(classifyThreadBucket(threads[3]), 'completed');

  const grouped = groupThreadsByBucket(threads, 'p1');
  assert.deepEqual(grouped.working.map((t) => t.threadId), ['t-wait', 't-run']);
  assert.deepEqual(grouped.completed.map((t) => t.threadId), ['t-done-local', 't-done-other']);
  assert.deepEqual(grouped.settled.map((t) => t.threadId), ['t-set']);
});

test('chatViewProvider source avoids broken Nerd Font glyphs, inline onclick, and keeps [hidden] bucket rule', () => {
  const src = readFileSync(new URL('../src/chatViewProvider.ts', import.meta.url), 'utf8');
  assert.equal(src.includes('\uE0A0'), false);
  assert.equal(src.includes('onclick='), false);
  assert.match(src, /\.thread-bucket\[hidden\]\s*\{\s*display:\s*none;/);
});

test('promptButtonsPure sanitizes configs, interpolates meeting templates, and builds payloads', () => {
  assert.equal(DEFAULT_PROMPT_BUTTONS.length, 4);
  assert.deepEqual(sanitizePromptButtons([]), []);

  const sanitized = sanitizePromptButtons([
    null,
    { label: '  ', prompt: 'ignored' },
    { label: 'Resumen rápido!', prompt: 'Dame resumen de {{workspace}}', mode: 'invalid' },
    { label: 'Resumen rápido!', prompt: 'Segundo resumen', icon: 'zap', mode: 'composer', includeSelection: true, askInput: true },
  ]);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].id, 'resumen-rapido');
  assert.equal(sanitized[0].mode, 'new_thread');
  assert.equal(sanitized[1].id, 'resumen-rapido-2');
  assert.equal(sanitized[1].mode, 'composer');
  assert.equal(sanitized[1].includeSelection, true);
  assert.equal(sanitized[1].askInput, true);

  assert.equal(hasInputPlaceholder('Tema: {{ input }}'), true);
  assert.equal(hasInputPlaceholder('Sin variable'), false);

  const interpolated = interpolatePromptTemplate(
    'Proyecto {{workspace}} en {{branch}} archivo {{file}}: {{input}}',
    { workspace: 'my-Tutor', branch: 'staging', file: 'src/app.ts', input: 'quitar logs' }
  );
  assert.equal(interpolated, 'Proyecto my-Tutor en staging archivo src/app.ts: quitar logs');

  const withPlaceholders = buildPromptButtonPayload(
    {
      id: 't1',
      label: 'Tarea',
      prompt: 'Revisa {{file}} en {{branch}}: {{input}}',
      title: 'Reunión: {{input}}',
      includeSelection: true,
    },
    {
      input: 'revisar permisos',
      branch: 'main',
      workspaceName: 'app',
      selection: {
        filepath: '/repo/src/roles.ts',
        relativePath: 'src/roles.ts',
        startLine: 10,
        endLine: 15,
        languageId: 'typescript',
        text: 'export const role = true;',
      },
    }
  );
  assert.equal(withPlaceholders.title, 'Reunión: revisar permisos');
  assert.match(withPlaceholders.promptText, /^Revisa src\/roles\.ts en main: revisar permisos$/);
  assert.match(withPlaceholders.message, /Contexto desde `src\/roles\.ts:10-15`:/);

  const withoutPlaceholder = buildPromptButtonPayload(
    { id: 't2', label: 'Simple', prompt: 'Analiza cambios' },
    { input: 'enfócate en rendimiento' }
  );
  assert.equal(withoutPlaceholder.promptText, 'Analiza cambios\n\nenfócate en rendimiento');
});
