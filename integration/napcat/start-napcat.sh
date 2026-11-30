#!/bin/bash
set -e
export NAPCAT_WEBUI_PREFERRED_PORT=6099
cd /opt/QQ
exec xvfb-run -a ./qq --no-sandbox
