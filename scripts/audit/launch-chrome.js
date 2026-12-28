'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const chromeLauncher = require('chrome-launcher');
const puppeteer = require('puppeteer-core');

// Own the temporary directory so the launcher cannot synchronously delete
// a locked Windows profile and discard the results of an entire audit.
async function launchAuditChrome() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp, 'umatools-audit-'));
  async function removeProfile() {
    if (path.dirname(profile) !== temp || (await fs.realpath(profile)) !== profile) {
      throw new Error('Chrome profile path changed during the audit');
    }
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  let chrome;
  try {
    chrome = await chromeLauncher.launch({
      userDataDir: profile,
      chromeFlags: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
  } catch (error) {
    await removeProfile();
    throw error;
  }

  let browser;
  async function connect() {
    browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${chrome.port}` });
    return browser;
  }

  async function close() {
    try {
      // Lighthouse manages its own connection. Attach only after it finishes.
      if (!browser) await connect();
      if (browser.connected) await browser.close();
    } finally {
      chrome.kill();
      await removeProfile();
    }
  }

  return { port: chrome.port, connect, close };
}

module.exports = { launchAuditChrome };
