#!/usr/bin/env bash
set -eu
rm -rf dist
mkdir -p dist/icons
cp -R farmer/. dist/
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
