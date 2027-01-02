#!/bin/sh
# Rebuild the website icons only, using librsvg and ImageMagick.
set -eu
node scripts/site/links.mjs
rsvg-convert -w 32 -h 32 website/look/needle.svg -o website/favicon-32.png
magick website/favicon-32.png -define icon:auto-resize=32,16 website/favicon.ico
for pair in apple-touch-icon:180 icon-192:192 icon-512:512 amc-logo:512; do
  size=${pair#*:}
  rsvg-convert -w "$size" -h "$size" website/look/icon.svg -o "website/${pair%:*}.png"
done
