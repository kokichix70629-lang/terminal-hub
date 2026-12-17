#!/bin/bash
# 声の操作の小さな部品(thub-listen)を作る。アプリを作る前に、1回、実行する。
set -e
cd "$(dirname "$0")"
mkdir -p src-tauri/bin
swiftc -O -o src-tauri/bin/thub-listen helper/thub-listen.swift
echo "できました: $(pwd)/src-tauri/bin/thub-listen"
