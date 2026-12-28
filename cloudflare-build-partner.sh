#!/usr/bin/env bash
set -eu
rm -rf dist
mkdir -p dist/icons
cp farmfresh-theme.css dist/farmfresh-theme.css
cp delivery/sw.js dist/sw.js
cp delivery/install-prompt.js dist/install-prompt.js
cp maps-config.js dist/maps-config.js
cp farmfresh-ai-support.js dist/farmfresh-ai-support.js
cp icons/farmfresh-delivery-partner-app-192.png dist/icons/
cp icons/farmfresh-delivery-partner-app.png dist/icons/
sed \
  -e 's|/FARMFRESH-/icons/|/icons/|g' \
  -e 's|/FARMFRESH-/delivery/manifest.json|/manifest.json|g' \
  -e 's|../maps-config.js|./maps-config.js|g' \
  -e 's|../farmfresh-ai-support.js|./farmfresh-ai-support.js|g' \
  -e 's|../icons/|icons/|g' \
  -e 's|<head>|<head><script>window.FARMFRESH_APP_ROLE="Delivery Partner";</script>|' \
  delivery/index.html > dist/index.html
# Apply the shared FarmFresh visual theme to the Partner app.
sed -i 's|</head>|<link rel="stylesheet" href="farmfresh-theme.css?v=1"></head>|' dist/index.html
# Public search metadata for the Delivery Partner app (no delivery workflow changes).
sed -i 's|<title>FarmFresh Delivery Partner</title>|<title>FarmFresh Delivery Partner App – Official App</title><meta name="description" content="Official FarmFresh Delivery Partner App. Delivery partners can go online, receive delivery offers and complete customer orders."><meta name="robots" content="index,follow"><link rel="canonical" href="https://farmfresh-partner.pages.dev/"><meta property="og:title" content="FarmFresh Delivery Partner App"><meta property="og:description" content="Receive and complete local FarmFresh delivery requests."><script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"FarmFresh Delivery Partner App","applicationCategory":"BusinessApplication","operatingSystem":"Android, Web"}</script>|' dist/index.html
# Google Search Console ownership verification for Delivery Partner app.
sed -i 's|</head>|<meta name="google-site-verification" content="ZC1-fwKdXAag-dB8An_10G0cokyg0pBPci62ReZjpN4" /></head>|' dist/index.html
cat > dist/robots.txt <<'ROBOTS'
User-agent: *
Allow: /
Sitemap: https://farmfresh-partner.pages.dev/sitemap.xml
ROBOTS
cat > dist/sitemap.xml <<'SITEMAP'
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://farmfresh-partner.pages.dev/</loc></url></urlset>
SITEMAP
sed \
  -e "s@const p=location.pathname;const role=p.indexOf('/delivery/')>=0?'Delivery Partner':p.indexOf('/farmer/')>=0?'Farmer / Seller':p.indexOf('/admin/')>=0?'Admin':'Customer';@const p=location.pathname;const role=window.FARMFRESH_APP_ROLE||(p.indexOf('/delivery/')>=0?'Delivery Partner':p.indexOf('/farmer/')>=0?'Farmer / Seller':p.indexOf('/admin/')>=0?'Admin':'Customer');@" \
  farmfresh-ai-support.js > dist/farmfresh-ai-support.js
cat > dist/manifest.json <<'JSON'
{
  "id": "/",
  "name": "FarmFresh Delivery Partner App",
  "short_name": "FarmFresh Partner",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "background_color": "#f3f8f2",
  "theme_color": "#176b3a",
  "icons": [
    {"src": "icons/farmfresh-delivery-partner-app-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
    {"src": "icons/farmfresh-delivery-partner-app.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}
  ]
}
JSON
