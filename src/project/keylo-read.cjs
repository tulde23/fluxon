#!/usr/bin/env node
/*
 * Hands secrets Fluxon itself must hold (an iOS build's App Store Connect key, the Mac's keychain
 * password) back to Fluxon from inside one `keylo run` (2026-12-16), so a build asks Windows Hello
 * once rather than once per `keylo get`. keylo-steps.cjs does the same for the Android build's steps.
 *
 *   keylo run --file FLUXON_READ_0=… --env FLUXON_READ_1=… -- node keylo-read.cjs
 *
 * FLUXON_SECRETS names the variables Keylo filled; FLUXON_FILES those of them that hold a file's
 * path (`--file`, as a private key is handed over), whose contents are sent instead. The values
 * go to FLUXON_KEYLO_RETURN, a named pipe (Windows) or a socket in a private folder that Fluxon
 * listens on for this run only, as one JSON line with FLUXON_KEYLO_NONCE, so nothing else can
 * answer in its place. Never on stdout, which Keylo redacts, and never in a message: what this
 * prints is fixed text and variable names only.
 */
'use strict';

const { readFileSync } = require('node:fs');
const { createConnection } = require('node:net');

function fail(message) {
  console.error(`fluxon: keylo-read: ${message}`);
  process.exit(2);
}

const address = process.env.FLUXON_KEYLO_RETURN;
const nonce = process.env.FLUXON_KEYLO_NONCE;

if (!address || !nonce) {
  fail('started without a place to send the values');
}

const names = (process.env.FLUXON_SECRETS || '').split(',').filter(Boolean);
const files = new Set((process.env.FLUXON_FILES || '').split(',').filter(Boolean));
const values = {};

for (const name of names) {
  const value = process.env[name];

  if (value === undefined) {
    fail(`Keylo didn't set ${name}`);
  }

  if (files.has(name)) {
    try {
      values[name] = readFileSync(value).toString('base64');
    } catch (error) {
      fail(`the file in ${name} couldn't be read (${(error && error.code) || 'error'})`);
    }
  } else {
    values[name] = Buffer.from(value, 'utf8').toString('base64');
  }
}

const socket = createConnection(address);

socket.on('connect', () => socket.end(`${JSON.stringify({ nonce, values })}\n`));
socket.on('error', (error) => fail(`Fluxon couldn't be reached (${(error && error.code) || 'error'})`));
socket.on('close', (hadError) => {
  if (!hadError) {
    process.exit(0);
  }
});
