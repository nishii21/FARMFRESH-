#!/usr/bin/env bash
set -eu
rm -rf dist
mkdir -p dist/icons
cp -R admin/. dist/\n# Isolated Admin v2 preview, sharing the same Pages origin and API.\nmkdir -p dist/admin-v2\ncp -R admin-v2/. dist/admin-v2/
cp farmfresh-theme.css dist/farmfresh-theme.css
find dist -maxdepth 1 -type f -name '*.html' -exec sed -i 's|</head>|<link rel="stylesheet" href="farmfresh-theme.css?v=1"></head>|' {} +
cp farmfresh-ai-support.js dist/farmfresh-ai-support.js
cp icons/farmfresh-admin-app-192.png dist/icons/
cp icons/farmfresh-admin-app.png dist/icons/
sed -i 's|../farmfresh-icon.svg|icons/farmfresh-admin-app.png?v=2|g; s|../icons/|icons/|g' dist/index.html dist/install-prompt.js
cat > dist/manifest.json <<'JSON'
{
  "id": "/",
  "name": "FarmFresh Admin App",
  "short_name": "FarmFresh Admin",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "background_color": "#f4f8f3",
  "theme_color": "#176b3a",
  "icons": [
    {"src": "icons/farmfresh-admin-app-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
    {"src": "icons/farmfresh-admin-app.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}
  ]
}
JSON
