// Регистрация Service Worker PWA Круглик.
// Работает в подпапке GitHub Pages: все пути относительные (./).
// При обновлении сборки SW активируется сразу и страница перезагружается один раз.
// В Telegram Desktop SW не регистрируем (и снимаем ранее зарегистрированный):
// WebView Telegram Desktop нестабильно работает с Service Worker.
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;

  function isTelegramDesktop() {
    try {
      var tg = window.Telegram && window.Telegram.WebApp;
      if (tg && String(tg.platform || '').toLowerCase() === 'tdesktop') return true;
      var raw = String((window.location && window.location.hash) || '') +
        '&' +
        String((window.location && window.location.search) || '');
      return /[?&#]tgWebAppPlatform=tdesktop(?:&|#|$)/i.test(raw);
    } catch (err) {
      return false;
    }
  }

  function isOwnRegistration(reg) {
    try {
      if (!reg) return false;
      var ownScope = new URL('./', window.location.href).href;
      var ownScript = new URL('./sw.js', window.location.href).href;
      if (ownScope && String(reg.scope || '') === ownScope) return true;
      var workers = [reg.active, reg.waiting, reg.installing].filter(Boolean);
      return workers.some(function (worker) {
        return String((worker && worker.scriptURL) || '') === ownScript;
      });
    } catch (err) {
      return false;
    }
  }

  function unregisterOwn() {
    try {
      if (typeof navigator.serviceWorker.getRegistrations !== 'function') return;
      navigator.serviceWorker
        .getRegistrations()
        .then(function (regs) {
          return Promise.all(
            (regs || []).filter(isOwnRegistration).map(function (reg) {
              try {
                return reg.unregister().catch(function () {});
              } catch (err) {
                return Promise.resolve(false);
              }
            }),
          );
        })
        .catch(function () {});
    } catch (err) {
      /* ignore */
    }
  }

  if (isTelegramDesktop()) {
    unregisterOwn();
    return;
  }

  var hadController = Boolean(navigator.serviceWorker.controller);
  var reloading = false;
  var started = false;

  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  function startRegistration() {
    if (started) return;
    // Платформа могла появиться из асинхронно загруженного telegram-web-app.js.
    if (isTelegramDesktop()) {
      unregisterOwn();
      return;
    }
    started = true;
    navigator.serviceWorker
      .register('./sw.js', { scope: './', updateViaCache: 'none' })
      .then(function (reg) {
        // Проверяем обновление при каждом возврате в приложение (только онлайн).
        var refresh = function () {
          if (typeof navigator.onLine === 'boolean' && !navigator.onLine) return;
          reg.update().catch(function () {});
        };
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') refresh();
        });
        window.addEventListener('online', refresh);
        refresh();
      })
      .catch(function (err) {
        console.warn('Service Worker не зарегистрирован', err);
      });
  }

  // Регистрируем как можно раньше, чтобы precache успел завершиться до ухода в офлайн.
  if (document.readyState === 'complete') startRegistration();
  else window.addEventListener('load', startRegistration);
})();
