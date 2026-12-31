#!/usr/bin/env bash
set -eu
rm -rf dist
mkdir -p dist/icons
cp -R farmer/. dist/
cp farmfresh-theme.css dist/farmfresh-theme.css
find dist -maxdepth 1 -type f -name '*.html' -exec sed -i 's|</head>|<link rel="stylesheet" href="farmfresh-theme.css?v=1"></head>|' {} +
# Public search metadata for the Farmer Seller app (no app workflow changes).
sed -i 's|<title>FarmFresh Farmer Portal</title>|<title>FarmFresh Farmer Seller App – Official App</title><meta name="description" content="Official FarmFresh Farmer Seller App. Farmers can register, manage farm products and handle incoming customer orders."><meta name="robots" content="index,follow"><link rel="canonical" href="https://farmfresh-farmer.pages.dev/"><meta property="og:title" content="FarmFresh Farmer Seller App"><meta property="og:description" content="Manage farm products and customer orders with FarmFresh."><script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"FarmFresh Farmer Seller App","applicationCategory":"BusinessApplication","operatingSystem":"Android, Web"}</script>|' dist/index.html
sed -i 's|</head>|<meta name="google-site-verification" content="ZC1-fwKdXAag-dB8An_10G0cokyg0pBPci62ReZjpN4" /></head>|' dist/index.html
cat > dist/robots.txt <<'ROBOTS'
User-agent: *
Allow: /
Sitemap: https://farmfresh-farmer.pages.dev/sitemap.xml
ROBOTS
cat > dist/sitemap.xml <<'SITEMAP'
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://farmfresh-farmer.pages.dev/</loc></url><url><loc>https://farmfresh-farmer.pages.dev/register.html</loc></url></urlset>
SITEMAP
cp maps-config.js dist/maps-config.js
cp farmfresh-ai-support.js dist/farmfresh-ai-support.js
cp icons/farmfresh-farmer-seller-app-192.png dist/icons/
cp icons/farmfresh-farmer-seller-app.png dist/icons/
sed -i 's|../farmfresh-icon.svg|icons/farmfresh-farmer-seller-app.png?v=2|g' dist/index.html
sed -i 's|../icons/|icons/|g' dist/index.html dist/install-prompt.js
cat > dist/manifest.json <<'JSON'
{
  "id": "/",
  "name": "FarmFresh Farmer Seller App",
  "short_name": "FarmFresh Farmer",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "background_color": "#f7faf5",
  "theme_color": "#176b3a",
  "icons": [
    {"src": "icons/farmfresh-farmer-seller-app-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
    {"src": "icons/farmfresh-farmer-seller-app.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}
  ]
}
JSON

# Refresh browser cache keys for the latest Farmer order logic.
find dist -maxdepth 1 -type f -name '*.html' -exec sed -i 's|app.js?v=[^"]*|app.js?v=farmer-auto-orders-20261216|g' {} +
# Add the in-app new-order alert to every Farmer screen.
find dist -maxdepth 1 -type f -name '*.html' -exec sed -i 's|</body>|<script src="live-order-alert.js?v=2"></script></body>|' {} +
# Add quota-aware Store Offline card to every Farmer app screen.
find dist -maxdepth 1 -type f -name '*.html' -exec sed -i 's|</body>|<script src="store-offline.js?v=20261231"></script></body>|' {} +
