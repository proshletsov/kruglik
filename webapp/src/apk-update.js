// Обновление Android APK из GitHub Releases.
// Модуль не импортирует main.js: state, версия приложения и haptic
// передаются через init-объект createApkUpdateController().

import { esc } from './format.js';
import { icon } from './icons.js';

export function createApkUpdateController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const appVersion = String(opts.appVersion || '');
  const haptic = typeof opts.haptic === 'function' ? opts.haptic : function () {};

  const ANDROID_UPDATE_RELEASE_URL =
    'https://api.github.com/repos/proshletsov/kruglik/releases/latest';
  const ANDROID_UPDATE_TIMEOUT_MS = 8000;
  const ANDROID_RELEASE_DOWNLOAD_PREFIX =
    'https://github.com/proshletsov/kruglik/releases/download/';
  const ANDROID_APK_ASSET = 'Kruglik.apk';
  const ANDROID_SHA_ASSET = 'Kruglik.apk.sha256';

  function hasAndroidUpdateBridge() {
    try {
      return Boolean(window.CardMinderAndroid);
    } catch (err) {
      return false;
    }
  }

  function parseSemver(version) {
    const raw = String(version == null ? '' : version)
      .trim()
      .replace(/^v/i, '');
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw);
    if (!match) return null;
    return {
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
      prerelease: match[4] || '',
    };
  }

  function compareSemver(left, right) {
    const a = parseSemver(left);
    const b = parseSemver(right);
    if (!a || !b) return null;
    if (a.major !== b.major) return a.major > b.major ? 1 : -1;
    if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
    if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
    if (a.prerelease === b.prerelease) return 0;
    if (!a.prerelease) return 1;
    if (!b.prerelease) return -1;
    return a.prerelease < b.prerelease ? -1 : 1;
  }

  function isAllowedAndroidReleaseAssetUrl(url, fileName) {
    const raw = String(url == null ? '' : url);
    if (!raw || raw.length > 512) return false;
    if (!raw.startsWith(ANDROID_RELEASE_DOWNLOAD_PREFIX)) return false;
    if (!raw.endsWith('/' + fileName)) return false;
    if (/[\s?#\\]/.test(raw) || raw.includes('..')) return false;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return false;
      if (parsed.username || parsed.password || parsed.port) return false;
      const prefixPath = '/proshletsov/kruglik/releases/download/';
      if (!parsed.pathname.startsWith(prefixPath)) return false;
      const rest = parsed.pathname.slice(prefixPath.length);
      const slash = rest.indexOf('/');
      if (slash <= 0 || slash !== rest.length - fileName.length - 1) return false;
      const tag = rest.slice(0, slash);
      return rest.slice(slash + 1) === fileName && /^[A-Za-z0-9._-]+$/.test(tag);
    } catch (err) {
      return false;
    }
  }

  function truncateReleaseNotes(text) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return 'Описание изменений не указано.';
    return raw.length > 1200 ? raw.slice(0, 1200).trimEnd() + '…' : raw;
  }

  function evaluateReleaseForUpdate(release, currentVersion) {
    const tag = release && typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
    const version = tag.replace(/^v/i, '');
    if (!parseSemver(version)) {
      return { ok: false, error: 'Некорректная версия в последнем релизе GitHub' };
    }
    const cmp = compareSemver(version, currentVersion);
    if (cmp == null) {
      return { ok: false, error: 'Не удалось сравнить версию релиза с текущей' };
    }
    if (cmp <= 0) return { ok: true, upToDate: true, version: currentVersion };
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const apkAsset = assets.find(function (a) {
      return a && a.name === ANDROID_APK_ASSET;
    });
    const shaAsset = assets.find(function (a) {
      return a && a.name === ANDROID_SHA_ASSET;
    });
    const apkUrl = apkAsset && apkAsset.browser_download_url;
    const shaUrl = shaAsset && shaAsset.browser_download_url;
    if (
      !isAllowedAndroidReleaseAssetUrl(apkUrl, ANDROID_APK_ASSET) ||
      !isAllowedAndroidReleaseAssetUrl(shaUrl, ANDROID_SHA_ASSET)
    ) {
      return {
        ok: false,
        error: 'В релизе отсутствуют проверенные ассеты Kruglik.apk и Kruglik.apk.sha256',
      };
    }
    if (
      !/^[A-Za-z0-9._-]+$/.test(tag) ||
      apkUrl !== ANDROID_RELEASE_DOWNLOAD_PREFIX + tag + '/' + ANDROID_APK_ASSET ||
      shaUrl !== ANDROID_RELEASE_DOWNLOAD_PREFIX + tag + '/' + ANDROID_SHA_ASSET
    ) {
      return { ok: false, error: 'Ссылки на ассеты релиза не совпадают с тегом' };
    }
    return {
      ok: true,
      upToDate: false,
      version: version,
      tag: tag,
      notes: truncateReleaseNotes(release.body),
      apkUrl: apkUrl,
      sha256Url: shaUrl,
    };
  }

  async function fetchLatestAndroidRelease() {
    if (typeof fetch !== 'function') throw new Error('fetch недоступен');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        if (controller) {
          try {
            controller.abort();
          } catch (err) {
            /* ignore */
          }
        }
        reject(new Error('Превышено время ожидания проверки обновлений (8 с)'));
      }, ANDROID_UPDATE_TIMEOUT_MS);
    });
    try {
      const response = await Promise.race([
        fetch(ANDROID_UPDATE_RELEASE_URL, {
          method: 'GET',
          headers: { Accept: 'application/vnd.github+json' },
          cache: 'no-store',
          signal: controller ? controller.signal : undefined,
        }),
        timeout,
      ]);
      if (!response || !response.ok) {
        throw new Error('GitHub API вернул HTTP ' + (response ? response.status : '?'));
      }
      const text = await Promise.race([response.text(), timeout]);
      if (typeof text !== 'string' || text.length > 512 * 1024) {
        throw new Error('Слишком большой ответ GitHub API');
      }
      try {
        return JSON.parse(text);
      } catch (err) {
        throw new Error('Некорректный JSON ответа GitHub API', { cause: err });
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function renderAndroidUpdateInnerHtml() {
    const current = String(appVersion || '');
    const update = state.androidUpdate || { stage: 'idle' };
    const stage = update.stage || 'idle';
    const version = update.version || '';
    const installLabel = 'Установить обновление' + (version ? ' (' + version + ')' : '');
    let html =
      '<div class="section-title">' + icon('refresh') + ' Обновление приложения</div>' +
      '<div class="field-hint">Текущая версия: <b>' +
      esc(current) +
      '</b></div>';
    if (stage === 'idle') {
      html +=
        '<div class="field-hint">Проверка обновлений выполняется только по нажатию кнопки.</div>' +
        '<button type="button" class="btn btn-primary" data-action="check-android-update">Проверить обновления</button>';
    } else if (stage === 'checking') {
      html +=
        '<div class="field-hint" role="status">Проверка обновлений…</div>' +
        '<button type="button" class="btn btn-ghost" disabled>Проверка обновлений…</button>';
    } else if (stage === 'uptodate') {
      html +=
        '<div class="update-status" role="status">Установлена актуальная версия (' +
        esc(current) +
        ')</div>' +
        '<button type="button" class="btn btn-ghost" data-action="check-android-update">Проверить обновления</button>';
    } else if (stage === 'available') {
      html +=
        '<div class="update-status">Доступна новая версия <b>' +
        esc(version) +
        '</b></div>' +
        (update.notes ? '<div class="update-notes">' + esc(update.notes) + '</div>' : '') +
        '<button type="button" class="btn btn-primary" data-action="install-android-update">' +
        esc(installLabel) +
        '</button>';
    } else if (
      stage === 'downloading' ||
      stage === 'verifying' ||
      stage === 'installing'
    ) {
      const percent =
        stage === 'downloading'
          ? Math.max(0, Math.min(100, Number(update.percent) || 0))
          : 100;
      const label =
        stage === 'downloading'
          ? 'Скачивание: ' + percent + '%…'
          : stage === 'verifying'
            ? 'Проверка подписи SHA-256…'
            : 'Открытие установщика…';
      html +=
        '<button type="button" class="btn btn-primary update-loading-btn" disabled role="status">' +
        esc(label) +
        '</button>' +
        '<div class="update-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
        percent +
        '"><div class="update-progress-bar" style="width:' +
        percent +
        '%"></div></div>';
    } else if (stage === 'permission') {
      html +=
        '<div class="update-status" role="status">' +
        esc(
          update.message ||
            'Разрешите установку из этого источника в настройках и нажмите «Установить обновление» ещё раз',
        ) +
        '</div>' +
        (update.apkUrl && update.sha256Url
          ? '<button type="button" class="btn btn-primary" data-action="install-android-update">' +
            esc(installLabel) +
            '</button>'
          : '');
    } else if (stage === 'error') {
      html +=
        '<div class="error-box">' +
        esc(update.error || 'Ошибка обновления') +
        '</div>' +
        (update.apkUrl && update.sha256Url
          ? '<button type="button" class="btn btn-primary" data-action="install-android-update">' +
            esc(installLabel) +
            '</button>'
          : '') +
        '<button type="button" class="btn btn-ghost" data-action="check-android-update">Проверить обновления</button>';
    } else if (stage === 'done') {
      html +=
        '<div class="update-status" role="status">Установщик открыт. Подтвердите установку в системном окне.</div>' +
        '<button type="button" class="btn btn-ghost" data-action="check-android-update">Проверить обновления</button>';
    }
    return html;
  }

  function renderAndroidUpdateHtml() {
    if (!hasAndroidUpdateBridge()) return '';
    return (
      '<div class="android-update-block" id="android-update-card">' +
      renderAndroidUpdateInnerHtml() +
      '</div>'
    );
  }

  function refreshAndroidUpdateCard() {
    const el = document.getElementById('android-update-card');
    if (!el) return;
    el.innerHTML = renderAndroidUpdateInnerHtml();
  }

  async function checkAndroidUpdate() {
    if (!hasAndroidUpdateBridge()) return;
    if (state.androidUpdate && state.androidUpdate.stage === 'checking') return;
    state.androidUpdate = { stage: 'checking' };
    refreshAndroidUpdateCard();
    try {
      const release = await fetchLatestAndroidRelease();
      const result = evaluateReleaseForUpdate(release, appVersion);
      if (!result.ok) {
        state.androidUpdate = { stage: 'error', error: result.error };
        haptic('error');
      } else if (result.upToDate) {
        state.androidUpdate = { stage: 'uptodate', version: result.version };
        haptic('success');
      } else {
        state.androidUpdate = {
          stage: 'available',
          version: result.version,
          tag: result.tag,
          notes: result.notes,
          apkUrl: result.apkUrl,
          sha256Url: result.sha256Url,
        };
        haptic('success');
      }
    } catch (err) {
      state.androidUpdate = {
        stage: 'error',
        error:
          'Не удалось проверить обновления: ' +
          (err && err.message ? err.message : String(err)),
      };
      haptic('error');
    }
    refreshAndroidUpdateCard();
  }

  function installAndroidUpdate() {
    const bridge = window.CardMinderAndroid;
    const update = state.androidUpdate || {};
    if (
      !bridge ||
      typeof bridge.installApkUpdate !== 'function' ||
      !update.apkUrl ||
      !update.sha256Url
    ) {
      state.androidUpdate = Object.assign({}, update, {
        stage: 'error',
        error: 'Нативное обновление недоступно в этой сборке',
      });
      refreshAndroidUpdateCard();
      return;
    }
    state.androidUpdate = Object.assign({}, update, { stage: 'downloading', percent: 0 });
    refreshAndroidUpdateCard();
    try {
      bridge.installApkUpdate(update.apkUrl, update.sha256Url);
      haptic('selection');
    } catch (err) {
      state.androidUpdate = Object.assign({}, update, {
        stage: 'error',
        error:
          'Не удалось запустить загрузку обновления: ' +
          (err && err.message ? err.message : String(err)),
      });
      refreshAndroidUpdateCard();
      haptic('error');
    }
  }

  function handleApkUpdateProgress(payload) {
    let data = payload;
    if (typeof payload === 'string') {
      try {
        data = JSON.parse(payload);
      } catch (err) {
        data = { stage: 'error', message: payload };
      }
    }
    if (!data || typeof data !== 'object') return;
    const stage = String(data.stage || '');
    const base = state.androidUpdate || {};
    if (stage === 'downloading') {
      state.androidUpdate = Object.assign({}, base, {
        stage: 'downloading',
        percent: Math.max(0, Math.min(100, Number(data.percent) || 0)),
      });
    } else if (stage === 'verifying') {
      state.androidUpdate = Object.assign({}, base, { stage: 'verifying', percent: 100 });
    } else if (stage === 'installing') {
      state.androidUpdate = Object.assign({}, base, { stage: 'installing', percent: 100 });
    } else if (stage === 'permission') {
      state.androidUpdate = Object.assign({}, base, {
        stage: 'permission',
        message: String(
          data.message ||
            'Разрешите установку из этого источника в настройках и нажмите «Установить обновление» ещё раз',
        ),
      });
    } else if (stage === 'done') {
      state.androidUpdate = Object.assign({}, base, { stage: 'done' });
    } else if (stage === 'error') {
      state.androidUpdate = Object.assign({}, base, {
        stage: 'error',
        error: String(data.message || data.error || 'Ошибка обновления'),
      });
      haptic('error');
    } else {
      return;
    }
    refreshAndroidUpdateCard();
  }

  return {
    hasAndroidUpdateBridge: hasAndroidUpdateBridge,
    parseSemver: parseSemver,
    compareSemver: compareSemver,
    isAllowedAndroidReleaseAssetUrl: isAllowedAndroidReleaseAssetUrl,
    truncateReleaseNotes: truncateReleaseNotes,
    evaluateReleaseForUpdate: evaluateReleaseForUpdate,
    fetchLatestAndroidRelease: fetchLatestAndroidRelease,
    renderAndroidUpdateInnerHtml: renderAndroidUpdateInnerHtml,
    renderAndroidUpdateHtml: renderAndroidUpdateHtml,
    refreshAndroidUpdateCard: refreshAndroidUpdateCard,
    checkAndroidUpdate: checkAndroidUpdate,
    installAndroidUpdate: installAndroidUpdate,
    handleApkUpdateProgress: handleApkUpdateProgress,
  };
}
