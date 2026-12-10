#!/bin/sh
set -eu

tls_dir=/etc/fanzone/tls
mkdir -p "$tls_dir"
if [ -s "$tls_dir/localhost.crt" ] && [ -s "$tls_dir/localhost.key" ]; then
    exit 0
fi

umask 077
openssl req -x509 -newkey rsa:2048 -sha256 -days 365 -noenc \
    -subj '/CN=localhost' \
    -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
    -keyout "$tls_dir/localhost.key.tmp" -out "$tls_dir/localhost.crt.tmp"
mv "$tls_dir/localhost.key.tmp" "$tls_dir/localhost.key"
mv "$tls_dir/localhost.crt.tmp" "$tls_dir/localhost.crt"
