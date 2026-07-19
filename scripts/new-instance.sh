#!/usr/bin/env bash
set -euo pipefail

NAME=${1:?Usage: new-instance.sh <name>}
DIR="instances/$NAME"

mkdir -p "$DIR/vault" "$DIR/data"
cp instances/template/.env.example "$DIR/.env"
cp instances/template/config.yaml.example "$DIR/config.yaml"
cp instances/template/personality.md.example "$DIR/personality.md"

git -C "$DIR/vault" init --initial-branch=main
git -C "$DIR/vault" -c user.name=pinky -c user.email=pinky@localhost \
  commit --allow-empty -m "init vault"

echo "Instance '$NAME' created."
echo "Edit $DIR/.env and $DIR/config.yaml, then:"
echo "  INSTANCE=$NAME docker compose --env-file $DIR/.env up -d bot"
