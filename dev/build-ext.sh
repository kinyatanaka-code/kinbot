#!/bin/sh
# 拡張機能（kinbot-ext）の zip を作る。開くと kinbot-ext フォルダが出てくる形（2026-11-11 田中さん）
set -e
cd "$(dirname "$0")/../public"
rm -rf /tmp/kbx && mkdir -p /tmp/kbx/kinbot-ext && cp -r zoom-ext/. /tmp/kbx/kinbot-ext/
rm -f kinbot-ext.zip kincall-zoom-ext.zip
(cd /tmp/kbx && zip -qr "$OLDPWD/kinbot-ext.zip" kinbot-ext)
cp kinbot-ext.zip kincall-zoom-ext.zip
# MiiTel 連携は別の拡張機能に分けた（2026-12-06 田中さん「めちゃくちゃ重たい」）。開くと kinbot-miitel-ext フォルダが出てくる形
rm -rf /tmp/kbm && mkdir -p /tmp/kbm/kinbot-miitel-ext && cp -r miitel-ext/. /tmp/kbm/kinbot-miitel-ext/
rm -f kinbot-miitel-ext.zip
(cd /tmp/kbm && zip -qr "$OLDPWD/kinbot-miitel-ext.zip" kinbot-miitel-ext)
echo "kinbot-ext.zip・kinbot-miitel-ext.zip を作りました"
