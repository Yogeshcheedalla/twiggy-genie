import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, escapeHtml } from '../public/markdown.js';

/* The reply bubble used to print the model's markdown literally, so these pin the
 * three things a reader saw: asterisks, a raw pipe table, and a list flattened into
 * one line. The width case is the table: it has to come out as rows, not a <table>,
 * because the bubble is 390px wide on a phone. */

test('bold and headings lose their asterisks and hashes', () => {
  const html = renderMarkdown('**Breakfast options**\n\n### Under 200');
  assert.match(html, /<strong>Breakfast options<\/strong>/);
  assert.match(html, /class="md-h">Under 200/);
  assert.ok(!html.includes('**'));
  assert.ok(!html.includes('###'));
});

test('a pipe table becomes rows, not a table', () => {
  const reply = [
    '| Restaurant | Cuisine | Price | ETA |',
    '| --- | --- | --- | --- |',
    '| Tadka Cafe 73 | North Indian | Rs 272 | 34 min |',
    '| Dosa Co 25 | South Indian | Rs 210 | 25 min |',
  ].join('\n');
  const html = renderMarkdown(reply);
  assert.ok(!html.includes('<table'), 'no table element: it does not fit a phone bubble');
  assert.ok(!html.includes('|'), 'no pipes reach the reader');
  assert.ok(!html.includes('---'));
  assert.equal((html.match(/class="md-row"/g) ?? []).length, 2);
  assert.match(html, /md-title">Tadka Cafe 73</);
  assert.match(html, /North Indian · Rs 272 · 34 min/);
});

test('lists become list items', () => {
  const html = renderMarkdown('- idli\n- dosa\n\n1. pay\n2. eat');
  assert.equal((html.match(/<li>/g) ?? []).length, 4);
  assert.match(html, /<ul><li>idli<\/li><li>dosa<\/li><\/ul>/);
  assert.match(html, /<ol><li>pay<\/li><li>eat<\/li><\/ol>/);
});

test('a stray asterisk or pipe is dropped, not shown', () => {
  const html = renderMarkdown('Veg only * | under 300');
  assert.ok(!html.includes('*'));
  assert.ok(!html.includes('|'));
  assert.match(html, /Veg only/);
});

test('markup in the reply is escaped, never rendered', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)> **bold** [click](javascript:alert(1))');
  assert.ok(!html.includes('<img'));
  assert.match(html, /&lt;img/);
  assert.ok(!html.includes('<a href'), 'a javascript: target must not become a link');
  assert.match(html, /<strong>bold<\/strong>/);
});

test('escapeHtml covers the five characters that matter', () => {
  assert.equal(escapeHtml(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;');
});
