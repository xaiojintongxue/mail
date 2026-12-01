# Northstar Commerce

可直接运行的独立站商城系统：前台英中双语、后台管理、订单/退货/支付/物流/库存/统计/备份/日志一体化。数据、图片均存储在本地服务器。

## 快速启动

要求 Node.js **22.5+**（使用内置 SQLite，无需安装数据库服务）。

```bash
cd F:/2026-11-30-21-20-02
npm install
npm start
```

打开 http://localhost:3000

后台：http://localhost:3000/admin/login  
首次启动会随机生成管理员密码并写入 `data/admin-initial-password.txt`（用户名 `admin`）。
也可运行 `npm run setup` 查看。登录后请在 **Admin accounts** 中立即修改。

生产环境建议设置环境变量（参考 `.env.example`）：

```bash
PORT=3000
HOST=0.0.0.0
NODE_ENV=production
SITE_BASE_URL=https://your-domain.com
```

正式部署时用 Nginx/Caddy 做 HTTPS 反向代理到 3000 端口即可。

## 数据与文件位置

- 数据库：`data/shop.db`（SQLite，WAL 模式）
- 上传图片：`public/uploads/`
- 备份：`data/backups/<时间戳>/`（数据库 + 上传图片）
- 运行日志：数据库 `logs` 表，后台 **Logs** 页面可过滤查看

## 功能清单

### 前台
- 首页通告区：后台发布/定时/停用；无通告时自动显示欢迎标语
- 秒杀模块：后台开启秒杀商品后首页展示活动与倒计时；未开启时展示默认商品
- 商品浏览、分类、搜索、排序、详情、评价打分（内置 50 个真实图片商品案例）
- 浏览无需登录；购买、个人中心需要邮箱密码登录
- 购物车、结算、收货地址、订单、支付状态、退货申请流程
- 物流追踪：快递公司、单号、时间线；配置 API 后可显示实时轨迹
- 个人中心：资料、密码、订单、购买时间与商品、退货、评价、账号保留提示
- 无秒杀活动时按日期显示欧洲节日祝贺，非节日显示品牌故事，不显示“限时秒杀”标题
- 系统错误或维护模式（`MAINTENANCE=1`）时显示友好的升级页面，不直接暴露错误详情
- 登录用户可从页脚“提交问题”发送留言并附图片（最大 20 MB）
- 响应式布局，适配手机/平板/电脑；默认英文，一键切换中文（Cookie 记住选择）

### 后台
- 商品：新建/编辑/上下架/库存快速修改/秒杀设置/图片上传
- 分类、通告、评价（删除/隐藏）管理
- 订单：状态流转、发货填写快递单号与公司、物流事件、异常状态可修改
- 退货：RMA 申请、审核、收货、退款、库存回补；异常状态可修改
- 支付：Stripe / PayPal 配置与退款记录；未配置密钥时为演示支付模式
- 用户：用户列表/详情、状态、删除、可逆加密密码查看（写入审计日志）
- 后台账号：新增、启停、改密、删除
- 统计：网站访问量、每个商品访问量、下单量、销售额、下单分类、热销商品；支持最近 24 小时 / 3 天 / 一周 / 一月 / 半年 / 一年；可勾选显示模块
- 商品：20 MB 图片上传、仅填一种语言时自动翻译另一种语言（可编辑）、商品预览、独立图片管理页、完整分类字段（中英文名称/描述/排序/启用）
- 后台账号：按模块勾选权限（商品、订单、退货、客户、内容、统计、日志、系统、设置）
- 日志：按级别/分类过滤，支持清理旧日志/普通日志/全部日志释放空间
- 客户账号：显示注册时间、注册 IP、国家/地区、设备信息及最近登录信息
- 系统：CPU/内存/磁盘实时状态，阈值告警并显示具体处理位置
- 备份：一键备份数据库与图片；先检查空间，不足时明确提示且不执行备份
- 日志：用户操作、购买、登录、支付、退款、错误与警告集中查看

## 支付接入

后台 **Settings → Payments**：

- Stripe：填写 Secret Key 与 Webhook Secret。Webhook 地址 `/webhooks/stripe`，需订阅
  `checkout.session.completed`、`payment_intent.succeeded`、`charge.refunded`。
  支付成功才扣减库存；取消未支付订单不会扣减库存。
- PayPal：填写 Client ID / Secret，支持 Sandbox 与 Live，回调地址由系统自动生成。
- 未填写密钥时结算页使用演示支付，方便测试下单流程（订单会标记为已支付，不会扣款）。

所有支付与退款写入 `payments` / `refunds` 表，后台订单详情可查看交易号、金额、状态和退款记录。

## 欧洲物流查询

后台 **Settings → Shipping tracking (Europe)**：

- 选择 AfterShip 或 17TRACK 并填入 API Key，即可在用户订单页显示实时物流节点。
- 未配置 Key 时，仍可选择 DHL、UPS、FedEx、GLS、DPD、Royal Mail、PostNL、Deutsche Post、
  Chronopost、Poste Italiane、Swiss Post、4PX、YunExpress 等欧洲常用承运商，并跳转到官网查询；
  后台也可手动添加物流动态。

## SEO 与反爬

- 服务端渲染、语义化页面、meta description、canonical、hreflang、Open Graph、JSON-LD
- `sitemap.xml` 动态生成商品与分类链接；`robots.txt` 屏蔽后台/购物车/结算等页面
- 反爬：IP 每分钟请求限制、可疑 UA 拦截、表单蜜罐、后台 noindex
- 静态资源缓存 + 页面 no-cache；无外部字体/CDN 依赖，首屏加载快

## 多货币与自动翻译

- 后台 **Settings → General → Currency** 支持 EUR/USD/GBP/CNY/JPY/CAD/AUD/CHF/SEK/NOK/DKK/PLN/HKD/SGD。价格只切换展示符号/格式，不做汇率换算。
- 新建商品时只填写中文或英文，点击翻译按钮或保存时会自动补齐另一种语言；结果可在保存前修改。翻译使用公开服务，失败时回退到本地词库。

## 客服邮件与问题反馈

后台 **Settings → Support email (SMTP)** 填写 SMTP 主机、端口、账号、密码与发件地址。
登录用户点击页脚“提交问题”后可填写留言并上传图片，系统发送到 `admin_email_en/zh` 配置的客服邮箱，同时在 **Support tickets** 留档。
未配置 SMTP 时留言仍会保存，后台可查看和标记处理状态。

## 账号保留策略

后台 **Settings → Account retention** 可选 6 个月 / 1 年（默认）/ 2 年 / 3 年。
登录页与用户个人页均显示对应提示；每天自动清理超过期限未登录的账号及其会话。

## 安全提示

- 为满足“后台可查看用户密码”的需求，密码同时保存哈希与 AES-GCM 可逆密文；查看行为会写入审计日志。
  生产环境请限制后台账号数量并妥善保管 `data/shop.db` 中的加密密钥。
- 用户会话使用 HMAC 签名 Cookie，后台会话 12 小时过期，用户会话 30 天过期。
- 表单提交带同源 Origin 校验与蜜罐字段。
- 正式上线务必启用 HTTPS，并定期在做完备份后检查 `data/backups/`。
