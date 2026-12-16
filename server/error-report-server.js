#!/usr/bin/env node
// Receives the error reports that "Send Report" in HTML & CSS Workflow Optimizer sends, and saves each one as a
// JSON file. Needs only Node.js (18 or later), no packages.
//
//   node error-report-server.js            start (http://127.0.0.1:8787, reports in ./reports next to this file)
//   node error-report-server.js list [N]   show the newest N reports (default 10)
//
// Environment: PORT (8787), HOST (127.0.0.1), REPORTS_DIR (./reports next to this file).
// It listens on this computer only; Tailscale Funnel (or another HTTPS proxy) makes it reachable from outside.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const LIMITS = {
  bodyBytes: 16 * 1024,
  perTenMinutes: 30,
  perDay: 500,
  keepFiles: 5000,
};
const TEN_MINUTES = 10 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const TEXT_FIELDS = { time: 40, extension: 40, vscode: 40, os: 120, uiLanguage: 20, feature: 100, error: 4000, errorTime: 40, description: 2000 };

/** Keeps only the fields a report has, with their types and lengths; anything else is dropped. */
function cleanReport(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.schema !== 1) return undefined;
  const report = { schema: 1 };
  for (const [key, max] of Object.entries(TEXT_FIELDS)) {
    if (typeof input[key] === 'string') report[key] = input[key].slice(0, max);
  }
  if (input.details && typeof input.details === 'object' && !Array.isArray(input.details)) {
    report.details = Object.fromEntries(
      Object.entries(input.details)
        .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
        .slice(0, 20)
        .map(([k, v]) => [k.slice(0, 50), typeof v === 'string' ? v.slice(0, 200) : v]),
    );
  }
  if (!report.error && !report.description) return undefined;
  return report;
}

/** Deletes the oldest reports beyond the limit, so the disk never fills up. */
function prune(dir, keep) {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(dir, f), { force: true });
}

/** The report server. `now` is for tests. */
function createReportServer({ dir, limits = LIMITS, now = () => Date.now(), log = () => {} }) {
  fs.mkdirSync(dir, { recursive: true });
  const accepted = [];

  const server = http.createServer((req, res) => {
    let answered = false;
    const reply = (status, body) => {
      if (answered) return;
      answered = true;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    const url = (req.url || '').split('?')[0];
    if (url === '/health' && req.method === 'GET') return reply(200, { ok: true });
    if (url !== '/report') return reply(404, { ok: false, error: 'not found' });
    if (req.method !== 'POST') return reply(405, { ok: false, error: 'use POST' });
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reply(415, { ok: false, error: 'send JSON' });
    if (Number(req.headers['content-length'] || 0) > limits.bodyBytes) {
      reply(413, { ok: false, error: 'report too large' });
      return req.destroy();
    }

    const t = now();
    while (accepted.length && accepted[0] <= t - DAY) accepted.shift();
    const lastTen = accepted.filter(x => x > t - TEN_MINUTES).length;
    if (lastTen >= limits.perTenMinutes || accepted.length >= limits.perDay) {
      log(`refused a report: too many reports (${lastTen} in 10 minutes, ${accepted.length} today)`);
      reply(429, { ok: false, error: 'too many reports, try again later' });
      return req.resume();
    }
    accepted.push(t);

    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limits.bodyBytes) {
        reply(413, { ok: false, error: 'report too large' });
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on('error', () => {});
    req.on('end', () => {
      if (answered) return;
      let report;
      try {
        report = cleanReport(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        report = undefined;
      }
      if (!report) return reply(400, { ok: false, error: 'not an error report' });
      const id = crypto.randomBytes(5).toString('hex');
      const received = new Date(t).toISOString();
      const file = path.join(dir, `${received.replace(/[:.]/g, '-')}-${id}.json`);
      try {
        fs.writeFileSync(file, `${JSON.stringify({ id, received, report }, null, 2)}\n`, { mode: 0o600 });
        prune(dir, limits.keepFiles);
      } catch (err) {
        log(`could not save a report: ${err.message}`);
        return reply(500, { ok: false, error: 'could not save the report' });
      }
      log(`report ${id}: ${report.feature || '?'} · ${(report.error || report.description || '').split('\n')[0].slice(0, 100)}`);
      reply(200, { ok: true, id });
    });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 50;
  return server;
}

/** The newest reports, newest first. */
function listReports(dir, count = 10) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().reverse().slice(0, count)
    .map(f => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      } catch {
        return undefined;
      }
    })
    .filter(Boolean);
}

function main() {
  const dir = path.resolve(process.env.REPORTS_DIR || path.join(__dirname, 'reports'));
  if (process.argv[2] === 'list') {
    const reports = listReports(dir, Number(process.argv[3]) || 10);
    if (!reports.length) console.log(`No reports in ${dir}`);
    for (const { id, received, report } of reports) {
      console.log(`${received}  ${id}  v${report.extension || '?'}  VS Code ${report.vscode || '?'}  ${report.os || ''}`);
      console.log(`  ${report.feature || ''}${report.details ? `  ${JSON.stringify(report.details)}` : ''}`);
      if (report.error) console.log(`  Error: ${report.error}`);
      if (report.description) console.log(`  Description: ${report.description}`);
      console.log('');
    }
    return;
  }
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '127.0.0.1';
  const server = createReportServer({ dir, log: m => console.log(`${new Date().toISOString()} ${m}`) });
  server.listen(port, host, () => console.log(`Error report server on http://${host}:${port} · reports are saved in ${dir}`));
}

module.exports = { createReportServer, cleanReport, listReports, LIMITS };
if (require.main === module) main();
