# Shared B-Seva locations (included by both the HTTP-bootstrap and HTTPS servers).
root /usr/share/nginx/html;
client_max_body_size 12m;
include /etc/nginx/bseva-templates/security.inc;

location = /nginx-health { access_log off; default_type text/plain; return 200 "ok\n"; }

# Scheduled jobs run inside the worker container; the HTTP cron endpoints are never public here.
location ^~ /api/v1/ops/cron/ { return 404; }

# Credential endpoints only: /auth/me is read on every page load and stays in the general API zone.
location ~ ^/api/v1/auth/(login|login/otp|otp/request|otp/verify|register|change-password|password/forgot|password/reset)$ {
    limit_req zone=bseva_auth burst=20 nodelay;
    include /etc/nginx/bseva-templates/proxy.inc;
}

# Account deletion steps that send or check an email code share the credential zone.
location ~ ^/api/v1/account/deletion/(request-otp|confirm|public/request-otp|public/verify|cancel/request-otp|cancel)$ {
    limit_req zone=bseva_auth burst=20 nodelay;
    include /etc/nginx/bseva-templates/proxy.inc;
}

# New CAPTCHA images (also limited per client in app.captcha).
location = /api/v1/captcha {
    limit_req zone=bseva_auth burst=20 nodelay;
    include /etc/nginx/bseva-templates/proxy.inc;
}

# Meta WhatsApp Cloud API webhook: its own zone, so Meta's bursts neither hit the general API limit nor use it
# up. Over the limit Nginx answers 429 and Meta retries. Bodies are at most 3 MB (Meta's cap). Logged without the
# query string, which carries the verify token. Nginx error lines (rate-limit refusals, upstream failures) always
# quote the full request, so this route records only critical errors; every request's status (429, 502, ...)
# still appears in the access log above.
location = /api/v1/webhooks/whatsapp {
    limit_req zone=bseva_webhook burst=200 nodelay;
    access_log /var/log/nginx/access.log bseva_noquery;
    error_log /var/log/nginx/error.log crit;
    limit_except GET POST { deny all; }
    client_max_body_size 3m;
    include /etc/nginx/bseva-templates/proxy.inc;
}

location = /api/v1/support/contact {
    limit_req zone=bseva_contact burst=3 nodelay;
    include /etc/nginx/bseva-templates/proxy.inc;
}

location /api/ {
    limit_req zone=bseva_api burst=60 nodelay;
    include /etc/nginx/bseva-templates/proxy.inc;
}

location = /health { include /etc/nginx/bseva-templates/proxy.inc; }

# Fingerprinted build assets: cache for a year.
location /assets/ {
    expires 1y;
    add_header Cache-Control "public, immutable" always;
    include /etc/nginx/bseva-templates/security.inc;
    try_files $uri =404;
}

# Push service worker and the SPA shell must always revalidate.
location = /firebase-messaging-sw.js {
    add_header Cache-Control "no-cache" always;
    include /etc/nginx/bseva-templates/security.inc;
    try_files $uri =404;
}
location = /index.html {
    add_header Cache-Control "no-cache" always;
    include /etc/nginx/bseva-templates/security.inc;
}

# App links: iOS and Android fetch these to let the B-Seva apps open b-seva.com links. The file comes from
# deploy/nginx/well-known (live apps) or well-known-qa (QA apps on qa.b-seva.com), see app-links.conf.
# Served as JSON straight from this host, never redirected, as both platforms require.
location = /.well-known/apple-app-site-association {
    default_type application/json;
    add_header Cache-Control "public, max-age=3600" always;
    include /etc/nginx/bseva-templates/security.inc;
    try_files $bseva_well_known_dir/apple-app-site-association =404;
}
location = /.well-known/assetlinks.json {
    default_type application/json;
    add_header Cache-Control "public, max-age=3600" always;
    include /etc/nginx/bseva-templates/security.inc;
    try_files $bseva_well_known_dir/assetlinks.json =404;
}

# Smart app download links, encoded in the printed QR codes (one per app): phones go straight to their store with a
# 302 (targets may change, so never a cached 301); everything else gets a page with both store buttons. Store links
# and User-Agent rules live in app-download.conf. The Apple app-link file does not claim these paths.
location ~ ^/app/?$ {
    add_header Cache-Control "no-store" always;
    include /etc/nginx/bseva-templates/security.inc;
    if ($bseva_customer_store) { return 302 $bseva_customer_store; }
    sub_filter_once off;
    sub_filter "__APP_NAME__" "B-Seva";
    sub_filter "__IOS_URL__" $bseva_customer_ios;
    sub_filter "__ANDROID_URL__" $bseva_customer_android;
    rewrite ^ /_app-download/index.html break;
}
location ~ ^/pujari-app/?$ {
    add_header Cache-Control "no-store" always;
    include /etc/nginx/bseva-templates/security.inc;
    if ($bseva_pujari_store) { return 302 $bseva_pujari_store; }
    sub_filter_once off;
    sub_filter "__APP_NAME__" "B-Seva Pujari";
    sub_filter "__IOS_URL__" $bseva_pujari_ios;
    sub_filter "__ANDROID_URL__" $bseva_pujari_android;
    rewrite ^ /_app-download/index.html break;
}
# The page template itself (placeholders unfilled) is only reachable through the two locations above.
location ^~ /_app-download/ { internal; }

location / {
    try_files $uri $uri/ /index.html;
}
