#!/usr/bin/env bash
# Rebuilds the universal wasm32-wasip2 WebAssembly component (ZedExtension~/extension.wasm)
# shipped inside Monocle so Unity can install monocle-unity into Zed with zero Rust requirement.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if command -v rustup >/dev/null 2>&1; then
  rustup target add wasm32-wasip2
fi

cargo build --release --target wasm32-wasip2
cp target/wasm32-wasip2/release/monocle_unity_zed.wasm extension.wasm
echo "Built $SCRIPT_DIR/extension.wasm ($(wc -c < extension.wasm | tr -d ' ') bytes)"
