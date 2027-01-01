#!/bin/sh
# Builds the echo example and tests it with real connections, without and with encryption.
set -e
cd "$(dirname "$0")/.."
mkdir -p out
[ -f out/cert.pem ] || openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=localhost \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -addext 'basicConstraints=critical,CA:FALSE' -keyout out/key.pem -out out/cert.pem 2>/dev/null
blood build echo.main --release -o out/echo
out/echo 9101 & A=$!
out/echo 9102 out/cert.pem out/key.pem & B=$!
trap 'kill $A $B 2>/dev/null' EXIT
sleep 0.5
node tests/net.mjs 9101 ws & P=$!
NODE_EXTRA_CA_CERTS="$PWD/out/cert.pem" node tests/net.mjs 9102 wss; S=$?
wait $P
kill -0 $A && kill -0 $B && echo "both servers are still up"
exit $S
