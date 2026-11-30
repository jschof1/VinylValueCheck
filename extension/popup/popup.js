const els = {
  versionTag: document.getElementById('versionTag'),
  enabledToggle: document.getElementById('enabledToggle'),
  updateBanner: document.getElementById('updateBanner'),
  updateBannerText: document.getElementById('updateBannerText'),
  authStatus: document.getElementById('authStatus'),
  authBadge: document.getElementById('authBadge'),
  quotaStatus: document.getElementById('quotaStatus'),
  cacheCount: document.getElementById('cacheCount'),
  connectOAuthBtn: document.getElementById('connectOAuthBtn'),
  disconnectOAuthBtn: document.getElementById('disconnectOAuthBtn'),
  priceMode: document.getElementById('priceMode'),
  currency: document.getElementById('currency'),
  scanMode: document.getElementById('scanMode'),
  showNonMusicDot: document.getElementById('showNonMusicDot'),
  workerUrlInput: document.getElementById('workerUrlInput'),
  tokenInput: document.getElementById('tokenInput'),
  keyInput: document.getElementById('keyInput'),
  secretInput: document.getElementById('secretInput'),
  saveCredsBtn: document.getElementById('saveCredsBtn'),
  clearCacheBtn: document.getElementById('clearCacheBtn'),
  checkUpdatesBtn: document.getElementById('checkUpdatesBtn'),
  feedback: document.getElementById('feedback'),
  advancedDetails: document.getElementById('advancedDetails'),
};

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => resolve(res || {}));
  });
}

function showFeedback(text, kind = 'ok') {
  els.feedback.textContent = text;
  els.feedback.className = `feedback ${kind}`;
  els.feedback.hidden = false;
}

function isStoreManagedInstall() {
  const manifest = chrome.runtime?.getManifest?.();
  if (!manifest) return false;
  if (manifest.update_url) return true;
  if (Array.isArray(manifest.permissions) && !manifest.permissions.includes('alarms')) return true;
  return false;
}

function renderUpdateBanner(updateInfo) {
  if (isStoreManagedInstall()) {
    els.updateBanner.hidden = true;
    if (els.checkUpdatesBtn) els.checkUpdatesBtn.hidden = true;
    return;
  }
  if (updateInfo?.updateAvailable && updateInfo?.latestVersion) {
    els.updateBanner.href = updateInfo.downloadUrl || updateInfo.releaseUrl || '#';
    els.updateBannerText.textContent = `v${updateInfo.latestVersion} available`;
    els.updateBanner.hidden = false;
  } else {
    els.updateBanner.hidden = true;
  }
}

function renderStatus(state) {
  const s = state.settings || {};
  const authMode = state.authMode || 'none';
  const user = s.oauthUsername || s.username || '';

  if (chrome.runtime?.getManifest) {
    els.versionTag.textContent = `v${chrome.runtime.getManifest().version}`;
  }

  if (authMode === 'oauth') {
    els.authStatus.textContent = user ? `@${user}` : 'OAuth OK';
    els.authStatus.className = 'stat-value ok';
    els.authBadge.textContent = 'OAuth';
    els.authBadge.className = 'pill-badge ok';
    els.connectOAuthBtn.textContent = 'Reconnect Discogs';
    els.disconnectOAuthBtn.hidden = false;
  } else if (authMode === 'token') {
    els.authStatus.textContent = user ? `@${user}` : 'Token OK';
    els.authStatus.className = 'stat-value ok';
    els.authBadge.textContent = 'Token';
    els.authBadge.className = 'pill-badge ok';
    els.connectOAuthBtn.textContent = 'Connect Discogs';
    els.disconnectOAuthBtn.hidden = true;
  } else if (authMode === 'key_secret') {
    els.authStatus.textContent = 'App Key';
    els.authStatus.className = 'stat-value warn';
    els.authBadge.textContent = 'Key';
    els.authBadge.className = 'pill-badge warn';
    els.connectOAuthBtn.textContent = 'Connect Discogs';
    els.disconnectOAuthBtn.hidden = true;
  } else {
    els.authStatus.textContent = 'Not set';
    els.authStatus.className = 'stat-value err';
    els.authBadge.textContent = 'Offline';
    els.authBadge.className = 'pill-badge';
    els.connectOAuthBtn.textContent = 'Connect Discogs';
    els.disconnectOAuthBtn.hidden = true;
  }

  const rl = state.rateLimit || { remaining: 60, limit: 60, pausedMs: 0 };
  if (rl.pausedMs > 0) {
    els.quotaStatus.textContent = `Wait ${Math.ceil(rl.pausedMs / 1000)}s`;
    els.quotaStatus.className = 'stat-value warn';
  } else if (state.queueLength > 0) {
    els.quotaStatus.textContent = `${rl.remaining}/${rl.limit} (${state.queueLength}q)`;
    els.quotaStatus.className = rl.remaining <= 10 ? 'stat-value warn' : 'stat-value';
  } else {
    els.quotaStatus.textContent = `${rl.remaining}/${rl.limit}`;
    els.quotaStatus.className = rl.remaining <= 10 ? 'stat-value warn' : 'stat-value';
  }

  els.cacheCount.textContent = String(state.cache?.count ?? 0);
  renderUpdateBanner(state.updateInfo);
}

async function hydrate() {
  const state = await send({ type: 'VVC_GET_POPUP_SETTINGS' });
  const s = state.settings || {};
  els.enabledToggle.checked = s.enabled !== false;
  els.priceMode.value = s.priceMode || 'lowest';
  els.currency.value = s.currency || 'GBP';
  els.scanMode.value = s.scanMode || 'smart';
  els.showNonMusicDot.checked = s.showNonMusicDot !== false;
  els.workerUrlInput.value = s.workerUrl || '';
  els.tokenInput.value = s.token || '';
  els.keyInput.value = s.key || '';
  els.secretInput.value = s.secret || '';
  renderStatus(state);
}

async function updateSetting(patch) {
  await send({ type: 'VVC_SAVE_SETTINGS', patch });
  const state = await send({ type: 'VVC_GET_POPUP_SETTINGS' });
  renderStatus(state);
}

els.enabledToggle.addEventListener('change', () => updateSetting({ enabled: els.enabledToggle.checked }));
els.priceMode.addEventListener('change', () => updateSetting({ priceMode: els.priceMode.value }));
els.currency.addEventListener('change', () => updateSetting({ currency: els.currency.value }));
els.scanMode.addEventListener('change', () => updateSetting({ scanMode: els.scanMode.value }));
els.showNonMusicDot.addEventListener('change', () => updateSetting({ showNonMusicDot: els.showNonMusicDot.checked }));

els.connectOAuthBtn.addEventListener('click', async () => {
  const workerUrl = els.workerUrlInput.value.trim();
  if (!workerUrl) {
    els.advancedDetails.open = true;
    els.workerUrlInput.focus();
    showFeedback('Enter an OAuth Worker URL in Advanced first.', 'err');
    return;
  }

  els.connectOAuthBtn.disabled = true;
  els.connectOAuthBtn.textContent = 'Opening Discogs…';
  els.feedback.hidden = true;

  const res = await send({ type: 'VVC_START_OAUTH', workerUrl });

  els.connectOAuthBtn.disabled = false;
  if (res?.ok) {
    showFeedback(res.message || 'Connected to Discogs!', 'ok');
  } else {
    showFeedback(res?.error || 'Could not complete Discogs sign-in.', 'err');
  }
  const state = await send({ type: 'VVC_GET_POPUP_SETTINGS' });
  renderStatus(state);
});

els.disconnectOAuthBtn.addEventListener('click', async () => {
  await send({ type: 'VVC_DISCONNECT_OAUTH' });
  showFeedback('Signed out of Discogs OAuth.', 'ok');
  const state = await send({ type: 'VVC_GET_POPUP_SETTINGS' });
  renderStatus(state);
});

els.saveCredsBtn.addEventListener('click', async () => {
  const workerUrl = els.workerUrlInput.value.trim();
  const token = els.tokenInput.value.trim();
  const key = els.keyInput.value.trim();
  const secret = els.secretInput.value.trim();

  els.saveCredsBtn.disabled = true;
  els.saveCredsBtn.textContent = 'Testing…';
  els.feedback.hidden = true;

  await send({ type: 'VVC_SAVE_SETTINGS', patch: { workerUrl, token, key, secret } });
  const test = await send({ type: 'VVC_TEST_CREDENTIALS' });

  els.saveCredsBtn.disabled = false;
  els.saveCredsBtn.textContent = 'Save & Test';

  if (test?.ok) {
    showFeedback(test.message || 'Connected to Discogs!', 'ok');
  } else {
    showFeedback(test?.error || 'Saved settings.', 'err');
  }

  const state = await send({ type: 'VVC_GET_POPUP_SETTINGS' });
  renderStatus(state);
});

els.clearCacheBtn.addEventListener('click', async () => {
  const res = await send({ type: 'VVC_CLEAR_CACHE' });
  showFeedback(`Cleared ${res?.cleared ?? 0} saved prices.`, 'ok');
  const state = await send({ type: 'VVC_GET_POPUP_SETTINGS' });
  renderStatus(state);
});

els.checkUpdatesBtn.addEventListener('click', async () => {
  els.checkUpdatesBtn.disabled = true;
  els.checkUpdatesBtn.textContent = 'Checking…';
  const res = await send({ type: 'VVC_CHECK_UPDATES' });
  els.checkUpdatesBtn.disabled = false;
  els.checkUpdatesBtn.textContent = 'Check for Updates';
  renderUpdateBanner(res);
  if (res?.updateAvailable) {
    showFeedback(`New release v${res.latestVersion} is ready to download.`, 'ok');
  } else if (res?.ok) {
    showFeedback(`Up to date (v${res.currentVersion}).`, 'ok');
  } else {
    showFeedback('Could not reach GitHub Releases.', 'err');
  }
});

hydrate();
