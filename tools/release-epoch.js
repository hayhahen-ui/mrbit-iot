'use strict';

// Stable release input shared by the compiler and packager. Callers may supply
// a different explicit epoch, but neither step reads the wall clock.
const DEFAULT_RELEASE_EPOCH = '1798352324';

function releaseEpoch(raw = process.env.SOURCE_DATE_EPOCH) {
  const value = raw ?? DEFAULT_RELEASE_EPOCH;
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value) || Number(value) > 4294967295) {
    throw new Error('SOURCE_DATE_EPOCH must be an unsigned 32-bit Unix timestamp in seconds');
  }
  return String(Number(value));
}

function releaseTimestamp() {
  return new Date(Number(releaseEpoch()) * 1000).toISOString();
}

if (require.main === module) process.stdout.write(releaseEpoch() + '\n');
module.exports = { releaseTimestamp };
