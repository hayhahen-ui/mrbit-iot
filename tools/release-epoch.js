'use strict';

const fs = require('node:fs');
const path = require('node:path');

function releaseEpoch() {
  const epoch = fs.readFileSync(path.join(__dirname, '../firmware/release-epoch.txt'), 'utf8').trim();
  if (!/^[1-9]\d{9}$/.test(epoch) || Number(epoch) > 0xffffffff ||
      (process.env.SOURCE_DATE_EPOCH !== undefined && process.env.SOURCE_DATE_EPOCH !== epoch)) {
    throw new Error('SOURCE_DATE_EPOCH must match firmware/release-epoch.txt');
  }
  return epoch;
}

function releaseTimestamp() {
  return new Date(Number(releaseEpoch()) * 1000).toISOString();
}

if (require.main === module) process.stdout.write(releaseEpoch() + '\n');
module.exports = { releaseTimestamp };
