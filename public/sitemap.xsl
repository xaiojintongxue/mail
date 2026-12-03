<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="1.0"
  xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
  xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:xhtml="http://www.w3.org/1999/xhtml"
  xmlns="http://www.w3.org/1999/xhtml">
  <xsl:output method="html" encoding="UTF-8" indent="yes" doctype-system="about:legacy-compat"/>

  <xsl:template match="/">
    <html>
      <head>
        <meta charset="UTF-8"/>
        <meta name="viewport" content="width=device-width, initial-scale=1"/>
        <title>Sitemap — Northstar Supply</title>
        <style>
          :root { --bg:#f6f7f5; --ink:#1f2a25; --soft:#6b7670; --accent:#2f6b5a; --line:#e3e8e4; }
          * { box-sizing: border-box; }
          body { margin:0; background:var(--bg); color:var(--ink); font-family:system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif; padding:40px 20px; }
          .wrap { max-width:880px; margin:0 auto; }
          header { background:var(--accent); color:#fff; border-radius:14px; padding:28px 32px; margin-bottom:24px; }
          header h1 { margin:0 0 6px; font-size:1.6rem; }
          header p { margin:0; opacity:.85; font-size:.9rem; }
          .meta { color:var(--soft); font-size:.85rem; margin-bottom:16px; }
          table { width:100%; border-collapse:collapse; background:#fff; border:1px solid var(--line); border-radius:12px; overflow:hidden; box-shadow:0 6px 20px rgba(31,42,37,.05); }
          th, td { text-align:left; padding:12px 16px; border-bottom:1px solid var(--line); font-size:.9rem; vertical-align:top; }
          thead th { background:#eef4ef; font-size:.78rem; text-transform:uppercase; letter-spacing:.05em; color:var(--soft); }
          tbody tr:last-child td { border-bottom:none; }
          tbody tr:hover { background:#f7faf8; }
          a { color:var(--accent); text-decoration:none; word-break:break-all; }
          a:hover { text-decoration:underline; }
          .badge { display:inline-block; padding:3px 9px; border-radius:999px; font-size:.72rem; background:#eef4ef; color:var(--accent); font-weight:600; white-space:nowrap; }
          .langs { color:var(--soft); font-size:.78rem; margin-top:4px; }
          .footer { text-align:center; color:var(--soft); font-size:.8rem; margin-top:24px; }
        </style>
      </head>
      <body>
        <div class="wrap">
          <header>
            <h1>Site map</h1>
            <p>Northstar Supply — every page on this store</p>
          </header>
          <div class="meta">
            Total URLs: <strong><xsl:value-of select="count(/sm:urlset/sm:url)"/></strong>
          </div>
          <table>
            <thead>
              <tr><th style="width:44px">#</th><th>URL</th><th style="width:110px">Frequency</th><th style="width:220px">Languages</th></tr>
            </thead>
            <tbody>
              <xsl:for-each select="/sm:urlset/sm:url">
                <xsl:sort select="sm:loc"/>
                <tr>
                  <td class="num"><xsl:value-of select="position()"/></td>
                  <td><a href="{sm:loc}"><xsl:value-of select="sm:loc"/></a></td>
                  <td><span class="badge"><xsl:value-of select="sm:changefreq"/></span></td>
                  <td>
                    <xsl:for-each select="xhtml:link[@rel='alternate']">
                      <span class="badge" style="margin:0 3px 3px 0">
                        <xsl:value-of select="@hreflang"/>
                      </span>
                    </xsl:for-each>
                  </td>
                </tr>
              </xsl:for-each>
            </tbody>
          </table>
          <div class="footer">This XML sitemap is generated automatically and is intended for search engines.</div>
        </div>
      </body>
    </html>
  </xsl:template>
</xsl:stylesheet>
