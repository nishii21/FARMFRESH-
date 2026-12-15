#!/usr/bin/env bash
set -eu
rm -rf dist
mkdir -p dist/icons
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
