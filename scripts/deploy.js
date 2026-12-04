'use strict';

const fs = require('fs');
const https = require('https');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const sourceRoot = path.join(projectRoot, 'src');
const token = process.env.SCREEPS_TOKEN;
const branch = process.env.SCREEPS_BRANCH || 'develop';
const hostname = process.env.SCREEPS_HOST || 'screeps.com';

if (!token) {
    console.error('Missing SCREEPS_TOKEN environment variable.');
    console.error('Create a Screeps auth token, then set it in your user environment.');
    process.exit(1);
}

function loadModules() {
    const modules = {};

    function visit(directory) {
        const entries = fs.readdirSync(directory, { withFileTypes: true });

        for (const entry of entries) {
            const filePath = path.join(directory, entry.name);

            if (entry.isDirectory()) {
                visit(filePath);
                continue;
            }

            if (!entry.isFile() || path.extname(entry.name) !== '.js') {
                continue;
            }

            const relativePath = path.relative(sourceRoot, filePath);
            const moduleName = relativePath
                .slice(0, -path.extname(relativePath).length)
                .split(path.sep)
                .join('/');

            modules[moduleName] = fs.readFileSync(filePath, 'utf8');
        }
    }

    visit(sourceRoot);

    if (!modules.main) {
        throw new Error('src/main.js was not found.');
    }

    return modules;
}

function deploy() {
    const modules = loadModules();
    const body = JSON.stringify({ branch, modules });

    console.log(
        `Deploying ${Object.keys(modules).length} module(s) to ` +
        `${hostname}, branch "${branch}"...`
    );

    const request = https.request({
        hostname,
        port: 443,
        path: '/api/user/code',
        method: 'POST',
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(body),
            'X-Token': token
        }
    }, response => {
        let responseBody = '';

        response.setEncoding('utf8');
        response.on('data', chunk => {
            responseBody += chunk;
        });
        response.on('end', () => {
            let result;

            try {
                result = JSON.parse(responseBody);
            } catch (error) {
                result = null;
            }

            if (response.statusCode >= 200 &&
                response.statusCode < 300 &&
                result && result.ok === 1) {
                console.log(`Deployment completed: ${hostname}/${branch}`);
                return;
            }

            console.error(`Deployment failed with HTTP ${response.statusCode}.`);
            console.error(responseBody || '(empty response)');

            if (response.statusCode === 429) {
                console.error(
                    `Rate limit resets at: ${response.headers['x-ratelimit-reset'] || 'unknown'}`
                );
            }

            process.exitCode = 1;
        });
    });

    request.setTimeout(30000, () => {
        request.destroy(new Error('Request timed out after 30 seconds.'));
    });
    request.on('error', error => {
        console.error(`Deployment request failed: ${error.message}`);
        process.exitCode = 1;
    });
    request.end(body);
}

try {
    deploy();
} catch (error) {
    console.error(`Deployment preparation failed: ${error.message}`);
    process.exit(1);
}
