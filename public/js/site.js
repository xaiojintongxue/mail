(function () {
  'use strict';
  var config = { shipping_flat_cents: 490, free_shipping_threshold_cents: 8000, currency: 'EUR', user_id: 0 };
  var cart = [];
  var productMap = {};
  // UI strings come from the server-side i18n dictionary (all 5 languages).
  var I18N = {};
  try { var i18nEl = document.getElementById('nsI18n'); if (i18nEl) I18N = JSON.parse(i18nEl.textContent || '{}'); } catch (e) { I18N = {}; }
  function L(key, fallback) { return I18N[key] || fallback; }

  function cartKey() {
    return config.user_id ? 'ns_cart_u' + config.user_id : 'ns_cart_guest';
  }
  function loadCart() {
    try { cart = JSON.parse(localStorage.getItem(cartKey()) || '[]'); } catch (e) { cart = []; }
    if (!Array.isArray(cart)) cart = [];
    if (config.user_id) {
      try {
        var guest = JSON.parse(localStorage.getItem('ns_cart_guest') || '[]');
        if (Array.isArray(guest) && guest.length) {
          guest.forEach(function (g) {
            var existing = cart.find(function (i) { return Number(i.id) === Number(g.id); });
            if (existing) existing.qty = Math.min(99, existing.qty + (Number(g.qty) || 1));
            else cart.push({ id: Number(g.id), qty: Number(g.qty) || 1 });
          });
          localStorage.removeItem('ns_cart_guest');
        }
      } catch (e) {}
    }
    saveCart();
  }
  function saveCart() { localStorage.setItem(cartKey(), JSON.stringify(cart)); }
  function trackCart(type) {
    fetch('/api/cart-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: type }), credentials: 'same-origin' }).catch(function () {});
  }
  function money(cents) {
    return new Intl.NumberFormat('en-IE', { style: 'currency', currency: config.currency || 'EUR' }).format((cents || 0) / 100);
  }
  function clearCart() {
    Object.keys(localStorage).forEach(function (k) {
      if (k === 'ns_cart' || k === 'ns_cart_guest' || k.indexOf('ns_cart_u') === 0) localStorage.removeItem(k);
    });
    cart = [];
    updateBadge(); renderCart();
  }
  function updateBadge() {
    var count = cart.reduce(function (a, i) { return a + (Number(i.qty) || 1); }, 0);
    var badge = document.getElementById('cartBadge');
    if (badge) badge.textContent = count;
  }
  if (new URLSearchParams(window.location.search).get('checkout') === '1') clearCart();
  function toast(message) {
    var el = document.createElement('div');
    el.className = 'flash flash-success';
    el.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:999;max-width:320px;box-shadow:0 10px 30px rgba(0,0,0,.12)';
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 2600);
  }

  var toggle = document.getElementById('navToggle');
  var nav = document.getElementById('mainNav');
  if (toggle && nav) toggle.addEventListener('click', function () {
    nav.classList.toggle('open');
    toggle.setAttribute('aria-expanded', nav.classList.contains('open') ? 'true' : 'false');
  });

  // Language picker dropdown
  (function initLangPicker() {
    var btn = document.getElementById('langCurrent');
    var menu = document.getElementById('langMenu');
    if (!btn || !menu) return;
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = menu.classList.toggle('open');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', function (e) {
      if (!menu.contains(e.target) && e.target !== btn) {
        menu.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
      }
    });
    // Links already carry ?lang=xx; the server stores the choice in a cookie.
  })();

  document.querySelectorAll('.add-cart').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var id = Number(btn.dataset.id);
      var selector = btn.dataset.qtySelector;
      var qty = selector ? Number(document.querySelector(selector).value) || 1 : 1;
      var existing = cart.find(function (i) { return Number(i.id) === id; });
      if (existing) existing.qty = Math.min(99, existing.qty + qty);
      else cart.push({ id: id, qty: qty });
      saveCart(); updateBadge(); trackCart('add');
      toast(btn.textContent.trim() + ' ✓');
    });
  });

  // ── Product gallery: thumbnails, prev/next arrows, and a lightbox ──
  var mainImage = document.getElementById('mainImage');
  if (mainImage) {
    var galleryImages = (mainImage.dataset.images || mainImage.src).split('|');
    var thumbs = Array.prototype.slice.call(document.querySelectorAll('.thumbs img'));
    function setActive(i) {
      if (i < 0 || i >= galleryImages.length) return;
      mainImage.dataset.index = i;
      mainImage.src = galleryImages[i];
      thumbs.forEach(function (t, idx) { t.classList.toggle('active', idx === i); });
      var lb = document.getElementById('lightboxImg');
      if (lb && document.getElementById('lightbox').style.display !== 'none') lb.src = galleryImages[i];
    }
    thumbs.forEach(function (img) {
      img.addEventListener('click', function () { setActive(Number(img.dataset.index || 0)); });
    });
    var prevBtn = mainImage.parentElement.querySelector('.gallery-nav.prev');
    var nextBtn = mainImage.parentElement.querySelector('.gallery-nav.next');
    if (prevBtn) prevBtn.addEventListener('click', function () { setActive(Number(mainImage.dataset.index || 0) - 1); });
    if (nextBtn) nextBtn.addEventListener('click', function () { setActive(Number(mainImage.dataset.index || 0) + 1); });

    // Lightbox
    var lightbox = document.getElementById('lightbox');
    if (lightbox) {
      var lbImg = document.getElementById('lightboxImg');
      var openLb = function () { lbImg.src = galleryImages[Number(mainImage.dataset.index || 0)]; lightbox.style.display = 'flex'; lightbox.setAttribute('aria-hidden', 'false'); };
      var closeLb = function () { lightbox.style.display = 'none'; lightbox.setAttribute('aria-hidden', 'true'); };
      mainImage.addEventListener('click', openLb);
      lightbox.querySelector('.lightbox-close').addEventListener('click', closeLb);
      lightbox.querySelector('.lightbox-nav.prev').addEventListener('click', function () { setActive(Number(mainImage.dataset.index || 0) - 1); });
      lightbox.querySelector('.lightbox-nav.next').addEventListener('click', function () { setActive(Number(mainImage.dataset.index || 0) + 1); });
      lightbox.addEventListener('click', function (e) { if (e.target === lightbox) closeLb(); });
      document.addEventListener('keydown', function (e) {
        if (lightbox.style.display === 'none') return;
        if (e.key === 'Escape') closeLb();
        else if (e.key === 'ArrowLeft') setActive(Number(mainImage.dataset.index || 0) - 1);
        else if (e.key === 'ArrowRight') setActive(Number(mainImage.dataset.index || 0) + 1);
      });
    }
  }

  function renderCart() {
    var holder = document.getElementById('cartItems');
    if (!holder) return;
    holder.innerHTML = '';
    var subtotal = 0;
    cart.forEach(function (item) {
      var p = productMap[item.id];
      if (!p) return;
      var nowIso = new Date().toISOString();
      var flashValid = p.flash_active && p.flash_price_cents &&
        (!p.flash_start || p.flash_start <= nowIso) && (!p.flash_end || p.flash_end >= nowIso);
      var price = flashValid ? p.flash_price_cents : p.price_cents;
      subtotal += price * item.qty;
      var name = document.documentElement.lang === 'zh' ? p.name_zh : p.name_en;
      var div = document.createElement('div');
      div.className = 'cart-line';
      var image = p.images && p.images[0] ? '<img src="' + p.images[0] + '" alt="">' : '';
      div.innerHTML = image + '<div class="line-info"><strong>' + name + '</strong><small class="muted">' + money(price) + '</small></div>' +
        '<input type="number" min="1" max="' + p.stock + '" value="' + item.qty + '" data-cart-qty="' + item.id + '">' +
        '<button class="remove-btn" data-remove="' + item.id + '">' + L('remove', 'Remove') + '</button>';
      holder.appendChild(div);
    });
    var shipping = subtotal >= (config.free_shipping_threshold_cents || 8000) ? 0 : (config.shipping_flat_cents || 490);
    var set = function (id, value) { var el = document.getElementById(id); if (el) el.textContent = value; };
    set('subtotal', money(subtotal));
    set('shipping', shipping === 0 ? L('free', 'Free') : money(shipping));
    set('grandTotal', money(subtotal + shipping));
    var empty = document.getElementById('cartEmpty');
    var summary = document.getElementById('cartSummary');
    if (empty) empty.classList.toggle('hidden', cart.length > 0);
    if (summary) summary.style.display = cart.length ? '' : 'none';
    var hidden = document.getElementById('checkoutItems');
    if (hidden) hidden.value = JSON.stringify(cart);
    holder.querySelectorAll('[data-cart-qty]').forEach(function (input) {
      input.addEventListener('change', function () {
        var id = Number(input.dataset.cartQty);
        var item = cart.find(function (i) { return Number(i.id) === id; });
        if (item) { item.qty = Math.min(99, Math.max(1, Number(input.value) || 1)); saveCart(); renderCart(); }
      });
    });
    holder.querySelectorAll('[data-remove]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        cart = cart.filter(function (i) { return Number(i.id) !== Number(btn.dataset.remove); });
        saveCart(); updateBadge(); trackCart('remove'); renderCart();
      });
    });
  }

  var form = document.getElementById('checkoutForm');
  if (form) {
    form.addEventListener('submit', function () {
      var hidden = document.getElementById('checkoutItems');
      if (hidden) hidden.value = JSON.stringify(cart);
      trackCart('checkout');
    });
    var orderOnly = document.getElementById('orderOnlyButton');
    var payButton = document.getElementById('payButton');
    if (orderOnly) orderOnly.addEventListener('click', function () {
      document.getElementById('payNow').value = '0';
      form.submit();
    });
    if (payButton) payButton.addEventListener('click', function () { document.getElementById('payNow').value = '1'; });
  }

  document.querySelectorAll('.review-form').forEach(function (f) {
    // Star rating display
    function updateStars(form) {
      var checked = form.querySelector('input[name="rating"]:checked');
      var selected = checked ? parseInt(checked.value, 10) : 0;
      form.querySelectorAll('.stars-row label').forEach(function (label, idx) {
        var star = idx + 1;
        label.classList.toggle('filled', star <= selected);
      });
    }
    f.querySelectorAll('input[name="rating"]').forEach(function (input) {
      input.addEventListener('change', function () { updateStars(f); });
    });
    updateStars(f);
    // Hover preview
    f.querySelectorAll('.stars-row label').forEach(function (label, idx) {
      label.addEventListener('mouseenter', function () {
        var val = idx + 1;
        f.querySelectorAll('.stars-row label').forEach(function (l, i) {
          l.classList.toggle('filled', (i + 1) <= val);
        });
      });
    });
    var starsRow = f.querySelector('.stars-row');
    if (starsRow) starsRow.addEventListener('mouseleave', function () { updateStars(f); });

    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var data = new FormData(f);
      fetch('/api/reviews/' + f.dataset.product, { method: 'POST', body: new URLSearchParams(data), credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (d) { if (d.ok) { toast('Thank you!'); f.reset(); } else { toast(d.error || 'Error'); } })
        .catch(function () { toast('Error'); });
    });
  });

  var refresh = document.getElementById('refreshTracking');
  if (refresh) refresh.addEventListener('click', function () {
    var url = '/api/tracking/' + encodeURIComponent(refresh.dataset.order);
    fetch(url, { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (d) {
      if (d.checkpoints && d.checkpoints.length) location.reload();
      else toast(d.error || 'No new updates');
    });
  });

  var countdown = document.querySelector('.countdown');
  if (countdown && countdown.dataset.end) {
    var end = new Date(countdown.dataset.end).getTime();
    var value = countdown.querySelector('.countdown-value');
    function tick() {
      var diff = Math.max(0, end - Date.now());
      var h = String(Math.floor(diff / 3600000)).padStart(2, '0');
      var m = String(Math.floor(diff % 3600000 / 60000)).padStart(2, '0');
      var s = String(Math.floor(diff % 60000 / 1000)).padStart(2, '0');
      if (value) value.textContent = h + ':' + m + ':' + s;
    }
    tick(); setInterval(tick, 1000);
  }

  var supportModal = document.getElementById('supportModal');
  var supportOpen = document.getElementById('supportOpen');
  var supportClose = document.getElementById('supportClose');
  if (supportOpen && supportModal) {
    supportOpen.addEventListener('click', function () { supportModal.classList.add('open'); supportModal.setAttribute('aria-hidden', 'false'); });
    supportClose.addEventListener('click', function () { supportModal.classList.remove('open'); supportModal.setAttribute('aria-hidden', 'true'); });
    supportModal.addEventListener('click', function (e) { if (e.target === supportModal) supportClose.click(); });
    document.getElementById('supportForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var result = document.getElementById('supportResult');
      var button = e.target.querySelector('button[type=submit],button');
      button.disabled = true;
      fetch('/api/support', { method: 'POST', body: new FormData(e.target), credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          result.innerHTML = '<div class="flash flash-success">' + (d.ok ? (d.emailSent ? L('support_sent', 'Your message was sent to our support team.') : L('support_queued', 'Your message was saved. Email delivery is not configured yet.')) : (d.error || L('error', 'Error'))) + '</div>';
          if (d.ok) e.target.reset();
        })
        .catch(function () { result.innerHTML = '<div class="flash flash-error">Error</div>'; })
        .finally(function () { button.disabled = false; });
    });
  }

  loadCart();
  updateBadge();
  // ── Client-side form validation with clear, localized messages ──
  (function initFormValidation() {
    var MSG = {
      name: L('err_name_required', 'Please enter your name'),
      email: L('err_email_invalid', 'Please enter a valid email address'),
      password: L('err_password_short', 'Password must be at least 8 characters'),
      confirm: L('err_password_mismatch', 'Passwords do not match'),
      address: L('err_address_required', 'Please enter your shipping address'),
      city: L('err_city_required', 'Please enter your city'),
      postal: L('err_postal_required', 'Please enter your postal code'),
      country: L('err_country_required', 'Please enter your country'),
      reason: L('err_return_reason', 'Please enter a reason for the return')
    };
    function fieldError(input, msg) {
      var existing = input.parentElement.querySelector('.field-error');
      if (existing) existing.remove();
      var el = document.createElement('div');
      el.className = 'field-error';
      el.textContent = msg;
      input.insertAdjacentElement('afterend', el);
      input.setAttribute('aria-invalid', 'true');
      input.addEventListener('input', function once() {
        el.remove(); input.removeAttribute('aria-invalid');
        input.removeEventListener('input', once);
      }, { once: true });
    }
    function val(form) {
      var firstBad = null;
      var name = form.querySelector('[name="name"]');
      if (name && name.required && !name.value.trim()) { fieldError(name, MSG.name); firstBad = firstBad || name; }
      var email = form.querySelector('[name="email"]');
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { fieldError(email, MSG.email); firstBad = firstBad || email; }
      var pw = form.querySelector('[name="password"]');
      if (pw && pw.value.length < 8) { fieldError(pw, MSG.password); firstBad = firstBad || pw; }
      var confirm = form.querySelector('[name="confirm_password"]');
      var pw2 = form.querySelector('[name="password"]');
      if (confirm && confirm.value !== (pw2 ? pw2.value : '')) { fieldError(confirm, MSG.confirm); firstBad = firstBad || confirm; }
      var address = form.querySelector('[name="address"]');
      if (address && address.required && !address.value.trim()) { fieldError(address, MSG.address); firstBad = firstBad || address; }
      var city = form.querySelector('[name="city"]');
      if (city && city.required && !city.value.trim()) { fieldError(city, MSG.city); firstBad = firstBad || city; }
      var postal = form.querySelector('[name="postal"]');
      if (postal && postal.required && !postal.value.trim()) { fieldError(postal, MSG.postal); firstBad = firstBad || postal; }
      var country = form.querySelector('[name="country"]');
      if (country && country.required && !country.value.trim()) { fieldError(country, MSG.country); firstBad = firstBad || country; }
      var reason = form.querySelector('textarea[name="reason"]');
      if (reason && reason.required && !reason.value.trim()) { fieldError(reason, MSG.reason); firstBad = firstBad || reason; }
      return !firstBad;
    }
    document.querySelectorAll('form').forEach(function (f) {
      if (f.classList.contains('review-form') || f.id === 'supportForm') return;
      f.addEventListener('submit', function (e) { if (!val(f)) e.preventDefault(); });
    });
  })();
  fetch('/api/config').then(function (r) { return r.json(); }).then(function (d) {
    config = Object.assign(config, d);
    loadCart();
    updateBadge();
    return fetch('/api/products');
  }).then(function (r) { return r.json(); }).then(function (list) {
    list.forEach(function (p) { productMap[p.id] = p; });
    cart = cart.filter(function (i) { return productMap[i.id]; });
    saveCart();
    updateBadge();
    renderCart();
  }).catch(function () { renderCart(); });

  // ── Page-load progress bar: visible feedback on refresh / navigation ──
  (function initPageProgress() {
    var bar = document.getElementById('pageProgress');
    if (!bar) return;
    var t;
    function start() {
      bar.className = 'page-progress active';
      bar.style.width = '0';
      var w = 0;
      clearInterval(t);
      t = setInterval(function () {
        w += Math.random() * 18 + 6;
        if (w >= 90) { w = 90; clearInterval(t); }
        bar.style.width = w + '%';
      }, 160);
    }
    function finish() {
      clearInterval(t);
      bar.style.width = '100%';
      bar.className = 'page-progress done';
      setTimeout(function () { bar.style.width = '0'; bar.className = 'page-progress'; }, 450);
    }
    start();
    window.addEventListener('load', function () { setTimeout(finish, 150); });
    // Also show feedback on any same-origin navigation (link clicks)
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a');
      if (a && a.href && a.href.indexOf(window.location.origin) === 0 && !a.target) start();
    });
  })();
})();
