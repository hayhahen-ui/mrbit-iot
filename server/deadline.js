'use strict';

// The same abort cancels actual I/O and releases the turn even when an
// injected adapter ignores its signal. Always observe late rejections.
async function stage(parent, milliseconds, name, action) {
  parent.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const timer = setTimeout(() => controller.abort(new Error(name + '_timeout')), milliseconds);
  let rejectAbort;
  const stopped = new Promise((_, reject) => { rejectAbort = () => reject(signal.reason); });
  signal.addEventListener('abort', rejectAbort, { once: true });
  try {
    const value = await Promise.race([action(signal), stopped]);
    signal.throwIfAborted();
    return value;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', rejectAbort);
  }
}

function budget(value, maximum) {
  return Math.max(1, Math.min(maximum, Math.floor(Number(value) || maximum)));
}

module.exports = { stage, budget };
