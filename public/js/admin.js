(function () {
  'use strict';
  var lang = document.documentElement.lang;

  var toggle = document.getElementById('adminNavToggle');
  var sidebar = document.getElementById('adminSidebar');
  if (toggle && sidebar) toggle.addEventListener('click', function () { sidebar.classList.toggle('open'); });

  // Language picker dropdown
  (function initLangPicker() {
    var btn = document.getElementById('adminLangCurrent') || document.getElementById('langCurrent');
    var menu = document.getElementById('adminLangMenu') || document.getElementById('langMenu');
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
  })();

  // ── Interactive charts: bar/line toggle, hover tooltip, animated bars ──
  function fmtValue(v, unit) {
    if (unit) return unit + Number(v).toLocaleString();
    return Number(v).toLocaleString();
  }
  function drawCharts() {
    document.querySelectorAll('[data-chart]').forEach(function (holder, idx) {
      var data;
      try { data = JSON.parse(holder.getAttribute('data-chart')); } catch (e) { return; }
      var values = (data.values || []).map(Number);
      var card = holder.closest('.chart-card');
      var tooltip = card && card.querySelector('.chart-tooltip');
      if (!values.length) { holder.innerHTML = '<p class="muted center">No data yet</p>'; return; }
      var w = Math.max(320, holder.clientWidth || 600), h = 210;
      var pad = { l: 42, r: 14, t: 16, b: 28 };
      var plotW = w - pad.l - pad.r, plotH = h - pad.t - pad.b;
      var max = Math.max.apply(null, values.concat([1]));
      var total = values.reduce(function (a, b) { return a + b; }, 0);
      var peak = Math.max.apply(null, values);
      var avg = total / values.length;
      var step = plotW / values.length;
      var color = data.color || '#3f7c6a';
      var chartId = 'chart' + idx;

      // 统计摘要
      if (card) {
        var setTxt = function (sel, val) { var el = card.querySelector(sel); if (el) el.textContent = fmtValue(val, data.unit); };
        setTxt('.chart-total', total); setTxt('.chart-peak', peak); setTxt('.chart-avg', Math.round(avg * 10) / 10);
      }

      function points() {
        return values.map(function (v, i) {
          return { x: pad.l + i * step + step / 2, y: pad.t + plotH - (v / max) * plotH, v: v, i: i };
        });
      }
      function gridSvg() {
        var lines = [0, 0.25, 0.5, 0.75, 1].map(function (f) {
          var y = pad.t + plotH - f * plotH;
          return '<line x1="' + pad.l + '" y1="' + y.toFixed(1) + '" x2="' + (w - pad.r) + '" y2="' + y.toFixed(1) +
            '" stroke="#e9eeea" stroke-width="1" stroke-dasharray="' + (f === 0 ? '0' : '3 3') + '"/>' +
            '<text x="' + (pad.l - 7) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" font-size="10" fill="#8a9690">' + Math.round(max * f) + '</text>';
        }).join('');
        var labels = '';
        var every = Math.max(1, Math.ceil(values.length / 8));
        values.forEach(function (v, i) {
          if (i % every === 0) labels += '<text x="' + (pad.l + i * step + step / 2).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle" font-size="10" fill="#8a9690">' + (data.labels[i] || '') + '</text>';
        });
        return lines + labels;
      }
      function render(type) {
        var grid = gridSvg();
        var pts = points();
        var body;
        if (type === 'line') {
          var line = pts.map(function (p, i) { return (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1); }).join(' ');
          var area = line + ' L' + pts[pts.length - 1].x.toFixed(1) + ' ' + (pad.t + plotH) + ' L' + pts[0].x.toFixed(1) + ' ' + (pad.t + plotH) + ' Z';
          body = '<defs><linearGradient id="' + chartId + '-grad" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="' + color + '" stop-opacity="0.28"/><stop offset="100%" stop-color="' + color + '" stop-opacity="0.02"/></linearGradient></defs>' +
            '<path d="' + area + '" fill="url(#' + chartId + '-grad)"/>' +
            '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>' +
            pts.map(function (p) { return '<circle class="chart-dot" data-i="' + p.i + '" cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="3.5" fill="#fff" stroke="' + color + '" stroke-width="2"/>'; }).join('');
        } else {
          var bw = Math.max(2, step * 0.62);
          body = '<defs><linearGradient id="' + chartId + '-grad" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="' + color + '" stop-opacity="0.95"/><stop offset="100%" stop-color="' + color + '" stop-opacity="0.55"/></linearGradient></defs>' +
            pts.map(function (p) {
              var bh = Math.max(1, pad.t + plotH - p.y);
              return '<rect class="chart-bar" data-i="' + p.i + '" x="' + (p.x - bw / 2).toFixed(1) + '" y="' + p.y.toFixed(1) +
                '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="url(#' + chartId + '-grad)"/>';
            }).join('');
        }
        holder.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' + grid + body + '</svg>';
        bindHover(holder, tooltip, pts, data, type);
      }
      holder._renderChart = render;
      render('bar');

      // 切换按钮（只绑定一次）
      if (card && !card._switchBound) {
        card._switchBound = true;
        card.querySelectorAll('.chart-type').forEach(function (btn) {
          btn.addEventListener('click', function () {
            card.querySelectorAll('.chart-type').forEach(function (b) { b.classList.remove('active'); });
            btn.classList.add('active');
            if (holder._renderChart) holder._renderChart(btn.dataset.type);
          });
        });
      }
    });
  }
  function bindHover(holder, tooltip, pts, data, type) {
    var svg = holder.querySelector('svg');
    if (!svg) return;
    function show(e, p) {
      if (!tooltip) return;
      var pct = totalPct(p.v);
      tooltip.innerHTML = '<strong>' + fmtValue(p.v, data.unit) + '</strong><span>' + (data.labels[p.i] || '') + ' · ' + pct + '%</span>';
      tooltip.classList.add('visible');
      var rect = holder.getBoundingClientRect();
      var x = e.clientX !== undefined ? e.clientX - rect.left : p.x;
      var y = e.clientY !== undefined ? e.clientY - rect.top : p.y;
      tooltip.style.left = Math.max(4, Math.min(rect.width - 120, x + 12)) + 'px';
      tooltip.style.top = Math.max(4, y - 46) + 'px';
    }
    function totalPct(v) {
      var sum = pts.reduce(function (a, b) { return a + b.v; }, 0);
      return sum ? (v / sum * 100).toFixed(1) : '0.0';
    }
    function hide() { if (tooltip) tooltip.classList.remove('visible'); }
    svg.addEventListener('mousemove', function (e) {
      var rect = svg.getBoundingClientRect();
      var x = (e.clientX - rect.left) / rect.width * (holder.clientWidth || 600);
      var best = null, dist = Infinity;
      pts.forEach(function (p) { var d = Math.abs(p.x - x); if (d < dist) { dist = d; best = p; } });
      if (best && dist < 40) {
        svg.querySelectorAll('.chart-bar,.chart-dot').forEach(function (el) { el.classList.toggle('hover', Number(el.dataset.i) === best.i); });
        show(e, best);
      } else hide();
    });
    svg.addEventListener('mouseleave', function () {
      svg.querySelectorAll('.chart-bar,.chart-dot').forEach(function (el) { el.classList.remove('hover'); });
      hide();
    });
  }
  drawCharts();
  var resizeTimer;
  window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawCharts, 150); });

  // ── Visit-hour chart: custom hover tooltip ──
  (function initHourChartTooltip() {
    var chart = document.getElementById('hourChart');
    var tip = document.getElementById('hourTooltip');
    if (!chart || !tip) return;
    var panel = chart.closest('.admin-panel');
    if (panel) panel.style.position = 'relative';
    chart.querySelectorAll('.hour-bar-wrap').forEach(function (wrap) {
      wrap.addEventListener('mouseenter', function (e) {
        tip.innerHTML = '<strong>' + wrap.dataset.visits + ' visits</strong><span>' + wrap.dataset.hour + '</span>';
        tip.classList.add('visible');
        var chartRect = chart.getBoundingClientRect(), wrapRect = wrap.getBoundingClientRect();
        var panelRect = (panel || chart).getBoundingClientRect();
        tip.style.left = Math.max(4, (wrapRect.left + wrapRect.width / 2 - panelRect.left) - 55) + 'px';
        tip.style.top = Math.max(4, (wrapRect.top - panelRect.top) - 48) + 'px';
      });
      wrap.addEventListener('mouseleave', function () { tip.classList.remove('visible'); });
    });
  })();

  // ── Sortable analytics tables: click a header to sort its column ──
  document.querySelectorAll('.interactive-table').forEach(function (table) {
    var headers = table.querySelectorAll('thead th');
    var dir = {};
    headers.forEach(function (th, col) {
      th.style.cursor = 'pointer';
      th.title = 'Click to sort';
      th.addEventListener('click', function () {
        var body = table.querySelector('tbody');
        var rows = Array.prototype.slice.call(body.querySelectorAll('tr'));
        dir[col] = !dir[col];
        var num = function (s) { var n = parseFloat(String(s).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? null : n; };
        rows.sort(function (a, b) {
          var av = a.cells[col] ? a.cells[col].textContent.trim() : '';
          var bv = b.cells[col] ? b.cells[col].textContent.trim() : '';
          var an = num(av), bn = num(bv);
          var cmp = (an !== null && bn !== null) ? an - bn : av.localeCompare(bv);
          return dir[col] ? -cmp : cmp;
        });
        rows.forEach(function (r) { body.appendChild(r); });
        headers.forEach(function (h) { h.classList.remove('sorted'); });
        th.classList.add('sorted');
      });
    });
  });

  var backupBtn = document.getElementById('backupButton');
  if (backupBtn) backupBtn.addEventListener('click', function () {
    var result = document.getElementById('backupResult');
    backupBtn.disabled = true; backupBtn.textContent = 'Backing up...';
    fetch('/admin/backup', { method: 'POST', credentials: 'same-origin' })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (r) {
        result.innerHTML = '<div class="flash ' + (r.ok ? 'flash-success' : 'flash-error') + '">' + (r.data.message || r.data.error) + '</div>';
        if (r.ok) setTimeout(function () { location.reload(); }, 1200);
      })
      .catch(function (e) { result.innerHTML = '<div class="flash flash-error">' + e.message + '</div>'; })
      .finally(function () { backupBtn.disabled = false; backupBtn.textContent = 'Create backup now'; });
  });

  document.querySelectorAll('.translate-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var form = btn.closest('form');
      var from = btn.dataset.from, to = btn.dataset.to;
      var bases = (btn.dataset.fields || 'name,desc').split(',');
      var fields = bases.map(function (base) { return [base + '_' + from, base + '_' + to]; });
      var find = function (name) {
        return form ? form.querySelector('[name="' + name + '"]') : document.getElementById(name);
      };
      var pending = fields.filter(function (pair) {
        var src = find(pair[0]), dst = find(pair[1]);
        return src && dst && src.value.trim() && !dst.value.trim();
      });
      if (!pending.length) return;
      btn.disabled = true; btn.textContent = 'Translating...';
      Promise.all(pending.map(function (pair) {
        var body = new FormData();
        body.append('text', find(pair[0]).value);
        body.append('from', from); body.append('to', to);
        return fetch('/admin/api/translate', { method: 'POST', body: body, credentials: 'same-origin' })
          .then(function (r) { return r.json(); })
          .then(function (d) { find(pair[1]).value = d.text || ''; });
      })).finally(function () { btn.disabled = false; btn.textContent = from === 'zh' ? 'Translate Chinese → English' : 'Translate English → Chinese'; });
    });
  });

  var productForm = document.querySelector('form[action="/admin/product"]') || document.querySelector('form[action^="/admin/product/"]');
  if (productForm) {
    var fileInput = document.getElementById('productImages');
    var preview = document.getElementById('newImagePreview');
    var MAX_IMAGES = 6, MAX_SIZE = 20 * 1024 * 1024;
    var ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml'];
    if (fileInput && preview) fileInput.addEventListener('change', function () {
      preview.innerHTML = '';
      var files = Array.from(fileInput.files);
      var existing = productForm.querySelector('[name="existing_images"]');
      var existingCount = existing && existing.value ? existing.value.split(',').filter(Boolean).length : 0;
      var errors = [];
      if (files.length + existingCount > MAX_IMAGES) {
        errors.push('图片过多：最多 ' + MAX_IMAGES + ' 张（当前已有 ' + existingCount + ' 张，本次选了 ' + files.length + ' 张）。请删除多余图片。');
      }
      files.forEach(function (file) {
        if (file.size > MAX_SIZE) { errors.push('图片过大：' + file.name + ' 超过 20MB，请压缩后再上传。'); return; }
        if (ACCEPTED.indexOf(file.type) === -1) { errors.push('格式不支持：' + file.name + '，仅支持 JPG/PNG/WEBP/GIF/SVG。'); return; }
        var img = document.createElement('img');
        img.src = URL.createObjectURL(file);
        img.alt = file.name;
        preview.appendChild(img);
      });
      if (errors.length) { alert(errors.join('\n')); fileInput.value = ''; preview.innerHTML = ''; }
    });
    productForm.addEventListener('submit', function (e) {
      var en = document.getElementById('name_en'), zh = document.getElementById('name_zh');
      if (en && zh && !en.value.trim() && !zh.value.trim()) {
        e.preventDefault(); alert('Please enter a product name in English or Chinese.');
      }
    });
  }

  // Customer passwords are never displayed; only one-way hashes are stored.

  var adminDict = {
    'Dashboard':'仪表盘','Commerce':'交易','Customers':'客户','Content & data':'内容与数据','Products & stock':'商品与库存','Orders':'订单','Returns':'退货','Reviews':'评价','Admin accounts':'后台账号','Announcements':'网站通告','Analytics':'数据统计','Logs':'日志','System & backup':'系统与备份','Settings':'设置','View store ↗':'查看商城 ↗','Sign out':'退出登录','Control center sign in':'后台登录','Username':'用户名','Password':'密码','Sign in':'登录','Back to store':'返回商城','Products':'商品','Categories':'分类','+ New product':'+ 新建商品','New product':'新建商品','Product':'商品','SKU':'货号','Category':'分类','Price':'价格','Stock':'库存','Status':'状态','Flash':'秒杀','Actions':'操作','Live':'上架','Hidden':'下架','ON':'开启','OFF':'关闭','Unlist':'下架','List':'上架','Edit':'编辑','Del':'删除','Low stock':'库存偏低','Add category':'添加分类','Slug':'URL 标识','English':'英文','Order':'排序','Active':'启用','Save':'保存','Name (English)':'名称（英文）','Name (中文)':'名称（中文）','Description (English)':'描述（英文）','Description (中文)':'描述（中文）','Compare-at price (EUR)':'划线价（欧元）','Price (EUR)':'价格（欧元）','Visibility':'可见性','Weight (g)':'重量（克）','Enable flash sale (shows on homepage)':'开启秒杀（首页展示）','Flash price (EUR)':'秒杀价（欧元）','Start':'开始时间','End':'结束时间','Images (up to 6, JPG/PNG/WEBP/SVG, 5 MB each)':'图片（最多 6 张，JPG/PNG/WEBP/SVG，每张 5MB）','Create product':'创建商品','Save changes':'保存修改','← Products':'← 商品','auto-generated if empty':'留空自动生成','Orders & returns':'订单与退货','Name':'姓名','Phone':'电话','Reveal':'查看','Save status':'保存状态','Danger zone':'危险操作','Delete customer':'删除客户','Account details':'账号详情','Password':'密码','Last login':'最近登录','Active':'启用','Disabled':'禁用','Display name':'显示名称','Role':'角色','Change password':'修改密码','Add admin account':'添加后台账号','Create account':'创建账号','Enabled':'已启用','Homepage announcements':'首页通告','When no announcement is active, visitors see the welcome message instead.':'没有启用中的通告时，访客将看到欢迎标语。','Title (EN)':'标题（英文）','Title (中文)':'标题（中文）','Body (EN)':'内容（英文）','Body (中文)':'内容（中文）','Publish':'发布','Add announcement':'添加通告','Product reviews':'商品评价','Total':'合计','Rating':'评分','Title':'标题','Review':'评价','Hide':'隐藏','Show':'显示','System & activity logs':'系统与活动日志','Latest 300 entries':'最近 300 条','All levels':'全部级别','All categories':'全部分类','Filter':'筛选','Reset':'重置','Level':'级别','Category':'分类','Message':'消息','Actor':'操作者','details':'详情','Analytics':'数据统计','Daily (30)':'按日（30 天）','Monthly (12)':'按月（12 个月）','Yearly (5)':'按年（5 年）','Visible widgets':'显示模块','Visits':'访问量','Revenue':'销售额','Order categories':'下单商品分类','Top products':'热销商品','Save preferences':'保存偏好','Orders by category':'分类下单量','Units sold':'销量','No data yet.':'暂无数据','Store settings':'商城设置','Changes apply immediately':'修改后立即生效','General':'常规','Store name (EN)':'商城名称（英文）','商店名称 (中文)':'商城名称（中文）','Tagline (EN)':'标语（英文）','标语 (中文)':'标语（中文）','Public base URL':'网站公开地址','Currency':'货币','Support email (EN)':'客服邮箱（英文）','支持邮箱 (中文)':'客服邮箱（中文）','Flat shipping (cents)':'固定运费（分）','Free shipping over (cents)':'免运费门槛（分）','Account retention':'账号保留期限','Delete inactive customer accounts after':'非活跃账号在以下时间后删除','6 months':'6 个月','1 year (default)':'1 年（默认）','2 years':'2 年','3 years':'3 年','This value is shown on the login page and in each customer\'s profile. Cleanup runs once per day.':'该值会显示在登录页和用户个人主页，每天自动清理一次。','Payments':'支付','Provider':'服务商','Stripe mode':'Stripe 模式','Test':'测试','Live':'生产','Stripe secret key':'Stripe 密钥','Stripe webhook secret':'Stripe Webhook 密钥','PayPal mode':'PayPal 模式','Sandbox':'沙箱','PayPal client ID':'PayPal 客户端 ID','PayPal client secret':'PayPal 客户端密钥','Webhook endpoint:':'Webhook 地址：','If no credentials are set, checkout uses demo mode for testing.':'未配置密钥时使用演示支付模式。','Shipping tracking (Europe)':'物流追踪（欧洲）','Carrier links only':'仅显示快递官网链接','API key':'API 密钥','Without an API key, customers still get a direct tracking link to the selected European carrier and any manual events you add.':'未配置 API 密钥时，用户仍可点击所选欧洲快递公司的官网查询，并看到后台手动添加的物流动态。','Anti-bot':'反爬虫','Enable rate limiting & bot filtering':'启用限流与机器人过滤','Requests per minute per IP':'每个 IP 每分钟请求数','Save all settings':'保存全部设置','Server status & backups':'服务器状态与备份','Live resource usage':'实时资源占用','CPU usage':'CPU 使用率','Memory':'内存','Disk used':'磁盘占用','Load average:':'平均负载：','System memory in use':'系统内存占用','Node.js':'Node.js','Platform':'平台','App uptime':'运行时长','Project size':'项目大小','Action needed:':'需要处理：','CPU, memory and disk are within safe limits. No upgrade needed.':'CPU、内存和磁盘均在安全范围内，无需升级。','One-click backup':'一键备份','Backs up the SQLite database and uploaded images to':'将 SQLite 数据库和上传图片备份到','Available space is checked first; if it is not enough, no backup is created and you will see a clear warning.':'备份前会检查可用空间；空间不足时不会备份，并给出明确提醒。','Create backup now':'立即备份','Existing backups':'已有备份','Folder':'文件夹','Size':'大小','Download DB':'下载数据库','No backups yet.':'暂无备份','Items & totals':'商品与金额','Subtotal':'商品小计','Shipping':'运费','Ship to':'收货地址','Fulfillment':'发货处理','Carrier':'快递公司','Tracking number':'快递单号','Select carrier':'选择快递公司','Update order':'更新订单','Selecting "Shipped" requires a tracking number. The customer can see live updates when a tracking provider is configured.':'选择“已发货”时必须填写快递单号。配置物流 API 后用户可查看实时动态。','Current tracking':'当前物流','Payments & refunds':'支付与退款','Provider':'服务商','Intent':'交易号','Amount':'金额','Mode':'模式','Date':'日期','Reason':'原因','Refund via provider':'通过支付渠道退款','Tracking events':'物流动态','Description':'描述','Location':'地点','Time':'时间','Add event':'添加动态','Related returns':'相关退货','Request details':'申请详情','Resolution':'处理方式','Return carrier':'退货快递','Return tracking':'退货单号','Process return':'处理退货','Admin note / return instructions':'后台备注 / 退货指引','Refund via provider & restore stock':'退款并恢复库存','No paid payment found for this order.':'该订单未找到已支付记录。','Refund history':'退款记录','No refunds recorded.':'暂无退款记录。','Open':'打开','Email':'邮箱','Orders':'订单','Last login':'最近登录','Customers':'客户','registered':'已注册','Open orders':'待处理订单','Need fulfillment':'等待发货','Paid revenue':'已收金额','All-time settled':'累计已结算','Active products':'在售商品','Live on storefront':'商城在售','Registered accounts':'注册账号数','Open returns':'待处理退货','Require review':'需要审核','Recent orders':'最近订单','Latest activity':'最新动态','All logs →':'全部日志 →','All orders →':'全部订单 →','Details →':'详情 →','Server status':'服务器状态','All':'全部','Pending':'待处理','Paid':'已支付','Processing':'处理中','Shipped':'已发货','Completed':'已完成','Cancelled':'已取消','Refunded':'已退款','Approved':'已批准','Rejected':'已拒绝','Received':'已收货','Closed':'已关闭','Refund amount':'退款金额','Return reason':'退货原因','Submit request':'提交申请','Order':'订单','Items':'商品','Total':'合计','Select':'选择','Create':'新建','Delete':'删除','Edit':'编辑','Save':'保存','Name (EN)':'名称（英文）','Name (中文)':'名称（中文）','New category':'新分类'
  };
  Object.assign(adminDict, {
    'Last 24 hours':'最近 24 小时','Last 3 days':'最近 3 天','Last week':'最近一周','Last month':'最近一月','Half year':'半年内','Last year':'最近一年',
    'Site visits':'网站访问量','Product views':'商品访问量','Orders':'下单量','Revenue':'销售额','Order categories':'下单商品分类','Top sold products':'热销商品',
    'Most viewed products':'访问量最高商品','Visible widgets':'显示模块','Selected range':'当前区间','All product pages':'全部商品页','Placed orders':'已提交订单',
    'Paid orders':'已支付订单','Store traffic':'商城流量','Product page visits':'商品页访问','Units sold':'销量','Views':'访问量','Product':'商品','No data yet.':'暂无数据',
    'Save preferences':'保存偏好','Orders by category':'分类下单量','Products & stock':'商品与库存','Support tickets':'问题反馈','Product images':'商品图片',
    'Access denied':'无权访问','Your admin account does not have permission to view this section.':'当前后台账号没有查看此模块的权限。','Back to dashboard':'返回仪表盘',
    'Translate Chinese → English':'中文翻译为英文','Translate English → Chinese':'英文翻译为中文','Translating...':'翻译中...','Preview':'预览','Images':'图片',
    'Images (up to 6, JPG/PNG/WEBP/SVG, 20 MB each)':'图片（最多 6 张，JPG/PNG/WEBP/SVG，每张 20MB）','Image removed':'图片已删除','Remove':'移除','Remove this image from the product?':'确认从商品中移除这张图片？',
    'This product has no images yet. Add them on the edit page.':'该商品暂无图片，请在编辑页添加。','File missing':'文件缺失','← Back to product':'← 返回商品','+ Add product':'+ 新建商品',
    'Products':'商品数','Description (EN)':'描述（英文）','Description (中文)':'描述（中文）','Delete category?':'确认删除分类？','← Products':'← 商品',
    'Open orders':'待处理订单','Need fulfillment':'等待发货','Paid revenue':'已收金额','All-time settled':'累计结算','Active products':'在售商品','Live on storefront':'商城在售',
    'Customers':'客户数','Registered accounts':'注册账号','Open returns':'待处理退货','Require review':'需要审核','Recent orders':'最近订单','Latest activity':'最新动态',
    'Server status':'服务器状态','All logs →':'全部日志 →','All orders →':'全部订单 →','Details →':'详情 →','Open':'打开','Order':'订单','Status':'状态','Total':'合计','Date':'日期',
    'CPU':'CPU','Memory':'内存','Disk':'磁盘','All systems operating normally.':'所有系统运行正常。','Action needed:':'需要处理：',
    'Customer paid':'客户实付','Not paid':'未支付','Paid via':'支付方式','at':'时间','Mode':'模式','Paid':'已支付','Not paid':'未支付',
    'Fulfillment':'发货处理','Carrier':'快递公司','Tracking number':'快递单号','Select carrier':'选择快递公司','Update order':'更新订单',
    'Payments & refunds':'支付与退款','Intent':'交易号','Amount':'金额','Refund amount':'退款金额','Reason':'原因','Refund via provider':'通过支付渠道退款',
    'Tracking events':'物流动态','Description':'描述','Location':'地点','Time':'时间','Add event':'添加动态','Related returns':'相关退货',
    'Registered':'注册时间','Signup IP':'注册 IP','Signup country / region':'注册国家/地区','Signup device':'注册设备','Last IP':'最近 IP','Last country / region':'最近国家/地区','Last device':'最近设备',
    'Signup IP':'注册 IP','Country / region':'国家/地区','Device':'设备','Device info':'设备信息','Edit customer':'编辑客户','Delete customer':'删除客户',
    'Support tickets':'问题反馈','submissions':'条提交','Status':'状态','Message':'留言','Image':'图片','View attachment ↗':'查看附件 ↗','Internal note':'内部备注','No support tickets yet.':'暂无问题反馈','Open':'待处理','Closed':'已关闭',
    'Clear logs':'清理日志','Older than':'早于','Info only':'仅普通信息','All logs':'全部日志','Days':'天数','Delete log entries? This cannot be undone.':'确认删除日志？此操作不可撤销。','log entries removed':'条日志已删除',
    'Permissions':'权限','Save permissions':'保存权限','Products & stock':'商品与库存','Orders & shipping':'订单与发货','Returns':'退货','Customers':'客户','Announcements & reviews':'通告与评价','Analytics':'数据统计','Logs':'日志','System & backup':'系统与备份','Settings':'设置',
    'Only a superadmin can edit superadmin permissions':'只有超级管理员可以修改超级管理员权限','Permissions saved':'权限已保存','Superadmin':'超级管理员','Admin':'管理员','Set password':'设置密码','Username exists':'用户名已存在',
    'SMTP host':'SMTP 主机','SMTP port':'SMTP 端口','Use TLS on port 465':'在 465 端口使用 TLS','Username':'用户名','Password':'密码','From address':'发件地址',
    'Used when a logged-in customer submits the “Report a problem” form. If SMTP is not configured, the message is still stored in Support tickets.':'登录用户提交“提交问题”表单时使用该配置。未配置 SMTP 时，留言仍会保存在问题反馈中。',
    'Translation':'自动翻译','Auto-translate the other language when creating products':'新建商品时自动翻译另一种语言',
    'Uses a public translation service with an offline word fallback. You can always edit the translated text before saving.':'使用公开翻译服务，失败时使用离线词库兜底。保存前仍可修改翻译结果。',
    'Currency':'货币','General':'常规','Support email (SMTP)':'客服邮箱（SMTP）','Anti-bot':'反爬虫','Account retention':'账号保留期限',
    'Server status & backups':'服务器状态与备份','One-click backup':'一键备份','Existing backups':'已有备份','Create backup now':'立即备份','Download DB':'下载数据库',
    'No backups yet.':'暂无备份','Not enough storage to back up.':'备份空间不足。','Delete this backup?':'确认删除该备份？','Live resource usage':'实时资源占用',
    'Please enter a product name in English or Chinese.':'请至少填写英文或中文商品名称。','is larger than 20 MB':'超过 20MB',
    'Back to store':'返回商城','Control center sign in':'后台登录','Invalid username or password':'用户名或密码错误','Sign in':'登录'
  });

  function translateTextNodes() {
    if (lang !== 'zh') return;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        var p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (/SCRIPT|STYLE|PRE|CODE|TEXTAREA/.test(p.tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [], node;
    while ((node = walker.nextNode())) nodes.push(node);
    var keys = Object.keys(adminDict).sort(function (a, b) { return b.length - a.length; });
    nodes.forEach(function (n) {
      keys.forEach(function (k) {
        if (n.nodeValue.indexOf(k) !== -1) n.nodeValue = n.nodeValue.split(k).join(adminDict[k]);
      });
    });
    document.querySelectorAll('[placeholder],[title]').forEach(function (el) {
      ['placeholder', 'title'].forEach(function (attr) {
        var v = el.getAttribute(attr);
        if (v && adminDict[v]) el.setAttribute(attr, adminDict[v]);
      });
    });
    document.querySelectorAll('button, .btn, .btn-tiny').forEach(function (b) {
      if (adminDict[b.textContent.trim()]) b.textContent = adminDict[b.textContent.trim()];
    });
  }
  translateTextNodes();
})();

// ── Page-load progress bar (visible feedback on refresh / navigation) ──
(function () {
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
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a');
    if (a && a.href && a.href.indexOf(window.location.origin) === 0 && !a.target) start();
  });
})();
