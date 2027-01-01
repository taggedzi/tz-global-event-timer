const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { renderIndexHtml } = require('../../scripts/emit-index-html.cjs');
const { contentSecurityPolicy, referrerPolicy } = require('../../scripts/security-headers.cjs');

const template = readFileSync('src/index.html', 'utf8');

function render(overrides = {}) {
  return renderIndexHtml(template, {
    passwordProtectionEnabled: false,
    contentSecurityPolicy,
    referrerPolicy,
    title: 'Global Event Timer',
    faviconHref: 'event-timer.svg',
    scriptSrc: 'main.0123456789abcdef0123.js',
    ...overrides
  });
}

test('fills the production template without html-minifier', () => {
  const html = render();
  assert.equal(html.includes('<%'), false);
  assert.equal(html.includes('html-minifier'), false);
  assert.match(html, /<html lang="en" data-password-protection="false">/);
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
  assert.equal(html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)[1], contentSecurityPolicy);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.match(html, /<title>Global Event Timer<\/title>/);
  assert.match(html, />Global Event Timer</);
  assert.match(html, /<img src="event-timer.svg" width="32" height="32" alt="">/);
  assert.match(html, /<link rel="icon" href="event-timer.svg">/);
  assert.match(html, /<script defer src="main\.0123456789abcdef0123\.js"><\/script>\s*<\/head>/);
  assert.equal([...html.matchAll(/<script\b[^>]*\bsrc=/gi)].length, 1);
});

test('writes password protection true when the build option is enabled', () => {
  assert.match(render({ passwordProtectionEnabled: true }), /data-password-protection="true"/);
});

test('rejects a script that is not a content-hashed main file', () => {
  assert.throws(() => render({ scriptSrc: 'main.js' }), /content-hashed/);
});
