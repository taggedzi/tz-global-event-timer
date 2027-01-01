const path = require('path');
const fs = require('node:fs');
const { BannerPlugin } = require('webpack');
const { EmitIndexHtmlPlugin } = require('./scripts/emit-index-html.cjs');
const { contentSecurityPolicy, referrerPolicy } = require('./scripts/security-headers.cjs');

module.exports = {
    entry: {
        main: './src/js/main.js'
    }, 
    output: {
        path: path.resolve(__dirname, 'dist'),
        filename: '[name].[contenthash].js',
        clean: true
    },
    // loaders
    module: {
        rules: [
            {test: /\.css$/, use: ['style-loader', 'css-loader']}
        ]
    },
    // plugins
    plugins: [
        new BannerPlugin({
            banner: fs.readFileSync(path.resolve(path.dirname(require.resolve('fflate')), '../LICENSE'), 'utf8')
        }),
        // html-webpack-plugin depends on html-minifier-terser 6.1.0. Emit the page without it.
        new EmitIndexHtmlPlugin({
            title: 'Global Event Timer',
            // Controls password protection when creating and opening event links.
            // Anyone who enables and hosts it takes responsibility for doing so.
            passwordProtectionEnabled: false,
            contentSecurityPolicy,
            referrerPolicy,
            favicon: path.resolve(__dirname, 'src/event-timer.svg'),
            filename: 'index.html',
            template: path.resolve(__dirname, 'src/index.html')
        })
    ]
}
