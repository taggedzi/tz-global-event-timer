'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PLACEHOLDERS = {
  password: '<%= htmlWebpackPlugin.options.passwordProtectionEnabled %>',
  policy: '<%= htmlWebpackPlugin.options.contentSecurityPolicy %>',
  referrer: '<%= htmlWebpackPlugin.options.referrerPolicy %>',
  title: '<%= htmlWebpackPlugin.options.title %>',
  favicon: '<%= htmlWebpackPlugin.files.favicon %>'
};

function escapeAttribute(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

function escapeText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
}

function renderIndexHtml(template, options) {
  if (typeof template !== 'string' || !template.includes('</head>')) {
    throw new Error('index template is missing </head>');
  }
  const scriptSrc = String(options.scriptSrc);
  if (!/^main\.[a-f0-9]{8,}\.js$/.test(scriptSrc)) {
    throw new Error('script is not a content-hashed main file: ' + scriptSrc);
  }
  const faviconHref = String(options.faviconHref);
  if (!faviconHref || /[\\/]/.test(faviconHref)) {
    throw new Error('favicon href must be a file name: ' + faviconHref);
  }
  let html = template;
  const replacements = [
    [PLACEHOLDERS.password, escapeAttribute(options.passwordProtectionEnabled)],
    [PLACEHOLDERS.policy, escapeAttribute(options.contentSecurityPolicy)],
    [PLACEHOLDERS.referrer, escapeAttribute(options.referrerPolicy)],
    [PLACEHOLDERS.title, escapeText(options.title)],
    [PLACEHOLDERS.favicon, escapeAttribute(faviconHref)]
  ];
  for (const [token, value] of replacements) {
    if (!html.includes(token)) throw new Error('template is missing ' + token);
    html = html.replaceAll(token, value);
  }
  if (html.includes('<%')) throw new Error('template markers remain');
  const tags = [
    '    <link rel="icon" href="' + escapeAttribute(faviconHref) + '">',
    '    <script defer src="' + escapeAttribute(scriptSrc) + '"></script>',
    ''
  ].join('\n');
  return html.replace('</head>', tags + '</head>');
}

function mainScript(compilation) {
  const entry = compilation.entrypoints.get('main');
  if (!entry) throw new Error('webpack entry main is missing');
  const files = entry.getFiles().filter(name => /^main\.[a-f0-9]{8,}\.js$/.test(name));
  if (files.length !== 1) {
    throw new Error('expected one content-hashed main script, found ' + (files.join(', ') || 'none'));
  }
  return files[0];
}

class EmitIndexHtmlPlugin {
  constructor(options) {
    this.options = options;
  }

  apply(compiler) {
    const pluginName = 'EmitIndexHtmlPlugin';
    compiler.hooks.thisCompilation.tap(pluginName, compilation => {
      const { Compilation } = compiler.webpack;
      const { RawSource } = compiler.webpack.sources;
      compilation.hooks.processAssets.tap(
        { name: pluginName, stage: Compilation.PROCESS_ASSETS_STAGE_REPORT },
        () => {
          const templatePath = path.resolve(compiler.context, this.options.template);
          const faviconPath = path.resolve(compiler.context, this.options.favicon);
          compilation.fileDependencies.add(templatePath);
          compilation.fileDependencies.add(faviconPath);
          // A thrown processAssets hook makes webpack-cli exit watch mode.
          try {
            const faviconHref = path.basename(faviconPath);
            const template = fs.readFileSync(templatePath, 'utf8');
            const faviconBytes = fs.readFileSync(faviconPath);
            const html = renderIndexHtml(template, {
              passwordProtectionEnabled: this.options.passwordProtectionEnabled,
              contentSecurityPolicy: this.options.contentSecurityPolicy,
              referrerPolicy: this.options.referrerPolicy,
              title: this.options.title,
              faviconHref,
              scriptSrc: mainScript(compilation)
            });
            const filename = this.options.filename || 'index.html';
            if (compilation.getAsset(filename)) throw new Error(filename + ' already exists');
            if (compilation.getAsset(faviconHref)) throw new Error(faviconHref + ' already exists');
            compilation.emitAsset(filename, new RawSource(html));
            compilation.emitAsset(faviconHref, new RawSource(faviconBytes));
          } catch (error) {
            compilation.errors.push(error instanceof Error ? error : new Error(String(error)));
          }
        }
      );
    });
  }
}

module.exports = { EmitIndexHtmlPlugin, renderIndexHtml };
