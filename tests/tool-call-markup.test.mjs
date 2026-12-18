import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDsmlToolCalls, stripDsmlMarkup } from '../vue-app/src/utils/tool-call-markup.js';
import { requestToolChat } from '../vue-app/src/api/image-agent.js';

const dsml = `好的，我来读取网页。
<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="read_url">
<｜｜DSML｜｜ parameter name="url" string="true">https://example.com/a?x=1&y=2</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
<｜｜DSML｜｜ invoke name="web_search">
<｜｜DSML｜｜ parameter name="query" string="true">现在日本首相是谁</｜｜DSML｜｜ parameter>
<｜｜DSML｜｜ parameter name="count" string="false">3</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`;

const settings = {
  chatBaseUrl: 'https://api.test/v1',
  chatApiKey: 'test',
  chatModel: 'deepseek-chat',
  chatWebSearch: false,
};

test('dsml tool calls are parsed and hidden from content', () => {
  const parsed = parseDsmlToolCalls(dsml);
  assert.equal(parsed.content, '好的，我来读取网页。');
  assert.equal(parsed.calls.length, 2);
  assert.equal(parsed.calls[0].function.name, 'read_url');
  assert.deepEqual(JSON.parse(parsed.calls[0].function.arguments), {
    url: 'https://example.com/a?x=1&y=2',
  });
  assert.equal(parsed.calls[1].function.name, 'web_search');
  assert.deepEqual(JSON.parse(parsed.calls[1].function.arguments), {
    query: '现在日本首相是谁',
    count: 3,
  });
  assert.doesNotMatch(stripDsmlMarkup(dsml), /DSML|invoke|parameter/i);
  assert.equal(stripDsmlMarkup('hello < world'), 'hello < world');
});

test('dsml variants with single bars and function_calls are supported', () => {
  const single = '<｜DSML｜function_calls><｜DSML｜invoke name="read_url"><｜DSML｜parameter name="url" string="true">https://a.test</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>';
  const parsed = parseDsmlToolCalls(single);
  assert.equal(parsed.content, '');
  assert.equal(parsed.calls.length, 1);
  assert.deepEqual(JSON.parse(parsed.calls[0].function.arguments), {
    url: 'https://a.test',
  });
  assert.equal(stripDsmlMarkup('正文<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke'), '正文');
});

test('requestToolChat converts non-streaming dsml content to tool_calls', async () => {
  const fetchApi = async () =>
    new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: dsml } }] }), {
      headers: { 'content-type': 'application/json' },
    });
  const result = await requestToolChat(fetchApi, settings, [{ role: 'user', content: '查一下' }], undefined, undefined, []);
  assert.equal(result.content, '好的，我来读取网页。');
  assert.equal(result.tool_calls.length, 2);
  assert.equal(result.tool_calls[0].function.name, 'read_url');
  assert.equal(result.tool_calls[1].function.name, 'web_search');
});

test('requestToolChat hides dsml split across stream chunks and still returns tool_calls', async () => {
  const chunks = [
    '好的，我来读取网页。\n<｜｜DS',
    'ML｜｜ calls>\n<｜｜DSML｜｜ invoke name="read_url">\n<｜｜DSML｜｜ parameter name="url" string="true">https://example.com/a',
    '</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>',
  ];
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const content of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  const fetchApi = async () =>
    new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const seen = [];
  const result = await requestToolChat(
    fetchApi,
    settings,
    [{ role: 'user', content: '读一下' }],
    undefined,
    (content, reasoning, toolCalls) => seen.push({ content, reasoning, toolCalls }),
    [],
  );
  assert.ok(seen.length > 0);
  for (const chunk of seen) {
    assert.doesNotMatch(chunk.content, /DSML|invoke|parameter/i);
  }
  assert.equal(result.content, '好的，我来读取网页。');
  assert.equal(result.tool_calls.length, 1);
  assert.equal(result.tool_calls[0].function.name, 'read_url');
  assert.deepEqual(JSON.parse(result.tool_calls[0].function.arguments), {
    url: 'https://example.com/a',
  });
});
