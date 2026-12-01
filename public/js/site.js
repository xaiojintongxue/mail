(function () {
  'use strict';
  var config = { shipping_flat_cents: 490, free_shipping_threshold_cents: 8000, currency: 'EUR', user_id: 0 };
  var cart = [];
  var productMap = {};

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

  document.querySelectorAll('.lang-switch').forEach(function (a) {
    a.addEventListener('click', function (e) {
      var url = new URL(a.href, window.location.href);
      var params = new URLSearchParams(window.location.search);
      params.set('lang', params.get('lang') === 'zh' ? 'en' : 'zh');
      url.search = params.toString();
      a.href = url.pathname + url.search;
    });
  });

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

  document.querySelectorAll('.thumbs img').forEach(function (img) {
    img.addEventListener('click', function () {
      var main = document.getElementById('mainImage');
      if (main) main.src = img.dataset.src;
      document.querySelectorAll('.thumbs img').forEach(function (i) { i.classList.remove('active'); });
      img.classList.add('active');
    });
  });

  function renderCart() {
    var holder = document.getElementById('cartItems');
    if (!holder) return;
    holder.innerHTML = '';
    var subtotal = 0;
    cart.forEach(function (item) {
      var p = productMap[item.id];
      if (!p) return;
      var price = (p.flash_active && p.flash_price_cents) ? p.flash_price_cents : p.price_cents;
      subtotal += price * item.qty;
      var name = document.documentElement.lang === 'zh' ? p.name_zh : p.name_en;
      var div = document.createElement('div');
      div.className = 'cart-line';
      var image = p.images && p.images[0] ? '<img src="' + p.images[0] + '" alt="">' : '';
      div.innerHTML = image + '<div class="line-info"><strong>' + name + '</strong><small class="muted">' + money(price) + '</small></div>' +
        '<input type="number" min="1" max="' + p.stock + '" value="' + item.qty + '" data-cart-qty="' + item.id + '">' +
        '<button class="remove-btn" data-remove="' + item.id + '">' + (document.documentElement.lang === 'zh' ? '删除' : 'Remove') + '</button>';
      holder.appendChild(div);
    });
    var shipping = subtotal >= (config.free_shipping_threshold_cents || 8000) ? 0 : (config.shipping_flat_cents || 490);
    var set = function (id, value) { var el = document.getElementById(id); if (el) el.textContent = value; };
    set('subtotal', money(subtotal));
    set('shipping', shipping === 0 ? (document.documentElement.lang === 'zh' ? '免费' : 'Free') : money(shipping));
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
          var zh = document.documentElement.lang === 'zh';
          result.innerHTML = '<div class="flash flash-success">' + (d.ok ? (d.emailSent ? (zh ? '您的消息已发送至客服邮箱。' : 'Your message was sent to our support team.') : (zh ? '您的消息已保存，客服邮箱尚未配置完成。' : 'Your message was saved. Email delivery is not configured yet.')) : (d.error || 'Error')) + '</div>';
          if (d.ok) e.target.reset();
        })
        .catch(function () { result.innerHTML = '<div class="flash flash-error">Error</div>'; })
        .finally(function () { button.disabled = false; });
    });
  }

  loadCart();
  updateBadge();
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
})();
