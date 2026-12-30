'use strict';

window.watchSession = function (onChange = () => {}, input) {
  const warningMs = 30 * 60 * 1000;
  const banner = document.getElementById('session-warning');
  const message = document.getElementById('session-countdown');
  const clock = () => window.performance?.now() ?? Date.now();
  let channel;
  let generation = 0;
  let timer;
  let deadline = null;
  let expired = false;

  if (input) {
    document.getElementById('session-login').addEventListener('click', event => {
      event.preventDefault();
      input.focus();
      input.scrollIntoView({ block: 'center' });
    });
  }

  function tick() {
    const remaining = deadline - clock();
    if (remaining <= 0) {
      apply({ authenticated: false, expired: true });
      refresh();
      return;
    }
    if (remaining > warningMs) {
      timer = setTimeout(tick, remaining - warningMs);
      return;
    }
    const unit = remaining > 60000 ? 60000 : 1000;
    const amount = Math.ceil(remaining / unit);
    message.textContent = 'Phiên đăng nhập còn ' + amount + (unit === 60000 ? ' phút.' : ' giây.');
    banner.hidden = false;
    timer = setTimeout(tick, remaining - (amount - 1) * unit);
  }

  function apply(info) {
    generation++;
    clearTimeout(timer);
    deadline = null;
    expired = Boolean(info.expired);
    banner.hidden = !expired;
    if (expired) message.textContent = 'Phiên đăng nhập đã hết hạn.';
    onChange(info);
    if (info.authenticated) {
      // Server duration avoids using the device's wall clock, including after a clock change.
      const duration = Number.isFinite(info.expiresInSeconds)
        ? info.expiresInSeconds * 1000
        : Date.parse(info.expiresAt) - Date.now();
      if (duration <= 0) {
        apply({ authenticated: false, expired: true });
      } else if (Number.isFinite(duration)) {
        deadline = clock() + duration;
        tick();
      }
    }
  }

  async function refresh(reason) {
    const version = ++generation;
    try {
      const response = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return;
      const info = await response.json();
      if (version !== generation || typeof info.authenticated !== 'boolean') return;
      // Max-Age may have removed the cookie before the server could see it expire.
      if (!info.authenticated && reason !== 'logout' && (deadline !== null || expired)) {
        info.expired = true;
      }
      apply(info);
    } catch {
      // Keep the existing deadline while offline.
    }
  }

  function disableChannel() {
    try {
      channel?.close();
    } catch {
      // Cross-tab messaging is optional.
    }
    channel = null;
  }

  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel('mrbit-auth');
      channel.onmessage = event => refresh(event.data);
    }
  } catch {
    disableChannel();
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) refresh();
  });
  window.addEventListener('online', () => refresh());
  refresh();

  return {
    refresh,
    changed(info) {
      apply(info);
      try {
        channel?.postMessage(info.authenticated ? 'login' : 'logout');
      } catch {
        disableChannel();
      }
    }
  };
};
