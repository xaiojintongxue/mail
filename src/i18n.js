'use strict';
const { getSetting } = require('./db');
const locales = require('./i18n-locales');

// Supported UI languages. English is the fallback for any missing key.
const LANGUAGES = ['en', 'zh', 'nl', 'de', 'fr'];

const dict = {
  en: {
    nav_home: 'Home', nav_shop: 'Shop', nav_cart: 'Cart', nav_account: 'My Account', nav_admin: 'Admin',
    login: 'Sign in', register: 'Create account', logout: 'Sign out', welcome: 'Welcome to our store',
    welcome_sub: 'Discover considered essentials for home, work and travel.', welcome_badge: 'New season collection',
    shop_now: 'Shop now', browse_all: 'Browse all products', announcement: 'Store announcement',
    flash_sale: 'Flash sale', flash_ends: 'Ends in', flash_empty: 'No flash products are active right now.',
    featured: 'Featured products', all_products: 'All products', filter_category: 'Category', search_products: 'Search products',
    sort: 'Sort', sort_new: 'Newest', sort_low: 'Price: low to high', sort_high: 'Price: high to low',
    no_products: 'No products found.', from: 'from', add_to_cart: 'Add to cart', view_details: 'View details',
    out_of_stock: 'Out of stock', in_stock: 'In stock', low_stock: 'Low stock', sku: 'SKU',
    description: 'Description', reviews: 'Reviews', write_review: 'Write a review', no_reviews: 'No reviews yet.',
    delivery_returns: 'Delivery & returns', free_shipping: 'Free shipping over €80',
    cart_title: 'Your cart', cart_empty: 'Your cart is empty.', checkout: 'Checkout', subtotal: 'Subtotal',
    shipping_fee: 'Shipping', total: 'Total', remove: 'Remove', quantity: 'Quantity', continue_shopping: 'Continue shopping',
    email: 'Email address', password: 'Password', confirm_password: 'Confirm password', full_name: 'Full name',
    login_title: 'Sign in to your account', register_title: 'Create your account',
    login_hint_title: 'Account retention notice', login_hint: 'Accounts inactive for {period} are deleted automatically, including order history and personal data.',
    no_account: 'No account yet?', have_account: 'Already have an account?', sign_in_required: 'Please sign in to continue.',
    dashboard: 'Dashboard', profile: 'Profile', orders: 'Orders', returns: 'Returns', my_reviews: 'My reviews', addresses: 'Addresses',
    order_no: 'Order number', order_date: 'Order date', order_status: 'Status', order_total: 'Total', items: 'Items',
    view_order: 'View order', no_orders: 'You have no orders yet.', no_returns: 'You have no return requests.',
    request_return: 'Request return', tracking: 'Tracking', tracking_number: 'Tracking number', carrier: 'Carrier',
    tracking_updates: 'Tracking updates', no_tracking: 'Tracking will appear once your order ships.',
    shipping_address: 'Shipping address', city: 'City', postal_code: 'Postal code', country: 'Country',
    phone: 'Phone', order_notes: 'Order notes', place_order: 'Place order', payment_method: 'Payment method',
    pay_now: 'Pay now', pay_later: 'Pay later', payment_status: 'Payment status', paid: 'Paid', unpaid: 'Unpaid', failed: 'Payment failed',
    payment_failed_retry: 'Your payment was not completed. Please try again.',
    refunded: 'Refunded', pending: 'Pending', processing: 'Processing', shipped: 'Shipped', completed: 'Completed',
    cancelled: 'Cancelled', cancel: 'Cancel order', approved: 'Approved', rejected: 'Rejected', received: 'Received', closed: 'Closed',
    return_reason: 'Reason for return', return_items: 'Items to return', submit_request: 'Submit request',
    return_policy: 'You may request a return within 30 days of delivery. Refunds are issued after the returned goods are inspected.',
    rating: 'Rating', review_title: 'Review title', review_body: 'Your review', submit_review: 'Submit review',
    save: 'Save', saved: 'Saved successfully.', error: 'Something went wrong.', invalid_credentials: 'Incorrect email or password.', account_disabled: 'This account has been disabled. Please contact our support team.',
    too_many_attempts: 'Too many failed attempts. Please wait 15 minutes and try again.',
    forgot_title: 'Reset password', forgot_desc: 'Enter your email and we will send you a reset link.', forgot_sent: 'If that email is registered, a reset link has been sent. Please check your inbox.',
    forgot_link: 'Forgot your password?', reset_title: 'Set a new password', new_password: 'New password', reset_invalid: 'This reset link is invalid or has expired.', reset_done: 'Password updated. Please sign in with your new password.',
    email_exists: 'This email is already registered.', fill_required: 'Please complete all required fields.',
    stock_short: 'Not enough stock available.', order_created: 'Order created. Complete payment to confirm it.',
    payment_success: 'Payment received. Thank you!', payment_cancel: 'Payment was cancelled.',
    payment_confirming: 'Your payment is being confirmed. Please check your order status again in a few minutes.',
    return_created: 'Return request submitted.', return_already_exists: 'A return request for this item already exists.', review_created: 'Thank you for your review.',
    search: 'Search', all: 'All', actions: 'Actions', status: 'Status', date: 'Date', amount: 'Amount',
    back: 'Back', close: 'Close', confirm: 'Confirm', delete: 'Delete', edit: 'Edit', create: 'Create',
    loading: 'Loading...', yes: 'Yes', no: 'No', none: 'None', home: 'Home', page_not_found: 'Page not found',
    footer_about: 'A self-hosted store for customers around the world.', footer_links: 'Quick links', footer_contact: 'Contact',
    right_reserved: 'All rights reserved.', language: 'Language', switch_language: '中文',
    order_summary: 'Order summary', customer_info: 'Customer information', delivery_info: 'Delivery information',
    item: 'Item', price: 'Price', qty: 'Qty', line_total: 'Line total', order_placed: 'Order placed',
    update_profile: 'Update profile', change_password: 'Change password', current_password: 'Current password',
    new_password: 'New password', retention_notice: 'Account data is retained for {period} after your last login.',
    last_login: 'Last login', registered: 'Registered', logout_all: 'Sign out everywhere',
    review_pending_note: 'Your review will be visible after approval.', review_visible: 'Your review is public.',
    filter_all: 'All categories', showing_results: '{count} products', shipping_calc: 'Calculated at checkout',
    secure_checkout: 'Secure checkout powered by Stripe or PayPal', demo_payment: 'Demo payment mode',
    pay_demo: 'Simulate payment (demo)', demo_warning: 'No real payment gateway is configured. Orders can be paid in demo mode for testing.',
    return_status: 'Return status', refund_amount: 'Refund amount', reason: 'Reason', details: 'Details',
    product_added: 'Added to cart', checkout_error: 'Unable to create order. Please try again.',
    min_order: 'Minimum order value', currency_hint: 'Prices are shown in EUR.',
    recent_orders: 'Recent orders', spend_total: 'Total spent', order_count: 'Orders',
    account_deleted_notice: 'Inactive accounts are permanently deleted after the retention period.',
    report_problem: 'Report a problem', report_desc: 'Need help? Send us a message and we will get back to you by email.',
    support_message: 'Your message', support_image: 'Attach an image (optional, max 20 MB)',
    support_send: 'Send message', support_sent: 'Your message was sent to our support team.',
    support_queued: 'Your message was saved. Email delivery is not configured yet.',
    season_holiday: 'Seasonal greetings', our_story_label: 'Our story',
    limited_time: 'Limited time', season_greeting_title: 'A note from our season',
    returns_30: '30-day returns', quality_first: 'Quality first', quality_desc: 'Materials chosen for durability and everyday comfort.',
    easy_returns: 'Easy returns', easy_returns_desc: '30 days to change your mind, with a simple return request.',
    tracked_delivery: 'Tracked delivery', tracked_desc: 'Europe-wide shipping with live parcel tracking.',
    curated_picks: 'Curated picks', you_may_like: 'You may also like', member_access: 'Member access', join_us: 'Join us',
    customer: 'Customer', carrier_site: 'Carrier site ↗', refresh_tracking: 'Refresh tracking', sitemap: 'Sitemap', admin: 'Admin',
    free: 'Free', live_tracking: 'Live tracking', local_updates: 'Local shipping updates',
    tracking_unavailable: 'Tracking provider unavailable; check carrier site', default_country: 'Germany',
    expired: 'Expired (over 30 days)', all_returns_expired: 'This item is older than 30 days and cannot be returned.',
    item_unavailable: 'One or more cart items are no longer available.', stock_short: 'Not enough stock available.',
    sign_in_with_google: 'Sign in with Google', or: 'or', google_login_failed: 'Google sign-in failed. Please try again.',
    review_not_eligible: 'You can only review products from completed orders.', review_already_exists: 'You have already reviewed this product.',
    err_name_required: 'Please enter your full name.', err_name_length: 'Name must be 80 characters or fewer.',
    err_email_invalid: 'Please enter a valid email address.', err_email_exists: 'This email is already registered.',
    err_password_short: 'Password must be at least 8 characters.', err_password_mismatch: 'Passwords do not match.',
    err_password_wrong: 'Current password is incorrect.',
    err_address_required: 'Please enter your shipping address.', err_city_required: 'Please enter your city.',
    err_postal_required: 'Please enter your postal code.', err_country_required: 'Please enter your country.',
    err_phone_invalid: 'Please enter a valid phone number.',
    err_review_fields: 'Please provide a rating, title and review body.',
    err_return_reason: 'Please enter a reason for the return.', err_return_item: 'Please select an item to return.',
    err_support_message: 'Please enter a message.', err_support_email: 'Please enter a valid email address.',
    err_qty_invalid: 'Quantity must be between 1 and 99.',
    err_cart_empty: 'Your cart is empty. Please add items before checking out.',
    err_server: 'Something went wrong on our side. Please try again.',
    payment_unavailable: 'Payment service is temporarily unavailable. Your order has been saved — you can retry payment from the order page later.',
    tracking_unavailable: 'Tracking provider unavailable; check carrier site',
    upgrade_title: 'We will be right back', upgrade_desc: 'Our store is being upgraded for a faster, safer experience. Please try again shortly.',
    upgrade_hint: 'No action is needed from you. The store will return automatically.',
    support_email: 'Your email address',
    trust_payments: 'Secure payments', trust_shipping: 'Tracked shipping', trust_verified: 'Verified store',
    trust_secure: 'SSL secured checkout', trust_footer_note: 'Your payment is protected with industry-standard encryption.',
    pay_method: 'Payment method', pay_alipay: 'Alipay', pay_wechat: 'WeChat Pay', pay_card: 'Card',
    pay_stripe: 'Credit card (Stripe)', pay_paypal: 'PayPal', pay_worldfirst: 'WorldFirst', pay_waffopancake: 'WaffoPancake'
  },
  zh: {
    nav_home: '首页', nav_shop: '全部商品', nav_cart: '购物车', nav_account: '个人中心', nav_admin: '后台管理',
    login: '登录', register: '注册', logout: '退出登录', welcome: '欢迎来到我们的商店',
    welcome_sub: '为居家、工作与出行挑选用心好物。', welcome_badge: '新季精选',
    shop_now: '立即选购', browse_all: '浏览全部商品', announcement: '网站通告',
    flash_sale: '限时秒杀', flash_ends: '距结束', flash_empty: '当前没有上架的秒杀商品。',
    featured: '精选商品', all_products: '全部商品', filter_category: '商品分类', search_products: '搜索商品',
    sort: '排序', sort_new: '最新上架', sort_low: '价格从低到高', sort_high: '价格从高到低',
    no_products: '未找到商品。', from: '起', add_to_cart: '加入购物车', view_details: '查看详情',
    out_of_stock: '缺货', in_stock: '有货', low_stock: '库存偏低', sku: '货号',
    description: '商品描述', reviews: '商品评价', write_review: '写评价', no_reviews: '暂无评价。',
    delivery_returns: '配送与退货', free_shipping: '满 80 欧元免运费',
    cart_title: '购物车', cart_empty: '购物车是空的。', checkout: '去结算', subtotal: '商品小计',
    shipping_fee: '运费', total: '合计', remove: '删除', quantity: '数量', continue_shopping: '继续购物',
    email: '邮箱地址', password: '密码', confirm_password: '确认密码', full_name: '姓名',
    login_title: '登录账号', register_title: '创建账号',
    login_hint_title: '账号保留提示', login_hint: '连续 {period} 未登录的账号将被自动删除，包括订单记录与个人数据。',
    no_account: '还没有账号？', have_account: '已有账号？', sign_in_required: '请先登录。',
    dashboard: '概览', profile: '个人资料', orders: '我的订单', returns: '退货申请', my_reviews: '我的评价', addresses: '收货地址',
    order_no: '订单号', order_date: '下单时间', order_status: '状态', order_total: '订单金额', items: '商品',
    view_order: '查看订单', no_orders: '您还没有订单。', no_returns: '您还没有退货申请。',
    request_return: '申请退货', tracking: '物流追踪', tracking_number: '快递单号', carrier: '快递公司',
    tracking_updates: '物流动态', no_tracking: '商品发货后将显示物流信息。',
    shipping_address: '收货地址', city: '城市', postal_code: '邮编', country: '国家',
    phone: '电话', order_notes: '订单备注', place_order: '提交订单', payment_method: '支付方式',
    pay_now: '立即支付', pay_later: '稍后支付', payment_status: '支付状态', paid: '已支付', unpaid: '未支付', failed: '支付失败',
    payment_failed_retry: '支付未完成，请重新支付。',
    refunded: '已退款', pending: '待处理', processing: '处理中', shipped: '已发货', completed: '已完成',
    cancelled: '已取消', cancel: '取消订单', approved: '已批准', rejected: '已拒绝', received: '已收货', closed: '已关闭',
    return_reason: '退货原因', return_items: '退货商品', submit_request: '提交申请',
    return_policy: '您可以在收货后 30 天内申请退货。商品验收后我们将退还相应款项。',
    rating: '评分', review_title: '评价标题', review_body: '评价内容', submit_review: '提交评价',
    save: '保存', saved: '保存成功。', error: '操作失败，请重试。', invalid_credentials: '邮箱或密码不正确。', account_disabled: '该账户已被禁止登录，请联系客服。',
    too_many_attempts: '尝试次数过多，请 15 分钟后再试。',
    forgot_title: '重置密码', forgot_desc: '输入您的邮箱，我们将发送重置链接。', forgot_sent: '如果该邮箱已注册，重置链接已发送，请查收邮件。',
    forgot_link: '忘记密码？', reset_title: '设置新密码', new_password: '新密码', reset_invalid: '重置链接无效或已过期。', reset_done: '密码已更新，请使用新密码登录。',
    email_exists: '该邮箱已注册。', fill_required: '请填写所有必填项。',
    stock_short: '库存不足。', order_created: '订单已创建，请完成支付以确认订单。',
    payment_success: '支付成功，谢谢您的购买！', payment_cancel: '支付已取消。',
    payment_confirming: '支付结果确认中，请稍后在订单页查看最新状态。',
    return_created: '退货申请已提交。', return_already_exists: '该商品已有进行中的退货申请，请勿重复提交。', review_created: '感谢您的评价。',
    search: '搜索', all: '全部', actions: '操作', status: '状态', date: '日期', amount: '金额',
    back: '返回', close: '关闭', confirm: '确认', delete: '删除', edit: '编辑', create: '新建',
    loading: '加载中...', yes: '是', no: '否', none: '无', home: '首页', page_not_found: '页面不存在',
    footer_about: '面向全球顾客的独立站商城。', footer_links: '快捷链接', footer_contact: '联系我们',
    right_reserved: '版权所有。', language: '语言', switch_language: 'English',
    order_summary: '订单摘要', customer_info: '客户信息', delivery_info: '配送信息',
    item: '商品', price: '单价', qty: '数量', line_total: '小计', order_placed: '下单时间',
    update_profile: '更新资料', change_password: '修改密码', current_password: '当前密码',
    new_password: '新密码', retention_notice: '账号数据在您最后一次登录后将保留 {period}。',
    last_login: '最近登录', registered: '注册时间', logout_all: '退出所有设备',
    review_pending_note: '您的评价将在审核后显示。', review_visible: '您的评价已公开。',
    filter_all: '全部分类', showing_results: '共 {count} 件商品', shipping_calc: '结算时计算',
    secure_checkout: '由 Stripe 或 PayPal 提供安全支付', demo_payment: '演示支付模式',
    pay_demo: '模拟支付（演示）', demo_warning: '尚未配置真实支付网关。可使用演示模式测试下单流程。',
    return_status: '退货状态', refund_amount: '退款金额', reason: '原因', details: '详情',
    product_added: '已加入购物车', checkout_error: '订单创建失败，请重试。',
    min_order: '最低起订金额', currency_hint: '商品价格以欧元显示。',
    recent_orders: '最近订单', spend_total: '累计消费', order_count: '订单数',
    account_deleted_notice: '超过保留期的非活跃账号将被永久删除。',
    report_problem: '提交问题', report_desc: '需要帮助？给我们留言，我们会通过邮件回复您。',
    support_message: '您的问题', support_image: '附加图片（可选，最大 20 MB）',
    support_send: '发送消息', support_sent: '您的消息已发送至客服邮箱。',
    support_queued: '您的消息已保存，客服邮箱尚未配置完成。',
    season_holiday: '节日祝福', our_story_label: '我们的故事',
    limited_time: '限时优惠', season_greeting_title: '来自这个季节的问候',
    returns_30: '30 天退货', quality_first: '品质优先', quality_desc: '精选耐用且日常舒适的材料。',
    easy_returns: '轻松退货', easy_returns_desc: '30 天内可改变主意，提交退货申请即可。',
    tracked_delivery: '全程追踪', tracked_desc: '覆盖欧洲的配送服务，支持实时包裹查询。',
    curated_picks: '精选好物', you_may_like: '您可能也喜欢', member_access: '会员入口', join_us: '加入我们',
    customer: '顾客', carrier_site: '快递官网 ↗', refresh_tracking: '刷新物流', sitemap: '网站地图', admin: '后台',
    free: '免费', live_tracking: '实时物流', local_updates: '本地物流动态',
    tracking_unavailable: '物流接口暂不可用，请前往快递官网查询', default_country: '德国',
    expired: '已超时（超过 30 天）', all_returns_expired: '该商品已超过 30 天，无法申请退货。',
    item_unavailable: '购物车中有商品已下架或不存在。', stock_short: '库存不足，无法下单。',
    sign_in_with_google: '使用 Google 账号登录', or: '或', google_login_failed: 'Google 登录失败，请重试。',
    review_not_eligible: '只有已完成的订单才能评价。', review_already_exists: '您已经评价过该商品。',
    err_name_required: '请输入您的姓名。', err_name_length: '姓名不能超过 80 个字符。',
    err_email_invalid: '请输入有效的邮箱地址。', err_email_exists: '该邮箱已被注册。',
    err_password_short: '密码至少需要 8 位。', err_password_mismatch: '两次输入的密码不一致。',
    err_password_wrong: '当前密码不正确。',
    err_address_required: '请输入收货地址。', err_city_required: '请输入城市。',
    err_postal_required: '请输入邮编。', err_country_required: '请输入国家/地区。',
    err_phone_invalid: '请输入有效的电话号码。',
    err_review_fields: '请填写评分、标题和评价内容。',
    err_return_reason: '请填写退货原因。', err_return_item: '请选择要退货的商品。',
    err_support_message: '请输入您的问题。', err_support_email: '请输入有效的邮箱地址。',
    err_qty_invalid: '数量需在 1 到 99 之间。',
    err_cart_empty: '购物车是空的，请先添加商品。',
    err_server: '系统出现异常，请稍后重试。',
    payment_unavailable: '支付服务暂时不可用，您的订单已保存，可稍后在订单页重新支付。',
    upgrade_title: '商城升级中，马上回来', upgrade_desc: '我们正在升级商城，为您带来更快、更安全的体验。请稍后重试。',
    upgrade_hint: '您无需进行任何操作，商城会自动恢复。',
    support_email: '您的邮箱地址',
    trust_payments: '安全支付', trust_shipping: '全程追踪配送', trust_verified: '认证商家',
    trust_secure: 'SSL 加密结算', trust_footer_note: '您的支付受行业标准加密保护。',
    pay_method: '支付方式', pay_alipay: '支付宝', pay_wechat: '微信支付', pay_card: '银行卡',
    pay_stripe: '银行卡 (Stripe)', pay_paypal: 'PayPal', pay_worldfirst: '万里汇', pay_waffopancake: 'WaffoPancake'
  }
};
// Merge the additional locales (nl/de/fr) into the dictionary.
Object.assign(dict, locales);

function getLang(req) {
  const queryLang = req?.query?.lang;
  const cookieLang = req?.cookies?.lang;
  let lang = queryLang || cookieLang || 'en';
  if (!LANGUAGES.includes(lang)) lang = 'en';
  return lang;
}
function t(req, key, vars = {}) {
  const lang = getLang(req);
  let s = (dict[lang] && dict[lang][key]) || dict.en[key] || key;
  for (const [k, v] of Object.entries(vars)) s = String(s).replaceAll('{' + k + '}', String(v));
  return s;
}
const PERIOD_LABELS = {
  '6m': { en: '6 months', zh: '6 个月', nl: '6 maanden', de: '6 Monate', fr: '6 mois' },
  '1y': { en: '1 year', zh: '1 年', nl: '1 jaar', de: '1 Jahr', fr: '1 an' },
  '2y': { en: '2 years', zh: '2 年', nl: '2 jaar', de: '2 Jahre', fr: '2 ans' },
  '3y': { en: '3 years', zh: '3 年', nl: '3 jaar', de: '3 Jahre', fr: '3 ans' },
  'never': { en: 'forever', zh: '永久', nl: 'voor altijd', de: 'dauerhaft', fr: 'pour toujours' }
};
function periodLabel(period, lang) {
  const entry = PERIOD_LABELS[period] || PERIOD_LABELS['1y'];
  return entry[lang] || entry.en;
}
function currencyLocale(currency) {
  return ({ CNY: 'zh-CN', JPY: 'ja-JP', USD: 'en-US', GBP: 'en-GB', CHF: 'de-CH', SEK: 'sv-SE',
    NOK: 'nb-NO', DKK: 'da-DK', PLN: 'pl-PL', CAD: 'en-CA', AUD: 'en-AU', HKD: 'zh-HK', SGD: 'en-SG' })[currency] || 'en-IE';
}
function money(cents, currency) {
  return new Intl.NumberFormat(currencyLocale(currency), { style: 'currency', currency: currency || 'EUR' }).format((cents || 0) / 100);
}
function langLocale() { return 'en-IE'; }

// Site name / tagline per language, falling back to the English setting.
function localizedSetting(key, lang) {
  return getSetting(`${key}_${lang}`) || getSetting(`${key}_en`) || '';
}
module.exports = {
  dict, LANGUAGES, getLang, t, periodLabel, money, langLocale,
  localizedSetting,
  siteName: (lang) => localizedSetting('site_name', lang),
  tagline: (lang) => localizedSetting('site_tagline', lang)
};
