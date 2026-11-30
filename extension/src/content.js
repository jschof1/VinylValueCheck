// Vinyl Value Check — YouTube Content Script
// Injects Shadow DOM circular Discogs price badges onto YouTube video thumbnails & watch pages.

(() => {
  if (window.__VVC_INITIALIZED__) return;
  window.__VVC_INITIALIZED__ = true;

  const H = window.__VVC_HELPERS__;
  if (!H) return;

  const CARD_SELECTORS = [
    'ytd-rich-grid-media',
    'yt-lockup-view-model',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-playlist-panel-video-renderer',
  ].join(',');

  let settings = {
    enabled: true,
    currency: 'GBP',
    priceMode: 'lowest',
    scanMode: 'smart',
    showNonMusicDot: true,
    hasToken: false,
    authMode: 'none',
  };

  let rateLimitState = { remaining: 60, limit: 60, pausedMs: 0, pacingMode: 'burst' };
  let queueStatus = { queueLength: 0, playlistQueueLength: 0, queuePaused: false };

  // Track mounted thumbnail badges, watch bar, and playlist digging bar
  const thumbMap = new Map(); // thumbEl -> badgeState
  const videoIdToBadges = new Map(); // videoId -> Set<badgeState>
  let watchBarState = null;
  let activePopover = null; // { anchorEl, badgeState }

  // Giant Playlist digging state
  let playlistAutoScanActive = false;
  let playlistFilterTier = 'all'; // 'all' | 'bargain' | 'mid' | 'rare'
  let playlistBarMinimized = false;
  let playlistBarHost = null;
  let playlistBarEl = null;
  let cooldownTickTimer = null;
  let wantlistBatchState = { running: false, total: 0, done: 0, added: 0, failed: 0, message: '' };

  // ---------------------------------------------------------------------------
  // Shadow DOM CSS — Sleek Dark Charcoal + Marigold Accent (#FFA800), Crisp 1px Borders
  // ---------------------------------------------------------------------------

  const BADGE_SHADOW_CSS = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    }
    .vvc-disc {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 40px;
      height: 40px;
      padding: 0 7px;
      box-sizing: border-box;
      border-radius: 999px;
      border: 2px solid var(--ring, #6B7280);
      background: #12141A;
      color: #F9FAFB;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      user-select: none;
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.55);
      transition: transform 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease;
    }
    .vvc-disc:hover {
      transform: scale(1.07);
      box-shadow: 0 5px 16px rgba(0, 0, 0, 0.7);
    }
    .vvc-disc:active {
      transform: scale(0.97);
    }
    .vvc-disc.compact {
      min-width: 32px;
      height: 32px;
      padding: 0 5px;
      font-size: 10.5px;
      border-width: 1.75px;
    }
    .vvc-disc.tier-bargain { --ring: #34D399; }
    .vvc-disc.tier-mid { --ring: #FFA800; }
    .vvc-disc.tier-pricey { --ring: #F97316; }
    .vvc-disc.tier-grail { --ring: #F472B6; }
    .vvc-disc.tier-none { --ring: #525866; color: #9CA3AF; }
    .vvc-disc.state-idle {
      min-width: 30px;
      height: 30px;
      padding: 0 4px;
      --ring: rgba(255, 255, 255, 0.28);
      background: rgba(18, 20, 26, 0.86);
      opacity: 0.78;
    }
    .vvc-disc.state-idle:hover {
      opacity: 1;
      --ring: #FFA800;
      background: #12141A;
    }
    .vvc-disc.state-loading {
      --ring: rgba(255, 255, 255, 0.25);
    }
    .vvc-disc.state-queued {
      --ring: rgba(255, 168, 0, 0.6);
      color: #FFD166;
      font-size: 11px;
      animation: vvc-pulse 1.6s ease-in-out infinite;
    }
    @keyframes vvc-pulse {
      0%, 100% { opacity: 0.72; }
      50% { opacity: 1; }
    }
    .vvc-disc.state-error {
      --ring: #F87171;
      color: #FCA5A5;
    }
    .vvc-disc.state-auth {
      --ring: #FFA800;
      color: #FFD166;
    }
    .vvc-disc.hidden {
      display: none;
    }
    .vvc-spinner {
      width: 15px;
      height: 15px;
      border-radius: 50%;
      border: 2px solid rgba(255, 255, 255, 0.16);
      border-top-color: #FFA800;
      animation: vvc-spin 0.75s linear infinite;
    }
    .vvc-eyes-glyph {
      width: 17px;
      height: 17px;
      display: block;
    }
    .vvc-want-dot {
      position: absolute;
      top: -2px;
      right: -2px;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #F472B6;
      border: 1.5px solid #12141A;
    }
    @keyframes vvc-spin {
      to { transform: rotate(360deg); }
    }
  `;

  const WATCH_SHADOW_CSS = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    }
    .vvc-watch-bar {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 6px 12px 6px 7px;
      border-radius: 999px;
      background: #14171F;
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #F3F4F6;
      font-size: 13px;
      cursor: pointer;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.36);
      transition: border-color 0.14s ease, background 0.14s ease;
      max-width: 100%;
    }
    .vvc-watch-bar:hover {
      border-color: rgba(255, 168, 0, 0.5);
      background: #1A1E28;
    }
    .vvc-watch-disc {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 38px;
      height: 38px;
      padding: 0 7px;
      box-sizing: border-box;
      border-radius: 999px;
      border: 2px solid var(--ring, #6B7280);
      background: #111318;
      color: #F9FAFB;
      font-weight: 700;
      font-size: 12.5px;
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
    .vvc-watch-disc.tier-bargain { --ring: #34D399; }
    .vvc-watch-disc.tier-mid { --ring: #FFA800; }
    .vvc-watch-disc.tier-pricey { --ring: #F97316; }
    .vvc-watch-disc.tier-grail { --ring: #F472B6; }
    .vvc-watch-disc.tier-none { --ring: #525866; }
    .vvc-watch-meta {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .vvc-watch-headline {
      font-weight: 600;
      color: #F9FAFB;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 340px;
    }
    .vvc-watch-sub {
      font-size: 11.5px;
      color: #9CA3AF;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 340px;
    }
    .vvc-watch-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-left: 4px;
    }
    .vvc-pill-btn {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: #202430;
      color: #F3F4F6;
      font-size: 11.5px;
      font-weight: 600;
      padding: 5px 10px;
      border-radius: 999px;
      cursor: pointer;
      text-decoration: none;
      white-space: nowrap;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .vvc-pill-btn:hover {
      background: #2A3040;
      border-color: rgba(255, 255, 255, 0.28);
    }
    .vvc-pill-btn.active {
      background: rgba(244, 114, 182, 0.18);
      border-color: rgba(244, 114, 182, 0.55);
      color: #FBCFE8;
    }
    .vvc-spinner {
      width: 15px;
      height: 15px;
      border-radius: 50%;
      border: 2px solid rgba(255, 255, 255, 0.18);
      border-top-color: #FFA800;
      animation: vvc-spin 0.75s linear infinite;
    }
    @keyframes vvc-spin {
      to { transform: rotate(360deg); }
    }
  `;

  const POPOVER_SHADOW_CSS = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    }
    .vvc-popover {
      position: fixed;
      width: 348px;
      max-width: calc(100vw - 24px);
      max-height: calc(100vh - 24px);
      overflow-y: auto;
      background: #12151C;
      color: #F3F4F6;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 12px;
      box-shadow: 0 18px 46px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(0, 0, 0, 0.35);
      padding: 14px;
      box-sizing: border-box;
      pointer-events: auto;
      font-size: 13px;
      line-height: 1.4;
      z-index: 2147483647;
    }
    .vvc-pop-top {
      display: flex;
      gap: 11px;
      align-items: flex-start;
    }
    .vvc-cover {
      width: 58px;
      height: 58px;
      border-radius: 8px;
      object-fit: cover;
      background: #1B1F2A;
      border: 1px solid rgba(255, 255, 255, 0.1);
      flex-shrink: 0;
    }
    .vvc-cover-placeholder {
      width: 58px;
      height: 58px;
      border-radius: 8px;
      background: #1B1F2A;
      border: 1px solid rgba(255, 255, 255, 0.12);
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #9CA3AF;
      font-size: 11px;
      font-weight: 700;
    }
    .vvc-head-text {
      flex: 1;
      min-width: 0;
    }
    .vvc-title {
      font-size: 14px;
      font-weight: 700;
      color: #F9FAFB;
      margin: 0 0 5px 0;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .vvc-meta-row {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      font-size: 11px;
      color: #9CA3AF;
    }
    .vvc-chip {
      display: inline-flex;
      align-items: center;
      padding: 2px 7px;
      border-radius: 999px;
      background: #1D212D;
      border: 1px solid rgba(255, 255, 255, 0.08);
      color: #D1D5DB;
      font-size: 10.5px;
      font-weight: 500;
    }
    .vvc-chip.conf-exact,
    .vvc-chip.conf-high {
      background: rgba(52, 211, 153, 0.14);
      border-color: rgba(52, 211, 153, 0.3);
      color: #6EE7B7;
    }
    .vvc-chip.conf-medium {
      background: rgba(255, 168, 0, 0.14);
      border-color: rgba(255, 168, 0, 0.35);
      color: #FFD166;
    }
    .vvc-chip.conf-low {
      background: #1D212D;
      color: #9CA3AF;
    }
    .vvc-close {
      appearance: none;
      background: transparent;
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #9CA3AF;
      font-size: 16px;
      line-height: 1;
      width: 24px;
      height: 24px;
      cursor: pointer;
      border-radius: 6px;
      flex-shrink: 0;
    }
    .vvc-close:hover {
      background: #232836;
      color: #F9FAFB;
    }
    .vvc-matched-track {
      margin-top: 8px;
      font-size: 11.5px;
      color: #9CA3AF;
      background: #181C26;
      border: 1px solid rgba(255, 255, 255, 0.07);
      padding: 5px 8px;
      border-radius: 7px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .vvc-prices-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 10px;
    }
    .vvc-price-box {
      background: #181C26;
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 9px;
      padding: 9px 10px;
    }
    .vvc-price-label {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #8B92A5;
      margin-bottom: 3px;
    }
    .vvc-price-val {
      font-size: 18px;
      font-weight: 800;
      color: #F9FAFB;
      font-variant-numeric: tabular-nums;
    }
    .vvc-price-val.tier-bargain { color: #34D399; }
    .vvc-price-val.tier-mid { color: #FFB833; }
    .vvc-price-val.tier-pricey { color: #FB923C; }
    .vvc-price-val.tier-grail { color: #F472B6; }
    .vvc-price-sub {
      font-size: 11px;
      color: #8B92A5;
      margin-top: 2px;
    }
    .vvc-cond-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 5px;
      margin-top: 8px;
    }
    .vvc-cond-cell {
      background: #181C26;
      border: 1px solid rgba(255, 255, 255, 0.07);
      border-radius: 7px;
      padding: 5px 5px;
      text-align: center;
    }
    .vvc-cond-grade {
      font-size: 10px;
      color: #8B92A5;
      font-weight: 600;
    }
    .vvc-cond-amt {
      font-size: 11.5px;
      font-weight: 700;
      color: #E5E7EB;
      font-variant-numeric: tabular-nums;
    }
    .vvc-community {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: 8px;
      padding: 6px 9px;
      border-radius: 7px;
      background: #181C26;
      border: 1px solid rgba(255, 255, 255, 0.07);
      font-size: 11.5px;
      color: #D1D5DB;
    }
    .vvc-actions {
      display: flex;
      gap: 7px;
      margin-top: 10px;
    }
    .vvc-btn {
      flex: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      padding: 7px 9px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: #202430;
      color: #F3F4F6;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .vvc-btn:hover {
      background: #2A3040;
      border-color: rgba(255, 255, 255, 0.24);
    }
    .vvc-btn.primary {
      background: #FFA800;
      border-color: #FFA800;
      color: #111318;
      font-weight: 700;
    }
    .vvc-btn.primary:hover {
      background: #FFB627;
    }
    .vvc-btn.want-on {
      background: rgba(244, 114, 182, 0.16);
      border-color: rgba(244, 114, 182, 0.5);
      color: #FBCFE8;
    }
    .vvc-btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .vvc-section-label {
      margin-top: 10px;
      margin-bottom: 5px;
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #8B92A5;
    }
    .vvc-candidates {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .vvc-cand-btn {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      text-align: left;
      padding: 6px 8px;
      border-radius: 7px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: #181C26;
      color: #E5E7EB;
      font-size: 11.5px;
      cursor: pointer;
    }
    .vvc-cand-btn:hover {
      background: #222736;
      border-color: rgba(255, 255, 255, 0.16);
    }
    .vvc-cand-btn.selected {
      background: rgba(255, 168, 0, 0.15);
      border-color: rgba(255, 168, 0, 0.5);
      color: #FFF4D4;
      font-weight: 600;
    }
    .vvc-cand-title {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .vvc-cand-meta {
      font-size: 10.5px;
      color: #8B92A5;
      white-space: nowrap;
    }
    .vvc-search-form {
      display: flex;
      gap: 6px;
      margin-top: 9px;
    }
    .vvc-search-input {
      flex: 1;
      min-width: 0;
      padding: 6px 8px;
      border-radius: 7px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: #0D0F14;
      color: #F3F4F6;
      font-size: 12px;
      outline: none;
    }
    .vvc-search-input:focus {
      border-color: #FFA800;
    }
    .vvc-notice {
      margin-top: 8px;
      padding: 8px 10px;
      border-radius: 7px;
      background: rgba(255, 168, 0, 0.12);
      border: 1px solid rgba(255, 168, 0, 0.35);
      color: #FFD166;
      font-size: 12px;
    }
    .vvc-notice.err {
      background: rgba(248, 113, 113, 0.14);
      border-color: rgba(248, 113, 113, 0.35);
      color: #FCA5A5;
    }
    .vvc-pop-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 11px;
      color: #8B92A5;
    }
    .vvc-refresh-link {
      appearance: none;
      background: transparent;
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #FFA800;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      padding: 2px 7px;
      border-radius: 6px;
    }
    .vvc-refresh-link:hover {
      background: rgba(255, 168, 0, 0.14);
      border-color: rgba(255, 168, 0, 0.4);
    }
  `;

  // ---------------------------------------------------------------------------
  // Messaging helper (handles extension reload gracefully)
  // ---------------------------------------------------------------------------

  function sendMsg(payload) {
    return new Promise((resolve) => {
      try {
        if (!chrome?.runtime?.id) {
          resolve({ status: 'error', message: 'Extension reloaded. Refresh this YouTube tab.' });
          return;
        }
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ status: 'error', message: chrome.runtime.lastError.message });
          } else {
            resolve(response || { status: 'error', message: 'Empty response' });
          }
        });
      } catch (err) {
        resolve({ status: 'error', message: err?.message || 'Extension messaging unavailable' });
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Shared Floating Popover (Shadow DOM)
  // ---------------------------------------------------------------------------

  let popoverHost = null;
  let popoverShadow = null;
  let popoverEl = null;

  function ensurePopover() {
    if (popoverHost && document.documentElement.contains(popoverHost)) return;
    popoverHost = document.createElement('div');
    popoverHost.id = 'vvc-popover-host';
    popoverShadow = popoverHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = POPOVER_SHADOW_CSS;
    popoverEl = document.createElement('div');
    popoverEl.className = 'vvc-popover';
    popoverEl.style.display = 'none';
    popoverShadow.append(style, popoverEl);
    document.documentElement.appendChild(popoverHost);
  }

  function closePopover() {
    activePopover = null;
    if (popoverEl) popoverEl.style.display = 'none';
  }

  function positionPopover(anchorEl) {
    if (!popoverEl || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    popoverEl.style.display = 'block';
    const popRect = popoverEl.getBoundingClientRect();
    const pad = 12;

    let left = rect.left;
    if (left + popRect.width > window.innerWidth - pad) {
      left = window.innerWidth - popRect.width - pad;
    }
    if (left < pad) left = pad;

    let top = rect.bottom + 8;
    if (top + popRect.height > window.innerHeight - pad) {
      const above = rect.top - popRect.height - 8;
      top = above >= pad ? above : Math.max(pad, window.innerHeight - popRect.height - pad);
    }

    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  }

  function renderPopoverContent(badgeState) {
    ensurePopover();
    const data = badgeState.data;
    const loading = badgeState.status === 'loading' || badgeState.enriching;

    if (!data && loading) {
      popoverEl.innerHTML = `
        <div class="vvc-pop-top">
          <div class="vvc-cover-placeholder">...</div>
          <div class="vvc-head-text">
            <div class="vvc-title">Checking Discogs…</div>
            <div class="vvc-meta-row">${H.escapeHtml(badgeState.meta.title)}</div>
          </div>
          <button class="vvc-close" data-action="close" aria-label="Close">×</button>
        </div>
      `;
      bindPopoverEvents(badgeState);
      return;
    }

    if (data?.status === 'needs_auth') {
      popoverEl.innerHTML = `
        <div class="vvc-pop-top">
          <div class="vvc-head-text">
            <div class="vvc-title">Connect Discogs to see prices</div>
            <div class="vvc-notice">Click the <strong>Vinyl Value Check</strong> icon in your Chrome toolbar and paste your Discogs Personal Access Token (or Consumer Key & Secret).</div>
          </div>
          <button class="vvc-close" data-action="close" aria-label="Close">×</button>
        </div>
      `;
      bindPopoverEvents(badgeState);
      return;
    }

    if (data?.status === 'error') {
      popoverEl.innerHTML = `
        <div class="vvc-pop-top">
          <div class="vvc-head-text">
            <div class="vvc-title">Discogs lookup issue</div>
            <div class="vvc-notice err">${H.escapeHtml(data.message || 'Unknown error')}</div>
          </div>
          <button class="vvc-close" data-action="close" aria-label="Close">×</button>
        </div>
        <div class="vvc-actions">
          <button class="vvc-btn primary" data-action="retry">Try again</button>
        </div>
      `;
      bindPopoverEvents(badgeState);
      return;
    }

    if (!data || data.status === 'unmatched') {
      const searchUrl = `https://www.discogs.com/search/?q=${encodeURIComponent(data?.query || badgeState.meta.title)}&type=release`;
      const candidates = data?.candidates || [];
      popoverEl.innerHTML = `
        <div class="vvc-pop-top">
          <div class="vvc-head-text">
            <div class="vvc-title">No confident vinyl match</div>
            <div class="vvc-meta-row">${H.escapeHtml(data?.reason || badgeState.meta.title)}</div>
          </div>
          <button class="vvc-close" data-action="close" aria-label="Close">×</button>
        </div>
        <form class="vvc-search-form" data-action="custom-search">
          <input class="vvc-search-input" name="q" type="text" value="${H.escapeHtml(data?.query || badgeState.meta.title)}" placeholder="Artist - Track or CatNo…" />
          <button class="vvc-btn primary" style="flex:0 0 auto;padding:6px 12px;" type="submit">Search</button>
        </form>
        ${candidates.length ? `
          <div class="vvc-section-label">Possible Discogs pressings</div>
          <div class="vvc-candidates">
            ${candidates.map((c) => `
              <button class="vvc-cand-btn" data-action="pick-candidate" data-release-id="${H.escapeHtml(c.releaseId)}">
                <span class="vvc-cand-title">${H.escapeHtml(c.title)}</span>
                <span class="vvc-cand-meta">${H.escapeHtml([c.year, c.catno].filter(Boolean).join(' · '))}</span>
              </button>
            `).join('')}
          </div>
        ` : ''}
        <div class="vvc-actions">
          <a class="vvc-btn" href="${searchUrl}" target="_blank" rel="noopener noreferrer">Search on Discogs ↗</a>
        </div>
      `;
      bindPopoverEvents(badgeState);
      return;
    }

    // Matched release view
    const lowestVal = data.lowestPrice?.value;
    const lowestCurr = data.lowestPrice?.currency || settings.currency;
    const lowestTier = H.getPriceTier(lowestVal, lowestCurr);

    const vgPlus = (data.suggestions || []).find((s) => s.short === 'VG+');
    const vgVal = vgPlus?.value;
    const vgCurr = vgPlus?.currency || settings.currency;
    const vgTier = H.getPriceTier(vgVal, vgCurr);

    const confClass =
      data.confidence === 'exact_video' || data.confidence === 'description_link'
        ? 'conf-exact'
        : data.confidence === 'high'
        ? 'conf-high'
        : data.confidence === 'medium'
        ? 'conf-medium'
        : 'conf-low';

    const sellUrl = `https://www.discogs.com/sell/release/${encodeURIComponent(data.releaseId)}?ev=rb`;
    const releaseUrl = data.uri || `https://www.discogs.com/release/${encodeURIComponent(data.releaseId)}`;

    const topConditions = (data.suggestions || []).filter((s) => ['M', 'NM', 'VG+', 'VG'].includes(s.short));
    const candidates = (data.candidates || []).slice(0, 4);

    const haveText = Number.isFinite(data.have) ? data.have.toLocaleString('en-GB') : '—';
    const wantText = Number.isFinite(data.want) ? data.want.toLocaleString('en-GB') : '—';
    const ratio =
      Number.isFinite(data.want) && Number.isFinite(data.have) && data.have > 0
        ? `${(data.want / data.have).toFixed(1)}× want/have`
        : '';

    const coverHtml = data.coverImage || data.thumb
      ? `<img class="vvc-cover" src="${H.escapeHtml(data.thumb || data.coverImage)}" alt="" referrerpolicy="no-referrer" />`
      : `<div class="vvc-cover-placeholder">12"</div>`;

    popoverEl.innerHTML = `
      <div class="vvc-pop-top">
        ${coverHtml}
        <div class="vvc-head-text">
          <div class="vvc-title" title="${H.escapeHtml(data.title)}">${H.escapeHtml(data.title)}</div>
          <div class="vvc-meta-row">
            <span class="vvc-chip ${confClass}">${H.escapeHtml(H.confidenceLabel(data.confidence))}</span>
            ${data.year ? `<span class="vvc-chip">${H.escapeHtml(data.year)}</span>` : ''}
            ${data.country ? `<span class="vvc-chip">${H.escapeHtml(data.country)}</span>` : ''}
            ${data.label ? `<span class="vvc-chip">${H.escapeHtml(data.label)}${data.catno ? ` · ${H.escapeHtml(data.catno)}` : ''}</span>` : ''}
            ${data.formats?.length ? `<span class="vvc-chip">${H.escapeHtml(data.formats.slice(0, 2).join(', '))}</span>` : ''}
          </div>
        </div>
        <button class="vvc-close" data-action="close" aria-label="Close">×</button>
      </div>

      ${data.matchedTrack ? `<div class="vvc-matched-track">Tracklist: ${H.escapeHtml(data.matchedTrack)}</div>` : ''}

      <div class="vvc-prices-grid">
        <div class="vvc-price-box">
          <div class="vvc-price-label">Lowest for sale</div>
          <div class="vvc-price-val tier-${lowestTier}">${H.formatDetailedPrice(lowestVal, lowestCurr)}</div>
          <div class="vvc-price-sub">
            ${data.blockedFromSale
              ? 'Blocked from sale'
              : Number.isFinite(data.numForSale)
              ? `${data.numForSale} ${data.numForSale === 1 ? 'copy' : 'copies'} for sale`
              : loading
              ? 'Loading marketplace…'
              : 'None for sale'}
          </div>
        </div>
        <div class="vvc-price-box">
          <div class="vvc-price-label">VG+ Suggested</div>
          <div class="vvc-price-val tier-${vgTier}">${H.formatDetailedPrice(vgVal, vgCurr)}</div>
          <div class="vvc-price-sub">
            ${vgPlus
              ? 'Discogs condition guide'
              : loading
              ? 'Loading guide…'
              : settings.hasToken
              ? 'No VG+ estimate'
              : 'Add PAT for VG+ guide'}
          </div>
        </div>
      </div>

      ${topConditions.length ? `
        <div class="vvc-cond-grid">
          ${topConditions.map((c) => `
            <div class="vvc-cond-cell">
              <div class="vvc-cond-grade">${H.escapeHtml(c.short)}</div>
              <div class="vvc-cond-amt">${H.formatDetailedPrice(c.value, c.currency)}</div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      ${(Number.isFinite(data.have) || Number.isFinite(data.want)) ? `
        <div class="vvc-community">
          <span><strong>Have</strong> ${haveText} &nbsp;·&nbsp; <strong>Want</strong> ${wantText}</span>
          <span style="color:#8B92A5;font-size:11px;font-weight:500;">${H.escapeHtml(ratio)}</span>
        </div>
      ` : ''}

      <div class="vvc-actions">
        <a class="vvc-btn primary" href="${releaseUrl}" target="_blank" rel="noopener noreferrer">Discogs ↗</a>
        <a class="vvc-btn" href="${sellUrl}" target="_blank" rel="noopener noreferrer">Shop (${Number.isFinite(data.numForSale) ? data.numForSale : '—'})</a>
        ${settings.hasToken ? `
          <button class="vvc-btn ${data.inWantlist ? 'want-on' : ''}" data-action="wantlist">
            ${data.inWantlist ? '★ Wantlist' : '+ Wantlist'}
          </button>
        ` : ''}
      </div>

      ${candidates.length > 1 ? `
        <div class="vvc-section-label">Switch pressing</div>
        <div class="vvc-candidates">
          ${candidates.map((c) => `
            <button class="vvc-cand-btn ${String(c.releaseId) === String(data.releaseId) ? 'selected' : ''}"
              data-action="pick-candidate" data-release-id="${H.escapeHtml(c.releaseId)}">
              <span class="vvc-cand-title">${H.escapeHtml(c.title)}</span>
              <span class="vvc-cand-meta">${H.escapeHtml([c.year, c.country, c.catno].filter(Boolean).join(' · '))}</span>
            </button>
          `).join('')}
        </div>
      ` : ''}

      <form class="vvc-search-form" data-action="custom-search">
        <input class="vvc-search-input" name="q" type="text" value="${H.escapeHtml(data.query || badgeState.meta.title)}" placeholder="Wrong match? Refine query…" />
        <button class="vvc-btn" style="flex:0 0 auto;padding:6px 10px;" type="submit">Re-match</button>
      </form>

      <div class="vvc-pop-foot">
        <span>${data.checkedAt ? `Saved ${new Date(data.checkedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}${data.sharedCache ? ' · shared cache' : ''}` : 'Saved locally'}</span>
        <button class="vvc-refresh-link" type="button" data-action="refresh-price">↻ Refresh price</button>
      </div>
    `;

    bindPopoverEvents(badgeState);
  }

  function bindPopoverEvents(badgeState) {
    if (!popoverEl) return;

    popoverEl.querySelectorAll('[data-action="close"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closePopover();
      });
    });

    popoverEl.querySelectorAll('[data-action="retry"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerLookup(badgeState, { priority: 0, force: true, detailed: true });
      });
    });

    popoverEl.querySelectorAll('[data-action="refresh-price"]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const releaseId = badgeState.data?.releaseId;
        if (!releaseId) {
          triggerLookup(badgeState, { priority: 0, force: true, detailed: true });
          return;
        }
        badgeState.enriching = true;
        renderPopoverContent(badgeState);
        const refreshed = await sendMsg({
          type: 'VVC_ENRICH_RELEASE',
          releaseId,
          videoId: badgeState.meta.videoId,
          title: badgeState.meta.title,
          force: true,
        });
        badgeState.enriching = false;
        if (refreshed && refreshed.status !== 'error') {
          badgeState.status = 'done';
          badgeState.data = refreshed;
          syncBadgeData(badgeState.meta.videoId, refreshed);
        }
        if (activePopover?.badgeState === badgeState) {
          renderPopoverContent(badgeState);
          positionPopover(activePopover.anchorEl);
        }
      });
    });

    popoverEl.querySelectorAll('[data-action="wantlist"]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const data = badgeState.data;
        if (!data?.releaseId) return;
        btn.disabled = true;
        btn.textContent = 'Saving…';
        const nextAdd = !data.inWantlist;
        const res = await sendMsg({
          type: 'VVC_TOGGLE_WANTLIST',
          releaseId: data.releaseId,
          add: nextAdd,
          videoId: badgeState.meta.videoId,
          title: badgeState.meta.title,
          notes: `YouTube: ${badgeState.meta.title}`,
        });
        if (res?.ok) {
          badgeState.data = { ...data, inWantlist: res.inWantlist };
          syncBadgeData(badgeState.meta.videoId, badgeState.data);
          renderPopoverContent(badgeState);
        } else {
          btn.disabled = false;
          btn.textContent = res?.error || 'Error';
        }
      });
    });

    popoverEl.querySelectorAll('[data-action="pick-candidate"]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const releaseId = btn.getAttribute('data-release-id');
        if (!releaseId) return;
        badgeState.enriching = true;
        renderPopoverContent(badgeState);
        const enriched = await sendMsg({
          type: 'VVC_ENRICH_RELEASE',
          releaseId,
          videoId: badgeState.meta.videoId,
          title: badgeState.meta.title,
          force: true,
        });
        badgeState.enriching = false;
        if (enriched && enriched.status !== 'error') {
          badgeState.status = 'done';
          badgeState.data = enriched;
          syncBadgeData(badgeState.meta.videoId, enriched);
        }
        if (activePopover?.badgeState === badgeState) {
          renderPopoverContent(badgeState);
          positionPopover(activePopover.anchorEl);
        }
      });
    });

    const form = popoverEl.querySelector('form[data-action="custom-search"]');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const input = form.querySelector('input[name="q"]');
        const q = input?.value?.trim();
        if (!q) return;
        triggerLookup(badgeState, { priority: 0, force: true, detailed: true, customQuery: q });
      });
    }
  }

  async function openPopover(anchorEl, badgeState) {
    activePopover = { anchorEl, badgeState };
    renderPopoverContent(badgeState);
    positionPopover(anchorEl);

    // If not yet looked up (e.g. non-music dot or manual mode), trigger lookup now!
    if (badgeState.status === 'idle') {
      await triggerLookup(badgeState, { priority: 0, force: true, detailed: true });
      return;
    }

    // If we have a matched release that hasn't been fully enriched yet (e.g. missing VG+ suggestions), fetch full details!
    if (badgeState.data?.releaseId && !badgeState.data.enriched && !badgeState.enriching) {
      badgeState.enriching = true;
      renderPopoverContent(badgeState);
      const enriched = await sendMsg({
        type: 'VVC_ENRICH_RELEASE',
        releaseId: badgeState.data.releaseId,
        videoId: badgeState.meta.videoId,
        title: badgeState.meta.title,
      });
      badgeState.enriching = false;
      if (enriched && enriched.status !== 'error') {
        badgeState.data = enriched;
        syncBadgeData(badgeState.meta.videoId, enriched);
      }
      if (activePopover?.badgeState === badgeState) {
        renderPopoverContent(badgeState);
        positionPopover(anchorEl);
      }
    }
  }

  document.addEventListener('click', (e) => {
    if (!activePopover || !popoverHost) return;
    const path = e.composedPath?.() || [];
    if (path.includes(popoverHost) || path.includes(activePopover.anchorEl)) return;
    closePopover();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activePopover) closePopover();
  });

  // ---------------------------------------------------------------------------
  // Badge rendering & state sync
  // ---------------------------------------------------------------------------

  function vinylIconSvg() {
    return `<svg class="vvc-eyes-glyph" viewBox="0 0 32 24" fill="none">
      <ellipse cx="9.5" cy="12" rx="7" ry="9.5" fill="#FFFFFF" stroke="#111111" stroke-width="2.2"/>
      <text x="8" y="16" text-anchor="middle" font-family="sans-serif" font-weight="900" font-size="11.5" fill="#111111">$</text>
      <ellipse cx="22.5" cy="12" rx="7" ry="9.5" fill="#FFFFFF" stroke="#111111" stroke-width="2.2"/>
      <text x="21" y="16" text-anchor="middle" font-family="sans-serif" font-weight="900" font-size="11.5" fill="#111111">$</text>
    </svg>`;
  }

  function renderThumbnailBadge(badgeState) {
    const btn = badgeState.button;
    if (!btn) return;

    if (!settings.enabled) {
      btn.className = 'vvc-disc hidden';
      return;
    }

    const compactClass = badgeState.compact ? ' compact' : '';
    const data = badgeState.data;

    if (badgeState.status === 'queued') {
      btn.className = `vvc-disc state-queued${compactClass}`;
      const waitSec = Math.ceil((rateLimitState.pausedMs || 0) / 1000);
      btn.title = waitSec > 0
        ? `Queued — Discogs breather (${waitSec}s), click to prioritize`
        : 'Queued for Discogs price — click to prioritize';
      btn.innerHTML = `···`;
      return;
    }

    if (badgeState.status === 'loading') {
      btn.className = `vvc-disc state-loading${compactClass}`;
      btn.title = 'Checking Discogs price…';
      btn.innerHTML = `<span class="vvc-spinner"></span>`;
      return;
    }

    if (badgeState.status === 'idle') {
      if (!settings.showNonMusicDot && settings.scanMode !== 'manual') {
        btn.className = 'vvc-disc hidden';
        return;
      }
      btn.className = `vvc-disc state-idle${compactClass}`;
      btn.title = 'Click to check Discogs vinyl price';
      btn.innerHTML = vinylIconSvg();
      return;
    }

    if (data?.status === 'needs_auth') {
      btn.className = `vvc-disc state-auth${compactClass}`;
      btn.title = 'Add Discogs token in extension popup';
      btn.innerHTML = `KEY`;
      return;
    }

    if (data?.status === 'error') {
      btn.className = `vvc-disc state-error${compactClass}`;
      btn.title = data.message || 'Discogs error — click to retry';
      btn.innerHTML = `!`;
      return;
    }

    if (!data || data.status === 'unmatched') {
      if (!settings.showNonMusicDot) {
        btn.className = 'vvc-disc hidden';
        return;
      }
      btn.className = `vvc-disc state-idle${compactClass}`;
      btn.title = 'No Discogs vinyl match — click to search manually';
      btn.innerHTML = `—`;
      return;
    }

    const price = data.primaryPrice;
    const tier = price ? H.getPriceTier(price.value, price.currency) : 'none';
    const label = price ? H.formatCompactPrice(price.value, price.currency) : '—';
    const wantDot = data.inWantlist ? `<span class="vvc-want-dot" title="In Discogs Wantlist"></span>` : '';

    btn.className = `vvc-disc tier-${tier}${compactClass}`;
    btn.title = price
      ? `${data.title} — ${price.label}: ${H.formatDetailedPrice(price.value, price.currency)}`
      : `${data.title} — Matched on Discogs (no current price)`;
    btn.innerHTML = `${H.escapeHtml(label)}${wantDot}`;
  }

  function renderWatchBar(state) {
    if (!state || !state.container) return;
    if (!settings.enabled) {
      state.container.style.display = 'none';
      return;
    }
    state.container.style.display = 'inline-flex';
    const data = state.data;

    if (state.status === 'loading') {
      state.container.innerHTML = `
        <span class="vvc-watch-disc"><span class="vvc-spinner"></span></span>
        <span class="vvc-watch-meta">
          <span class="vvc-watch-headline">Checking Discogs vinyl price…</span>
          <span class="vvc-watch-sub">${H.escapeHtml(state.meta.title)}</span>
        </span>
      `;
      return;
    }

    if (state.status === 'idle') {
      state.container.innerHTML = `
        <span class="vvc-watch-disc">£?</span>
        <span class="vvc-watch-meta">
          <span class="vvc-watch-headline">Check Discogs vinyl price</span>
          <span class="vvc-watch-sub">Click to search this track on Discogs</span>
        </span>
      `;
      return;
    }

    if (data?.status === 'needs_auth') {
      state.container.innerHTML = `
        <span class="vvc-watch-disc" style="--ring:#f59e0b;">KEY</span>
        <span class="vvc-watch-meta">
          <span class="vvc-watch-headline">Connect Discogs in extension popup</span>
          <span class="vvc-watch-sub">Add a Discogs Personal Access Token to load prices</span>
        </span>
      `;
      return;
    }

    if (data?.status === 'error') {
      state.container.innerHTML = `
        <span class="vvc-watch-disc" style="--ring:#ef4444;">!</span>
        <span class="vvc-watch-meta">
          <span class="vvc-watch-headline">Discogs lookup paused</span>
          <span class="vvc-watch-sub">${H.escapeHtml(data.message || 'Click to retry')}</span>
        </span>
      `;
      return;
    }

    if (!data || data.status === 'unmatched') {
      state.container.innerHTML = `
        <span class="vvc-watch-disc tier-none">—</span>
        <span class="vvc-watch-meta">
          <span class="vvc-watch-headline">No Discogs vinyl match</span>
          <span class="vvc-watch-sub">Click to search or refine query</span>
        </span>
      `;
      return;
    }

    const price = data.primaryPrice;
    const tier = price ? H.getPriceTier(price.value, price.currency) : 'none';
    const compact = price ? H.formatCompactPrice(price.value, price.currency) : '—';
    const vgPlus = (data.suggestions || []).find((s) => s.short === 'VG+');
    const details = [
      data.lowestPrice ? `Lowest ${H.formatDetailedPrice(data.lowestPrice.value, data.lowestPrice.currency)}` : null,
      Number.isFinite(data.numForSale) ? `${data.numForSale} for sale` : null,
      vgPlus ? `VG+ ${H.formatDetailedPrice(vgPlus.value, vgPlus.currency)}` : null,
      data.year || null,
      data.label || null,
    ].filter(Boolean).join(' · ');

    const releaseUrl = data.uri || `https://www.discogs.com/release/${encodeURIComponent(data.releaseId)}`;

    state.container.innerHTML = `
      <span class="vvc-watch-disc tier-${tier}">${H.escapeHtml(compact)}</span>
      <span class="vvc-watch-meta">
        <span class="vvc-watch-headline">${H.escapeHtml(data.title)}</span>
        <span class="vvc-watch-sub">${H.escapeHtml(details || H.confidenceLabel(data.confidence))}</span>
      </span>
      <span class="vvc-watch-actions">
        <a class="vvc-pill-btn" data-watch-action="open-discogs" href="${releaseUrl}" target="_blank" rel="noopener noreferrer">Discogs ↗</a>
        ${settings.hasToken ? `
          <button class="vvc-pill-btn ${data.inWantlist ? 'active' : ''}" data-watch-action="wantlist">
            ${data.inWantlist ? '★ Wantlist' : '+ Want'}
          </button>
        ` : ''}
      </span>
    `;

    state.container.querySelector('[data-watch-action="open-discogs"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    const wantBtn = state.container.querySelector('[data-watch-action="wantlist"]');
    if (wantBtn) {
      wantBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        wantBtn.disabled = true;
        const res = await sendMsg({
          type: 'VVC_TOGGLE_WANTLIST',
          releaseId: data.releaseId,
          add: !data.inWantlist,
          videoId: state.meta.videoId,
          title: state.meta.title,
          notes: `YouTube: ${state.meta.title}`,
        });
        if (res?.ok) {
          state.data = { ...data, inWantlist: res.inWantlist };
          syncBadgeData(state.meta.videoId, state.data);
        } else {
          wantBtn.disabled = false;
        }
      });
    }
  }

  function renderBadge(badgeState) {
    if (badgeState.isWatchBar) {
      renderWatchBar(badgeState);
    } else {
      renderThumbnailBadge(badgeState);
    }
  }

  function syncBadgeData(videoId, data) {
    if (!videoId) return;
    const set = videoIdToBadges.get(videoId);
    if (set) {
      for (const b of set) {
        b.status = 'done';
        b.data = data;
        renderBadge(b);
      }
    }
    if (watchBarState && watchBarState.meta.videoId === videoId) {
      watchBarState.status = 'done';
      watchBarState.data = data;
      renderWatchBar(watchBarState);
    }
  }

  async function triggerLookup(
    badgeState,
    { priority = 2, force = false, detailed = false, customQuery = '', queueType = 'feed' } = {},
  ) {
    if (!badgeState || !badgeState.meta?.title) return;
    if ((badgeState.status === 'loading' || badgeState.status === 'queued') && !force) return;

    const reqToken = ++badgeState.reqSeq;
    badgeState.status = queueType === 'playlist' && priority >= 3 ? 'queued' : 'loading';
    renderBadge(badgeState);
    if (activePopover?.badgeState === badgeState) {
      renderPopoverContent(badgeState);
    }

    const res = await sendMsg({
      type: 'VVC_LOOKUP_TRACK',
      videoId: badgeState.meta.videoId,
      title: badgeState.meta.title,
      channel: badgeState.meta.channel,
      durationSeconds: badgeState.meta.durationSeconds,
      descriptionReleaseIds: badgeState.meta.descriptionReleaseIds || [],
      descriptionMasterIds: badgeState.meta.descriptionMasterIds || [],
      priority,
      force,
      detailed,
      customQuery,
      queueType,
    });

    // Guard against stale response if YouTube recycled this DOM element while request was in flight
    if (badgeState.reqSeq !== reqToken) return;

    if (res?.status === 'cancelled' || res?.status === 'paused') {
      badgeState.status = 'idle';
      renderBadge(badgeState);
      updatePlaylistBar();
      return;
    }

    badgeState.status = 'done';
    badgeState.data = res;
    renderBadge(badgeState);

    if (badgeState.meta.videoId && res && !['error', 'needs_auth', 'cancelled'].includes(res.status)) {
      syncBadgeData(badgeState.meta.videoId, res);
    }

    applyPlaylistRowFilter(badgeState);
    updatePlaylistBar();

    if (activePopover?.badgeState === badgeState) {
      renderPopoverContent(badgeState);
      positionPopover(activePopover.anchorEl);
    }
  }

  // ---------------------------------------------------------------------------
  // YouTube DOM extraction across all modern renderers
  // ---------------------------------------------------------------------------

  function getPageType() {
    if (location.pathname.startsWith('/watch')) return 'watch';
    if (location.pathname.startsWith('/playlist')) return 'playlist';
    if (location.pathname.startsWith('/results')) return 'search';
    return 'feed';
  }

  function extractCardInfo(card) {
    // Skip YouTube Shorts shelves & live-stream shelves where vinyl pricing makes no sense
    if (card.closest('ytd-reel-shelf-renderer, ytd-rich-shelf-renderer[is-shorts]')) return null;

    const isPlaylistRow = card.matches('ytd-playlist-video-renderer, ytd-playlist-panel-video-renderer');
    const isCompactRow = isPlaylistRow || card.matches('ytd-compact-video-renderer');

    // Find thumbnail container
    const thumbEl =
      card.querySelector('ytd-thumbnail') ||
      card.querySelector('yt-thumbnail-view-model') ||
      card.querySelector('.yt-lockup-view-model__content-image') ||
      card.querySelector('a#thumbnail');

    if (!thumbEl) return null;

    // Skip playlist/mix collection cards (not single tracks)
    if (card.querySelector('yt-collections-stack, ytd-playlist-thumbnail')) return null;

    // Find video link & videoId
    const linkEl =
      card.querySelector('a#video-title-link[href]') ||
      card.querySelector('a#video-title[href]') ||
      card.querySelector('a.yt-lockup-metadata-view-model__title[href]') ||
      card.querySelector('a#thumbnail[href]') ||
      card.querySelector('a[href*="/watch?v="]');

    const href = linkEl?.getAttribute('href') || '';
    if (href.includes('/shorts/')) return null;
    const videoId = H.extractVideoId(href);
    if (!videoId) return null;

    // Find title text
    const titleEl =
      card.querySelector('#video-title') ||
      card.querySelector('a.yt-lockup-metadata-view-model__title') ||
      card.querySelector('h3 a[title]') ||
      card.querySelector('h3 span') ||
      card.querySelector('#video-title-link');

    const title = (
      titleEl?.getAttribute?.('title') ||
      titleEl?.textContent ||
      linkEl?.getAttribute?.('aria-label') ||
      ''
    ).replace(/\s+/g, ' ').trim();

    if (!title || title.length < 2) return null;

    // Find channel name
    const channelEl =
      card.querySelector('ytd-channel-name #text') ||
      card.querySelector('ytd-channel-name a') ||
      card.querySelector('#channel-name #text') ||
      card.querySelector('#byline-container #text') ||
      card.querySelector('#byline-container a') ||
      card.querySelector('#byline') ||
      card.querySelector('.yt-content-metadata-view-model__metadata-row span');
    const channel = (channelEl?.textContent || '').replace(/\s+/g, ' ').trim();

    // Find duration badge
    const durEl =
      card.querySelector('ytd-thumbnail-overlay-time-status-renderer #text') ||
      card.querySelector('badge-shape .badge-shape-wiz__text') ||
      card.querySelector('.yt-badge-shape__text');
    const durationSeconds = H.parseDurationText(durEl?.textContent || '');

    return {
      thumbEl,
      compact: isCompactRow,
      meta: {
        videoId,
        title,
        channel,
        durationSeconds,
        pageType: isPlaylistRow ? 'playlist' : getPageType(),
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Viewport IntersectionObserver so only visible cards consume API quota
  // ---------------------------------------------------------------------------

  const intersectionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const badgeState = thumbMap.get(entry.target);
        if (!badgeState || !settings.enabled) continue;
        if (badgeState.status !== 'idle') continue;
        if (settings.scanMode === 'manual') continue;

        const shouldAuto =
          settings.scanMode === 'all' ||
          H.isLikelyMusic({
            title: badgeState.meta.title,
            channel: badgeState.meta.channel,
            durationSeconds: badgeState.meta.durationSeconds,
            pageType: badgeState.meta.pageType,
          });

        if (shouldAuto) {
          triggerLookup(badgeState, { priority: 2, detailed: false });
        }
      }
    },
    { rootMargin: '140px 0px 140px 0px', threshold: 0.05 },
  );

  function registerVideoId(videoId, badgeState) {
    if (!videoId) return;
    if (!videoIdToBadges.has(videoId)) videoIdToBadges.set(videoId, new Set());
    videoIdToBadges.get(videoId).add(badgeState);
  }

  function unregisterVideoId(videoId, badgeState) {
    if (!videoId) return;
    const set = videoIdToBadges.get(videoId);
    if (!set) return;
    set.delete(badgeState);
    if (set.size === 0) videoIdToBadges.delete(videoId);
  }

  function mountOrUpdateCard(card) {
    const info = extractCardInfo(card);
    if (!info) return;

    const { thumbEl, compact, meta } = info;
    const existing = thumbMap.get(thumbEl);

    if (existing) {
      // Check if YouTube recycled this DOM card for a different video!
      if (existing.meta.videoId === meta.videoId && existing.meta.title === meta.title) {
        return null;
      }
      unregisterVideoId(existing.meta.videoId, existing);
      existing.card = card;
      existing.meta = meta;
      existing.compact = compact;
      existing.status = 'idle';
      existing.data = null;
      existing.reqSeq += 1;
      existing.host.dataset.compact = compact ? 'true' : 'false';
      registerVideoId(meta.videoId, existing);
      renderThumbnailBadge(existing);
      applyPlaylistRowFilter(existing);
      // Re-observe so if it is already visible, IntersectionObserver fires again
      intersectionObserver.unobserve(thumbEl);
      intersectionObserver.observe(thumbEl);
      return existing;
    }

    // Ensure thumbnail container establishes positioning context
    const computedPos = getComputedStyle(thumbEl).position;
    if (computedPos === 'static') {
      thumbEl.classList.add('vvc-thumb-relative');
    }

    const host = document.createElement('div');
    host.className = 'vvc-badge-host';
    host.dataset.compact = compact ? 'true' : 'false';

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = BADGE_SHADOW_CSS;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'vvc-disc state-idle';

    shadow.append(style, button);
    thumbEl.appendChild(host);

    const badgeState = {
      isWatchBar: false,
      card,
      thumbEl,
      host,
      button,
      compact,
      meta,
      status: 'idle',
      data: null,
      enriching: false,
      reqSeq: 0,
    };

    // Stop YouTube link navigation when clicking the circular price badge
    const blockNav = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    host.addEventListener('mousedown', blockNav);
    host.addEventListener('click', (e) => {
      blockNav(e);
      openPopover(host, badgeState);
    });

    thumbMap.set(thumbEl, badgeState);
    registerVideoId(meta.videoId, badgeState);
    renderThumbnailBadge(badgeState);
    intersectionObserver.observe(thumbEl);
    return badgeState;
  }

  // ---------------------------------------------------------------------------
  // Watch Page Main Video Price Bar
  // ---------------------------------------------------------------------------

  function extractWatchPageMeta() {
    if (!location.pathname.startsWith('/watch')) return null;
    const videoId = H.extractVideoId(location.href);
    if (!videoId) return null;

    const titleEl =
      document.querySelector('ytd-watch-metadata #title h1 yt-formatted-string') ||
      document.querySelector('ytd-watch-metadata h1 yt-formatted-string') ||
      document.querySelector('#above-the-fold #title yt-formatted-string');
    const title = (titleEl?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!title) return null;

    const channelEl =
      document.querySelector('ytd-watch-metadata ytd-channel-name #text') ||
      document.querySelector('#owner ytd-channel-name a');
    const channel = (channelEl?.textContent || '').replace(/\s+/g, ' ').trim();

    // Never read duration from the <video> element while a pre-roll/mid-roll ad is showing!
    const playerEl = document.querySelector('#movie_player, .html5-video-player');
    const adShowing = Boolean(
      playerEl && (playerEl.classList.contains('ad-showing') || playerEl.classList.contains('ad-interrupting')),
    );
    let durationSeconds = null;
    if (!adShowing) {
      const videoEl = document.querySelector('video.html5-main-video');
      durationSeconds =
        videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0
          ? Math.round(videoEl.duration)
          : null;
      if (!durationSeconds) {
        const durText = document.querySelector('.ytp-time-duration')?.textContent || '';
        durationSeconds = H.parseDurationText(durText);
      }
    }

    // Collect description text + explicit Discogs links
    const descEl =
      document.querySelector('ytd-watch-metadata #description-inline-expander') ||
      document.querySelector('#description ytd-text-inline-expander') ||
      document.querySelector('#description');
    let descText = descEl?.textContent || '';
    if (descEl) {
      const links = Array.from(descEl.querySelectorAll('a[href]'))
        .map((a) => `${a.href} ${a.textContent || ''}`)
        .join('\n');
      descText += `\n${links}`;
    }
    const { releaseIds, masterIds } = H.extractDiscogsLinks(descText);

    return {
      videoId,
      title,
      channel,
      durationSeconds,
      descriptionReleaseIds: releaseIds,
      descriptionMasterIds: masterIds,
      pageType: 'watch',
    };
  }

  function mountOrUpdateWatchBar() {
    if (!location.pathname.startsWith('/watch')) return;
    const meta = extractWatchPageMeta();
    if (!meta) return;

    const titleContainer =
      document.querySelector('ytd-watch-metadata #title') ||
      document.querySelector('#above-the-fold #title');
    if (!titleContainer) return;

    if (watchBarState && document.contains(watchBarState.host)) {
      const sameVideo =
        watchBarState.meta.videoId === meta.videoId &&
        watchBarState.meta.title === meta.title;
      if (sameVideo) {
        // If Discogs description links just finished rendering, upgrade lookup once
        const gotNewLink =
          meta.descriptionReleaseIds.length > 0 &&
          (!watchBarState.meta.descriptionReleaseIds || watchBarState.meta.descriptionReleaseIds.length === 0) &&
          watchBarState.data?.confidence !== 'description_link';
        if (gotNewLink) {
          watchBarState.meta = meta;
          triggerLookup(watchBarState, { priority: 1, force: true, detailed: true });
        }
        return;
      }
      watchBarState.meta = meta;
      watchBarState.status = 'idle';
      watchBarState.data = null;
      watchBarState.reqSeq += 1;
      renderWatchBar(watchBarState);
    } else {
      const host = document.createElement('div');
      host.className = 'vvc-watch-host';
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = WATCH_SHADOW_CSS;
      const container = document.createElement('div');
      container.className = 'vvc-watch-bar';
      shadow.append(style, container);
      titleContainer.insertAdjacentElement('afterend', host);

      watchBarState = {
        isWatchBar: true,
        host,
        container,
        meta,
        status: 'idle',
        data: null,
        enriching: false,
        reqSeq: 0,
      };

      container.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPopover(host, watchBarState);
      });
      renderWatchBar(watchBarState);
    }

    if (!settings.enabled || settings.scanMode === 'manual') return;

    const hasLink = meta.descriptionReleaseIds.length > 0 || meta.descriptionMasterIds.length > 0;
    const shouldAuto =
      settings.scanMode === 'all' ||
      H.isLikelyMusic({
        title: meta.title,
        channel: meta.channel,
        durationSeconds: meta.durationSeconds,
        hasDiscogsLink: hasLink,
        pageType: 'watch',
      });

    if (shouldAuto) {
      triggerLookup(watchBarState, { priority: 1, detailed: true });
    }
  }

  // ---------------------------------------------------------------------------
  // Giant Playlist Digging Bar (sticky floating dock on /playlist pages)
  // ---------------------------------------------------------------------------

  const PLAYLIST_BAR_CSS = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    }
    .vvc-pl-bar {
      background: rgba(18, 21, 28, 0.96);
      backdrop-filter: blur(12px);
      color: #F3F4F6;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 12px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.65);
      padding: 11px 12px;
      width: 344px;
      max-width: calc(100vw - 32px);
      font-size: 12px;
      line-height: 1.38;
    }
    .vvc-pl-bar.mini {
      width: auto;
      padding: 7px 12px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
    }
    .vvc-pl-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 7px;
    }
    .vvc-pl-title {
      display: flex;
      align-items: center;
      gap: 7px;
      font-weight: 700;
      font-size: 12.5px;
      color: #F9FAFB;
    }
    .vvc-pl-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #34D399;
      flex-shrink: 0;
    }
    .vvc-pl-dot.busy { background: #FFA800; animation: vvc-blink 1.2s ease-in-out infinite; }
    .vvc-pl-dot.cool { background: #F97316; }
    @keyframes vvc-blink { 0%,100%{opacity:.4} 50%{opacity:1} }
    .vvc-pl-min-btn {
      appearance: none;
      background: transparent;
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #9CA3AF;
      cursor: pointer;
      font-size: 14px;
      line-height: 1;
      width: 24px;
      height: 24px;
      border-radius: 6px;
    }
    .vvc-pl-min-btn:hover { background: #232836; color: #F9FAFB; }
    .vvc-pl-stats {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      color: #9CA3AF;
      font-variant-numeric: tabular-nums;
      margin-bottom: 7px;
    }
    .vvc-pl-stats strong { color: #F9FAFB; font-weight: 700; }
    .vvc-pl-progress {
      height: 4px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.1);
      overflow: hidden;
      margin-bottom: 7px;
    }
    .vvc-pl-progress-fill {
      height: 100%;
      background: #FFA800;
      transition: width 0.25s ease;
    }
    .vvc-pl-status {
      font-size: 11px;
      color: #8B92A5;
      margin-bottom: 8px;
    }
    .vvc-pl-status.warn { color: #FFB833; }
    .vvc-pl-status.ok { color: #34D399; }
    .vvc-pl-actions {
      display: flex;
      gap: 6px;
      margin-bottom: 7px;
    }
    .vvc-pl-btn {
      flex: 1;
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: #202430;
      color: #F3F4F6;
      font-size: 11.5px;
      font-weight: 600;
      padding: 6px 8px;
      border-radius: 8px;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;
      white-space: nowrap;
    }
    .vvc-pl-btn:hover { background: #2A3040; border-color: rgba(255, 255, 255, 0.24); }
    .vvc-pl-btn.primary {
      background: #FFA800;
      border-color: #FFA800;
      color: #111318;
      font-weight: 700;
    }
    .vvc-pl-btn.primary:hover { background: #FFB627; }
    .vvc-pl-btn.want {
      background: rgba(255, 168, 0, 0.14);
      border-color: rgba(255, 168, 0, 0.45);
      color: #FFD166;
      font-weight: 700;
    }
    .vvc-pl-btn.want:hover { background: rgba(255, 168, 0, 0.24); }
    .vvc-pl-btn:disabled { opacity: 0.55; cursor: default; }
    .vvc-pl-filters {
      display: flex;
      gap: 5px;
    }
    .vvc-pl-chip {
      flex: 1;
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: #1A1E28;
      color: #9CA3AF;
      font-size: 11px;
      font-weight: 600;
      padding: 4px 5px;
      border-radius: 999px;
      cursor: pointer;
      text-align: center;
    }
    .vvc-pl-chip:hover { background: #232836; color: #F3F4F6; }
    .vvc-pl-chip.active {
      background: rgba(255, 168, 0, 0.16);
      border-color: rgba(255, 168, 0, 0.55);
      color: #FFD166;
    }
  `;

  function getPlaylistBadges() {
    const out = [];
    for (const b of thumbMap.values()) {
      if (b.meta?.pageType === 'playlist' && b.card && document.contains(b.card)) {
        out.push(b);
      }
    }
    return out;
  }

  function applyPlaylistRowFilter(badgeState) {
    if (!badgeState?.card || badgeState.meta?.pageType !== 'playlist') return;
    if (playlistFilterTier === 'all' || !location.pathname.startsWith('/playlist')) {
      badgeState.card.classList.remove('vvc-row-dimmed');
      return;
    }
    const price = badgeState.data?.primaryPrice;
    const tier = price ? H.getPriceTier(price.value, price.currency) : 'none';
    const matches =
      (playlistFilterTier === 'bargain' && tier === 'bargain') ||
      (playlistFilterTier === 'mid' && tier === 'mid') ||
      (playlistFilterTier === 'rare' && (tier === 'pricey' || tier === 'grail'));
    badgeState.card.classList.toggle('vvc-row-dimmed', !matches);
  }

  function applyAllPlaylistFilters() {
    for (const b of getPlaylistBadges()) {
      applyPlaylistRowFilter(b);
    }
  }

  function queueAllPlaylistTracks() {
    const badges = getPlaylistBadges();
    for (const b of badges) {
      if (b.status !== 'idle') continue;
      triggerLookup(b, { priority: 3, detailed: false, queueType: 'playlist' });
    }
  }

  function ensurePlaylistBar() {
    if (playlistBarHost && document.documentElement.contains(playlistBarHost)) return;
    playlistBarHost = document.createElement('div');
    playlistBarHost.id = 'vvc-playlist-bar-host';
    const shadow = playlistBarHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = PLAYLIST_BAR_CSS;
    playlistBarEl = document.createElement('div');
    shadow.append(style, playlistBarEl);
    document.documentElement.appendChild(playlistBarHost);
  }

  function removePlaylistBar() {
    if (playlistBarHost) {
      playlistBarHost.remove();
      playlistBarHost = null;
      playlistBarEl = null;
    }
    playlistAutoScanActive = false;
    playlistFilterTier = 'all';
    if (cooldownTickTimer) {
      clearInterval(cooldownTickTimer);
      cooldownTickTimer = null;
    }
  }

  function updatePlaylistBar() {
    if (!location.pathname.startsWith('/playlist') || !settings.enabled) {
      removePlaylistBar();
      return;
    }

    const badges = getPlaylistBadges();
    if (badges.length === 0) {
      if (playlistBarHost) playlistBarHost.style.display = 'none';
      return;
    }

    ensurePlaylistBar();
    playlistBarHost.style.display = 'block';

    let pricedCount = 0;
    let doneCount = 0;
    let pendingCount = 0;
    let totalVal = 0;
    let maxVal = 0;
    let minVal = Infinity;
    let currency = settings.currency || 'GBP';

    for (const b of badges) {
      if (b.status === 'done') {
        doneCount += 1;
        const p = b.data?.primaryPrice;
        if (p && H.isValidPrice(p.value)) {
          pricedCount += 1;
          currency = p.currency || currency;
          totalVal += p.value;
          if (p.value > maxVal) maxVal = p.value;
          if (p.value < minVal) minVal = p.value;
        }
      } else if (b.status === 'loading' || b.status === 'queued') {
        pendingCount += 1;
      }
    }

    const remainingToQueue = badges.length - doneCount - pendingCount;
    const pct = badges.length > 0 ? Math.round((doneCount / badges.length) * 100) : 0;
    const cooldownSec = Math.max(0, Math.ceil((rateLimitState.pausedMs || 0) / 1000));
    const isWorking = pendingCount > 0 || queueStatus.playlistQueueLength > 0;

    // Collect unique matched releases eligible for batch Wantlist (respecting active tier filter!)
    const eligibleWantlistMap = new Map();
    for (const b of badges) {
      if (b.status !== 'done' || !b.data?.releaseId || b.data.inWantlist) continue;
      if (playlistFilterTier !== 'all') {
        const p = b.data?.primaryPrice;
        const tier = p ? H.getPriceTier(p.value, p.currency) : 'none';
        const tierMatch =
          (playlistFilterTier === 'bargain' && tier === 'bargain') ||
          (playlistFilterTier === 'mid' && tier === 'mid') ||
          (playlistFilterTier === 'rare' && (tier === 'pricey' || tier === 'grail'));
        if (!tierMatch) continue;
      }
      const rid = String(b.data.releaseId);
      if (!eligibleWantlistMap.has(rid)) {
        eligibleWantlistMap.set(rid, {
          releaseId: rid,
          videoId: b.meta.videoId,
          title: b.meta.title,
        });
      }
    }
    const eligibleWantlist = [...eligibleWantlistMap.values()];
    const filterLabel =
      playlistFilterTier === 'bargain'
        ? '≤£15 '
        : playlistFilterTier === 'mid'
        ? '£15–45 '
        : playlistFilterTier === 'rare'
        ? '£45+ '
        : '';

    if (cooldownSec > 0 && !cooldownTickTimer) {
      cooldownTickTimer = setInterval(() => {
        if (rateLimitState.pausedMs > 0) {
          rateLimitState.pausedMs = Math.max(0, rateLimitState.pausedMs - 1000);
          updatePlaylistBar();
        } else {
          clearInterval(cooldownTickTimer);
          cooldownTickTimer = null;
        }
      }, 1000);
    }

    if (playlistBarMinimized) {
      playlistBarEl.className = 'vvc-pl-bar mini';
      playlistBarEl.innerHTML = `
        <span class="vvc-pl-dot ${cooldownSec > 0 ? 'cool' : isWorking || wantlistBatchState.running ? 'busy' : ''}"></span>
        <strong>${doneCount}/${badges.length}</strong>
        <span>${pricedCount ? `· ${H.formatCompactPrice(totalVal, currency)}` : 'Crate Digger'}</span>
      `;
      playlistBarEl.onclick = () => {
        playlistBarMinimized = false;
        updatePlaylistBar();
      };
      return;
    }

    playlistBarEl.onclick = null;
    playlistBarEl.className = 'vvc-pl-bar';

    let statusText = `${rateLimitState.remaining ?? 60}/${rateLimitState.limit ?? 60} Discogs quota`;
    let statusClass = '';
    if (wantlistBatchState.running) {
      statusText = `Adding to Wantlist: ${wantlistBatchState.done}/${wantlistBatchState.total} (${wantlistBatchState.added} added)`;
      statusClass = 'warn';
    } else if (wantlistBatchState.message) {
      statusText = wantlistBatchState.message;
      statusClass = wantlistBatchState.failed ? 'warn' : 'ok';
    } else if (cooldownSec > 0) {
      statusText = `Discogs breather: ${cooldownSec}s — auto-resuming`;
      statusClass = 'warn';
    } else if (queueStatus.queuePaused) {
      statusText = `Paused · ${pendingCount} queued`;
      statusClass = 'warn';
    } else if (isWorking) {
      const modeLabel = rateLimitState.pacingMode === 'cruise' ? 'Cruise control' : 'Scanning';
      statusText = `${modeLabel} · ${pendingCount} queued · ${rateLimitState.remaining ?? 60}/${rateLimitState.limit ?? 60} quota`;
    } else if (doneCount === badges.length && badges.length > 0) {
      statusText = `All ${badges.length} loaded tracks saved`;
    }

    playlistBarEl.innerHTML = `
      <div class="vvc-pl-top">
        <div class="vvc-pl-title">
          <span class="vvc-pl-dot ${cooldownSec > 0 ? 'cool' : isWorking || wantlistBatchState.running ? 'busy' : ''}"></span>
          <span>Playlist Crate Digger</span>
        </div>
        <button class="vvc-pl-min-btn" data-pl-action="minimize" title="Minimize">−</button>
      </div>

      <div class="vvc-pl-stats">
        <span><strong>${doneCount}/${badges.length}</strong> checked</span>
        ${pricedCount > 0 ? `<span>Total <strong>${H.formatCompactPrice(totalVal, currency)}</strong></span>` : ''}
        ${maxVal > 0 ? `<span>Top <strong>${H.formatCompactPrice(maxVal, currency)}</strong></span>` : ''}
        ${minVal < Infinity ? `<span>Low <strong>${H.formatCompactPrice(minVal, currency)}</strong></span>` : ''}
      </div>

      <div class="vvc-pl-progress">
        <div class="vvc-pl-progress-fill" style="width:${pct}%"></div>
      </div>

      <div class="vvc-pl-status ${statusClass}">${H.escapeHtml(statusText)}</div>

      <div class="vvc-pl-actions">
        ${remainingToQueue > 0 ? `
          <button class="vvc-pl-btn primary" data-pl-action="price-all">Price All (${remainingToQueue})</button>
        ` : ''}
        ${isWorking ? `
          <button class="vvc-pl-btn" data-pl-action="${queueStatus.queuePaused ? 'resume' : 'pause'}">
            ${queueStatus.queuePaused ? 'Resume' : 'Pause'}
          </button>
          <button class="vvc-pl-btn" data-pl-action="stop">Stop</button>
        ` : ''}
        ${wantlistBatchState.running ? `
          <button class="vvc-pl-btn" data-pl-action="stop-wantlist">Stop Wantlist</button>
        ` : settings.hasToken && eligibleWantlist.length > 0 ? `
          <button class="vvc-pl-btn want" data-pl-action="wantlist-all">+ Wantlist ${filterLabel}(${eligibleWantlist.length})</button>
        ` : ''}
      </div>

      <div class="vvc-pl-filters">
        <button class="vvc-pl-chip ${playlistFilterTier === 'all' ? 'active' : ''}" data-pl-filter="all">All</button>
        <button class="vvc-pl-chip ${playlistFilterTier === 'bargain' ? 'active' : ''}" data-pl-filter="bargain">≤£15</button>
        <button class="vvc-pl-chip ${playlistFilterTier === 'mid' ? 'active' : ''}" data-pl-filter="mid">£15–45</button>
        <button class="vvc-pl-chip ${playlistFilterTier === 'rare' ? 'active' : ''}" data-pl-filter="rare">£45+</button>
      </div>
    `;

    playlistBarEl.querySelector('[data-pl-action="minimize"]')?.addEventListener('click', () => {
      playlistBarMinimized = true;
      updatePlaylistBar();
    });
    playlistBarEl.querySelector('[data-pl-action="price-all"]')?.addEventListener('click', () => {
      wantlistBatchState.message = '';
      playlistAutoScanActive = true;
      if (queueStatus.queuePaused) sendMsg({ type: 'VVC_RESUME_QUEUE' });
      queueAllPlaylistTracks();
      updatePlaylistBar();
    });
    playlistBarEl.querySelector('[data-pl-action="pause"]')?.addEventListener('click', async () => {
      await sendMsg({ type: 'VVC_PAUSE_QUEUE' });
      queueStatus.queuePaused = true;
      updatePlaylistBar();
    });
    playlistBarEl.querySelector('[data-pl-action="resume"]')?.addEventListener('click', async () => {
      await sendMsg({ type: 'VVC_RESUME_QUEUE' });
      queueStatus.queuePaused = false;
      updatePlaylistBar();
    });
    playlistBarEl.querySelector('[data-pl-action="stop"]')?.addEventListener('click', async () => {
      playlistAutoScanActive = false;
      await sendMsg({ type: 'VVC_CANCEL_PLAYLIST_QUEUE' });
      updatePlaylistBar();
    });
    playlistBarEl.querySelector('[data-pl-action="wantlist-all"]')?.addEventListener('click', async () => {
      if (!eligibleWantlist.length) return;
      const plTitleEl =
        document.querySelector('yt-page-header-view-model h1') ||
        document.querySelector('ytd-playlist-header-renderer h1') ||
        document.querySelector('h1');
      const playlistTitle = (plTitleEl?.textContent || document.title || 'YouTube playlist').replace(/\s+/g, ' ').trim();
      wantlistBatchState = {
        running: true,
        total: eligibleWantlist.length,
        done: 0,
        added: 0,
        failed: 0,
        message: '',
      };
      updatePlaylistBar();
      const res = await sendMsg({
        type: 'VVC_BATCH_WANTLIST',
        items: eligibleWantlist,
        playlistTitle,
      });
      if (!res?.ok) {
        wantlistBatchState.running = false;
        wantlistBatchState.failed = 1;
        wantlistBatchState.message = res?.error || 'Could not start Wantlist batch.';
        updatePlaylistBar();
      }
    });
    playlistBarEl.querySelector('[data-pl-action="stop-wantlist"]')?.addEventListener('click', async () => {
      await sendMsg({ type: 'VVC_CANCEL_BATCH_WANTLIST' });
      wantlistBatchState.running = false;
      wantlistBatchState.message = `Stopped · added ${wantlistBatchState.added} to Wantlist`;
      updatePlaylistBar();
    });
    playlistBarEl.querySelectorAll('[data-pl-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        playlistFilterTier = btn.getAttribute('data-pl-filter') || 'all';
        applyAllPlaylistFilters();
        updatePlaylistBar();
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Scanning, batch cache hydration, cleanup & SPA observers
  // ---------------------------------------------------------------------------

  async function hydrateBatchCache(newBadges) {
    if (!newBadges.length || !settings.enabled) return;
    const ids = [...new Set(newBadges.map((b) => b.meta?.videoId).filter(Boolean))];
    if (!ids.length) return;

    const res = await sendMsg({ type: 'VVC_BATCH_CACHE_CHECK', videoIds: ids });
    const hits = res?.hits;
    if (!hits || typeof hits !== 'object') return;

    let hydrated = false;
    for (const [vid, data] of Object.entries(hits)) {
      syncBadgeData(vid, data);
      const set = videoIdToBadges.get(vid);
      if (set) {
        for (const b of set) applyPlaylistRowFilter(b);
      }
      hydrated = true;
    }
    if (hydrated) updatePlaylistBar();
  }

  function pruneDetachedBadges() {
    for (const [thumbEl, badgeState] of thumbMap.entries()) {
      if (!document.contains(thumbEl)) {
        intersectionObserver.unobserve(thumbEl);
        unregisterVideoId(badgeState.meta.videoId, badgeState);
        thumbMap.delete(thumbEl);
      }
    }
  }

  let scanTimer = null;
  function scheduleScan(delay = 220) {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanPage();
    }, delay);
  }

  function scanPage() {
    pruneDetachedBadges();
    const cards = document.querySelectorAll(CARD_SELECTORS);
    const newlyMounted = [];
    for (const card of cards) {
      const mounted = mountOrUpdateCard(card);
      if (mounted) newlyMounted.push(mounted);
    }
    mountOrUpdateWatchBar();
    updatePlaylistBar();

    if (newlyMounted.length > 0) {
      hydrateBatchCache(newlyMounted).then(() => {
        // If user clicked "Price All" on a giant playlist, auto-queue newly scrolled-in tracks too!
        if (playlistAutoScanActive && location.pathname.startsWith('/playlist')) {
          queueAllPlaylistTracks();
          updatePlaylistBar();
        }
      });
    }
  }

  function rescanAllBadges() {
    closePopover();
    for (const [thumbEl, badgeState] of thumbMap.entries()) {
      badgeState.status = 'idle';
      badgeState.data = null;
      badgeState.reqSeq += 1;
      renderThumbnailBadge(badgeState);
      applyPlaylistRowFilter(badgeState);
      intersectionObserver.unobserve(thumbEl);
      intersectionObserver.observe(thumbEl);
    }
    if (watchBarState) {
      watchBarState.status = 'idle';
      watchBarState.data = null;
      watchBarState.reqSeq += 1;
      renderWatchBar(watchBarState);
      mountOrUpdateWatchBar();
    }
    updatePlaylistBar();
  }

  // Listen to background broadcasts (settings changes, cache clears, queue & rate limit updates)
  chrome.runtime.onMessage.addListener((message) => {
    if (!message || !message.type) return;
    if (message.type === 'VVC_SETTINGS_UPDATED' && message.settings) {
      settings = { ...settings, ...message.settings };
      if (message.needsRescan) {
        rescanAllBadges();
      } else {
        for (const b of thumbMap.values()) renderThumbnailBadge(b);
        if (watchBarState) renderWatchBar(watchBarState);
        updatePlaylistBar();
      }
    } else if (message.type === 'VVC_CACHE_CLEARED') {
      rescanAllBadges();
    } else if (message.type === 'VVC_QUEUE_STATUS') {
      if (message.rateLimit) rateLimitState = message.rateLimit;
      queueStatus = {
        queueLength: message.queueLength ?? queueStatus.queueLength,
        playlistQueueLength: message.playlistQueueLength ?? queueStatus.playlistQueueLength,
        queuePaused: Boolean(message.queuePaused),
      };
      updatePlaylistBar();
    } else if (message.type === 'VVC_RATE_LIMIT_UPDATE' && message.rateLimit) {
      rateLimitState = message.rateLimit;
      updatePlaylistBar();
    } else if (message.type === 'VVC_WANTLIST_BATCH_PROGRESS' && message.batch) {
      const b = message.batch;
      wantlistBatchState = {
        running: Boolean(b.running),
        total: b.total || 0,
        done: b.done || 0,
        added: b.added || 0,
        failed: b.failed || 0,
        message: b.completed
          ? b.cancelled
            ? `Stopped · added ${b.added} to Wantlist`
            : b.failed
            ? `Added ${b.added} to Wantlist (${b.failed} failed)`
            : `Added ${b.added} ${b.added === 1 ? 'release' : 'releases'} to Wantlist ✓`
          : '',
      };
      if (b.addedReleaseId) {
        for (const badge of thumbMap.values()) {
          if (badge.data && String(badge.data.releaseId) === String(b.addedReleaseId)) {
            badge.data = { ...badge.data, inWantlist: true };
            renderThumbnailBadge(badge);
          }
        }
      }
      updatePlaylistBar();
    }
  });

  // Boot
  async function init() {
    const state = await sendMsg({ type: 'VVC_GET_STATE' });
    if (state?.settings) {
      settings = { ...settings, ...state.settings };
    }
    if (state?.rateLimit) {
      rateLimitState = state.rateLimit;
    }
    queueStatus = {
      queueLength: state?.queueLength ?? 0,
      playlistQueueLength: state?.playlistQueueLength ?? 0,
      queuePaused: Boolean(state?.queuePaused),
    };

    scanPage();

    // Watch YouTube SPA navigations
    window.addEventListener('yt-navigate-finish', () => {
      closePopover();
      if (!location.pathname.startsWith('/playlist')) {
        removePlaylistBar();
      }
      scheduleScan(300);
      setTimeout(() => mountOrUpdateWatchBar(), 900);
    });
    window.addEventListener('yt-page-data-updated', () => scheduleScan(250));

    // Observe dynamic feed loads & virtualized list updates
    const domObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.addedNodes.length > 0) {
          scheduleScan(260);
          return;
        }
      }
    });
    if (document.body) {
      domObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  init();
})();
