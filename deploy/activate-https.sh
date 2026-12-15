#!/bin/bash
# One-time HTTPS activation for darkn.ubch.sci.muni.cz (needs sudo — run interactively).
set -e
sudo cp ~/darkn.ubch.sci.muni.cz.nginx /etc/nginx/sites-available/darkn.ubch.sci.muni.cz
sudo ln -sf /etc/nginx/sites-available/darkn.ubch.sci.muni.cz /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d darkn.ubch.sci.muni.cz --redirect
curl -sI https://darkn.ubch.sci.muni.cz | head -3
