'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const webpack = require('webpack');
const { EmitIndexHtmlPlugin } = require('../../scripts/emit-index-html.cjs');

const TEMPLATE_MARKER_INITIAL = 'TEMPLATE_MARKER_INITIAL';
const TEMPLATE_MARKER_EDITED = 'TEMPLATE_MARKER_EDITED';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(String(child)));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function templateSource(marker) {
  return [
    '<!DOCTYPE html>',
    '<html lang="en" data-password-protection="<%= htmlWebpackPlugin.options.passwordProtectionEnabled %>">',
    '<head>',
    '<meta http-equiv="Content-Security-Policy" content="<%= htmlWebpackPlugin.options.contentSecurityPolicy %>">',
    '<meta name="referrer" content="<%= htmlWebpackPlugin.options.referrerPolicy %>">',
    '<title><%= htmlWebpackPlugin.options.title %></title>',
    '<!-- ' + marker + ' -->',
    '</head>',
    '<body>',
    '<img src="<%= htmlWebpackPlugin.files.favicon %>" alt="">',
    '</body>',
    '</html>',
    ''
  ].join('\n');
}

// Webpack registers Watchpack on a later tick. An edit before that scan records
// mtimes is absorbed and does not schedule another compilation.
async function waitUntilWatcherQuiet(compiler, state, previousWatcher) {
  const started = Date.now();
  while (compiler.watchFileSystem.watcher === previousWatcher) {
    if (Date.now() - started >= 8000) assert.fail('watcher was not armed');
    await sleep(20);
  }
  let lastCount = state.count;
  let quietSince = Date.now();
  while (Date.now() - quietSince < 500) {
    if (Date.now() - started >= 8000) assert.fail('watcher did not become idle');
    if (state.count !== lastCount) {
      lastCount = state.count;
      quietSince = Date.now();
      if (state.error) throw state.error;
    }
    await sleep(20);
  }
}

async function waitForUpdate(state, previousCount, ready) {
  const started = Date.now();
  let sawCompilation = false;
  while (Date.now() - started < 8000) {
    if (state.count > previousCount) {
      sawCompilation = true;
      if (state.error) throw state.error;
      try {
        if (ready()) return 'updated';
      } catch {
        // Emit can still be replacing the output file.
      }
    }
    await sleep(50);
  }
  return sawCompilation ? 'stale' : 'none';
}

test('recompiles when the isolated template and favicon change', { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-index-html-watch-'));
  const distPath = path.join(root, 'dist');
  const entryPath = path.join(root, 'entry.js');
  const templatePath = path.join(root, 'index.html');
  const faviconPath = path.join(root, 'favicon.svg');
  const htmlPath = path.join(distPath, 'index.html');
  const emittedFaviconPath = path.join(distPath, 'favicon.svg');
  const initialFavicon = '<svg xmlns="http://www.w3.org/2000/svg" id="initial"></svg>\n';
  const editedFavicon = '<svg xmlns="http://www.w3.org/2000/svg" id="edited"></svg>\n';
  let compiler;
  let watching;

  try {
    fs.writeFileSync(entryPath, "'use strict';\nglobalThis.__watchEntry = 1;\n");
    fs.writeFileSync(templatePath, templateSource(TEMPLATE_MARKER_INITIAL));
    fs.writeFileSync(faviconPath, initialFavicon);

    const state = { count: 0, error: null };
    compiler = webpack({
      mode: 'development',
      context: root,
      entry: { main: entryPath },
      output: {
        path: distPath,
        filename: '[name].[contenthash].js'
      },
      devtool: false,
      performance: false,
      cache: false,
      infrastructureLogging: { level: 'error' },
      plugins: [
        new EmitIndexHtmlPlugin({
          title: 'Watch Fixture',
          passwordProtectionEnabled: false,
          contentSecurityPolicy: "default-src 'none'",
          referrerPolicy: 'no-referrer',
          favicon: faviconPath,
          filename: 'index.html',
          template: templatePath
        })
      ]
    });

    const watcherBeforeInitial = compiler.watchFileSystem.watcher;
    watching = compiler.watch({
      aggregateTimeout: 100,
      poll: 100,
      ignored: (file) => isInside(distPath, file)
    }, (err, stats) => {
      state.count += 1;
      if (err) {
        state.error = err;
      } else if (stats && stats.hasErrors()) {
        state.error = new Error(stats.toString({ preset: 'errors-warnings', colors: false }));
      } else {
        state.error = null;
      }
    });

    const initial = await waitForUpdate(state, 0, () => {
      return fs.existsSync(htmlPath) && fs.existsSync(emittedFaviconPath);
    });
    if (initial !== 'updated') assert.fail('initial compilation did not finish');
    if (state.error) throw state.error;

    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.match(html, /data-password-protection="false"/);
    const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
    assert.equal(scriptTags.length, 1);
    assert.match(html, /<script defer src="main\.[a-f0-9]{8,}\.js"><\/script>/);
    assert.deepEqual(fs.readFileSync(emittedFaviconPath), Buffer.from(initialFavicon));
    assert.match(html, /TEMPLATE_MARKER_INITIAL/);

    await waitUntilWatcherQuiet(compiler, state, watcherBeforeInitial);

    const countAfterInitial = state.count;
    const watcherDuringTemplateWatch = compiler.watchFileSystem.watcher;
    fs.writeFileSync(templatePath, templateSource(TEMPLATE_MARKER_EDITED));
    const templateResult = await waitForUpdate(state, countAfterInitial, () => {
      return fs.readFileSync(htmlPath, 'utf8').includes(TEMPLATE_MARKER_EDITED);
    });
    if (templateResult !== 'updated') {
      assert.fail(templateResult === 'none'
        ? 'no further compilation occurred within 8 seconds after editing the template'
        : 'a compilation occurred but dist/index.html did not contain the edited template marker');
    }

    await waitUntilWatcherQuiet(compiler, state, watcherDuringTemplateWatch);

    const countAfterTemplate = state.count;
    fs.writeFileSync(faviconPath, editedFavicon);
    const faviconResult = await waitForUpdate(state, countAfterTemplate, () => {
      const emitted = fs.readFileSync(emittedFaviconPath);
      const source = fs.readFileSync(faviconPath);
      const emittedHtml = fs.readFileSync(htmlPath, 'utf8');
      return emitted.equals(source) && emittedHtml.includes(TEMPLATE_MARKER_EDITED);
    });
    if (faviconResult !== 'updated') {
      assert.fail(faviconResult === 'none'
        ? 'no further compilation occurred within 8 seconds after editing the favicon'
        : 'a compilation occurred but the emitted favicon did not match the edited source');
    }
    assert.deepEqual(fs.readFileSync(emittedFaviconPath), Buffer.from(editedFavicon));
    assert.match(fs.readFileSync(htmlPath, 'utf8'), /TEMPLATE_MARKER_EDITED/);
  } finally {
    if (watching) {
      await new Promise((resolve) => watching.close(() => resolve()));
    }
    if (compiler) {
      await new Promise((resolve) => compiler.close(() => resolve()));
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('stays in watch mode when the template is invalid, then rebuilds the fix', { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-index-html-watch-'));
  const distPath = path.join(root, 'dist');
  const entryPath = path.join(root, 'entry.js');
  const templatePath = path.join(root, 'index.html');
  const faviconPath = path.join(root, 'favicon.svg');
  const htmlPath = path.join(distPath, 'index.html');
  let compiler;
  let watching;

  try {
    fs.writeFileSync(entryPath, "'use strict';\nglobalThis.__watchEntry = 1;\n");
    fs.writeFileSync(templatePath, templateSource(TEMPLATE_MARKER_INITIAL));
    fs.writeFileSync(faviconPath, '<svg xmlns="http://www.w3.org/2000/svg" id="initial"></svg>\n');

    const state = { count: 0, error: null, latest: null };
    compiler = webpack({
      mode: 'development',
      context: root,
      entry: { main: entryPath },
      output: {
        path: distPath,
        filename: '[name].[contenthash].js'
      },
      devtool: false,
      performance: false,
      cache: false,
      infrastructureLogging: { level: 'error' },
      plugins: [
        new EmitIndexHtmlPlugin({
          title: 'Watch Fixture',
          passwordProtectionEnabled: false,
          contentSecurityPolicy: "default-src 'none'",
          referrerPolicy: 'no-referrer',
          favicon: faviconPath,
          filename: 'index.html',
          template: templatePath
        })
      ]
    });

    const watcherBeforeInitial = compiler.watchFileSystem.watcher;
    watching = compiler.watch({
      aggregateTimeout: 100,
      poll: 100,
      ignored: (file) => isInside(distPath, file)
    }, (err, stats) => {
      const failed = Boolean(err) || Boolean(stats && stats.hasErrors());
      let message = '';
      if (err) message = err.message;
      else if (failed) message = stats.toString({ preset: 'errors-warnings', colors: false });
      state.latest = { fatal: err || null, failed, message };
      state.error = err || null;
      state.count += 1;
    });

    const initial = await waitForUpdate(state, 0, () => fs.existsSync(htmlPath));
    if (initial !== 'updated') assert.fail('initial compilation did not finish');
    if (state.latest.fatal || state.latest.failed) {
      assert.fail('initial compilation failed: ' + state.latest.message);
    }
    await waitUntilWatcherQuiet(compiler, state, watcherBeforeInitial);

    const countAfterInitial = state.count;
    fs.writeFileSync(templatePath, templateSource(TEMPLATE_MARKER_INITIAL).replace('</head>', '</hed>'));
    const brokenStarted = Date.now();
    while (state.count === countAfterInitial) {
      if (Date.now() - brokenStarted >= 8000) {
        assert.fail('no further compilation occurred within 8 seconds after breaking the template');
      }
      await sleep(50);
    }
    assert.equal(state.latest.fatal, null, 'invalid template closed the watcher: ' + state.latest.message);
    assert.equal(state.latest.failed, true);
    assert.match(state.latest.message, /index template is missing <\/head>/);
    const htmlDuringError = fs.readFileSync(htmlPath, 'utf8');
    assert.match(htmlDuringError, /TEMPLATE_MARKER_INITIAL/);
    assert.equal(htmlDuringError.includes('</hed>'), false);

    let lastCount = state.count;
    let quietSince = Date.now();
    const quietStarted = Date.now();
    while (Date.now() - quietSince < 500) {
      if (Date.now() - quietStarted >= 8000) assert.fail('watcher did not become idle after the template error');
      if (state.count !== lastCount) {
        lastCount = state.count;
        quietSince = Date.now();
      }
      await sleep(20);
    }

    const countAfterError = state.count;
    fs.writeFileSync(templatePath, templateSource('TEMPLATE_MARKER_RECOVERED'));
    const recovered = await waitForUpdate(state, countAfterError, () => {
      return fs.readFileSync(htmlPath, 'utf8').includes('TEMPLATE_MARKER_RECOVERED');
    });
    if (recovered !== 'updated') {
      assert.fail(recovered === 'none'
        ? 'no further compilation occurred within 8 seconds after fixing the template'
        : 'a compilation occurred but dist/index.html did not contain the fixed template');
    }
    assert.equal(state.latest.fatal, null);
    assert.equal(state.latest.failed, false);
  } finally {
    if (watching) {
      await new Promise((resolve) => watching.close(() => resolve()));
    }
    if (compiler) {
      await new Promise((resolve) => compiler.close(() => resolve()));
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
